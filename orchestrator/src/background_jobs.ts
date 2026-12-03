import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { tryAcquireOwnership } from "./process_ownership.ts";

export interface Job {
  id: string; key: string; title: string; status: "running" | "cancelling" | "completed" | "failed" | "cancelled";
  created_at: string; updated_at: string; error?: string; seq: number;
  outcome?: "needs_input" | "partial" | "complete";
  events: { seq: number; event: unknown }[];
}

// A stage can fail while the runner still reaches its normal end.
function observeResult(job: Job, event: unknown) {
  const item = event as { type?: string; state?: { outcome?: string }; reply?: { status?: string; title?: string } } | null;
  if (item?.type === "done" && item.state?.outcome === "completed_with_errors") job.outcome = "partial";
  if (item?.type === "done" && item.state?.outcome === "completed") job.outcome = "complete";
  if (item?.type === "guided_result") {
    if (item.reply?.status === "needs_input" || item.reply?.status === "complete") job.outcome = item.reply.status;
    if (typeof item.reply?.title === "string" && item.reply.title.trim()) job.title = item.reply.title.slice(0, 160);
  }
}

function retainEvent(job: Job, entry: Job["events"][number]) {
  job.events.push(entry);
  let trimmed = false;
  if (job.events.length > 600) {
    const index = job.events.findIndex(e => (e.event as {type?: string})?.type === "preview");
    if (index >= 0) { job.events.splice(index, 1); trimmed = true; }
  }
  job.seq = entry.seq;
  observeResult(job, entry.event);
  return trimmed;
}
/** 已结束任务的保留策略:超过天数或超出条数(按最近更新保留)的记录与事件文件一并删除 */
export interface JobRetention { maxAgeDays: number; maxFinished: number }
export function jobRetention(env: NodeJS.ProcessEnv = process.env): JobRetention {
  const num = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return { maxAgeDays: num(env.VRA_JOB_RETENTION_DAYS, 30), maxFinished: Math.floor(num(env.VRA_JOB_RETENTION_MAX, 200)) };
}
const FINISHED = new Set<Job["status"]>(["completed", "failed", "cancelled"]);

/** Only public output is persisted. Inputs and credentials remain in the runner closure. */
export class BackgroundJobs {
  private jobs = new Map<string, Job>();
  private journalled = new Set<string>();
  private cachedHistory: { id: string; events: Job["events"] } | null = null;
  private controls = new Map<string, AbortController>();
  private dir: string;
  private release: () => void;
  private closing = false;
  private retention: JobRetention;
  constructor(root: string, opts: { retention?: JobRetention; now?: () => number } = {}) {
    this.retention = opts.retention ?? jobRetention();
    this.now = opts.now ?? Date.now;
    this.dir = path.join(root, "background-jobs");
    fs.mkdirSync(this.dir, { recursive: true });
    const release = tryAcquireOwnership(path.join(this.dir, "ownership.sqlite"));
    if (!release) throw new Error("此数据目录已有后台任务服务运行，请使用现有服务或等待其退出。");
    this.release = release;
    try {
      const files = new Set(fs.readdirSync(this.dir));
      for (const name of files) {
        if (!/^[a-f0-9-]+\.json$/.test(name)) continue;
        let job: Job;
        try {
          const { event_storage, ...stored } = JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8"));
          job = stored as Job;
          if (job.id !== name.slice(0,-5) || !Array.isArray(job.events)) continue;
          if (event_storage === "jsonl") this.journalled.add(job.id);
          else if (job.status === "completed" && !job.outcome) {
            for (const entry of job.events) observeResult(job, entry.event);
          }
        } catch { continue; /* Keep malformed files for diagnosis. */ }
        if (job.status === "running" || job.status === "cancelling") {
          const historyError = this.journalled.has(job.id) ? this.readJournal(job) : null;
          job.status = "failed"; job.error = ["服务重启，任务已中断；已生成内容保留，未自动重复调用。", historyError].filter(Boolean).join(" ");
          job.updated_at = new Date().toISOString(); this.save(job);
          if (this.journalled.has(job.id)) job.events = [];
        } else if (this.journalled.has(job.id) && !files.has(`${job.id}.events.jsonl`)) {
          job.status = "failed"; job.error = "任务事件文件缺失，无法核对归档结果。";
        }
        this.jobs.set(job.id, job);
      }
    } catch (error) { release(); throw error; }
    try { this.prune(); }
    catch { console.error("[background-jobs] 清理过期任务记录失败，已跳过。"); }
  }
  private now: () => number;
  /**
   * 清理已结束的任务记录:超过保留天数的,以及超出保留条数的最旧的那些。运行中 / 取消中的不动。
   * 返回删除的任务 id。0 = 关闭对应的限制。
   */
  prune(): string[] {
    const { maxAgeDays, maxFinished } = this.retention;
    const finished = [...this.jobs.values()]
      .filter((j) => FINISHED.has(j.status) && !this.controls.has(j.id))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const cutoff = this.now() - maxAgeDays * 24 * 3600 * 1000;
    const doomed = finished.filter((j, i) => (maxAgeDays > 0 && Date.parse(j.updated_at) < cutoff) || (maxFinished > 0 && i >= maxFinished));
    const removed: string[] = [];
    for (const job of doomed) {
      try {
        fs.rmSync(path.join(this.dir, `${job.id}.json`), { force: true });
        fs.rmSync(this.journalFile(job.id), { force: true });
      } catch { continue; }
      this.jobs.delete(job.id);
      this.journalled.delete(job.id);
      if (this.cachedHistory?.id === job.id) this.cachedHistory = null;
      removed.push(job.id);
    }
    return removed;
  }
  /** Stop accepting work; retain ownership until every runner has settled. */
  close() {
    this.closing = true;
    for (const id of this.controls.keys()) {
      // cancel always aborts in finally; a disk failure must not skip siblings.
      try { this.cancel(id); }
      catch { console.error("[background-jobs] 无法保存取消状态；正在等待任务退出。"); }
    }
    if (!this.controls.size) this.release();
  }
  private save(job: Job) {
    const file = path.join(this.dir, `${job.id}.json`);
    const record = this.journalled.has(job.id) ? { ...job, events: [], event_storage: "jsonl" } : job;
    fs.writeFileSync(file + ".tmp", JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  }
  private journalFile(id: string) { return path.join(this.dir, `${id}.events.jsonl`); }
  private compactJournal(job: Job) {
    const file = this.journalFile(job.id);
    const lines = job.events.map(row => JSON.stringify(row) + "\n");
    // The newest preview can itself be evicted when every earlier row is confirmed.
    if (job.events.at(-1)?.seq !== job.seq) lines.push(JSON.stringify({ through_seq: job.seq }) + "\n");
    fs.writeFileSync(file + ".tmp", lines.join(""), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  }
  private readJournal(job: Job) {
    const file = this.journalFile(job.id);
    let text: string;
    job.seq = 0;
    try {
      if (!fs.lstatSync(file).isFile()) return "任务事件文件不可读取，无法核对归档结果。";
      text = fs.readFileSync(file, "utf8");
    } catch { return "任务事件文件缺失或不可读取，无法核对归档结果。"; }
    // A process may stop in the middle of its last append. Only newline-terminated
    // records were fully written. Leave any incomplete tail intact on disk.
    const end = text.lastIndexOf("\n") + 1;
    let damaged = end < text.length;
    for (const line of text.slice(0, end).split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (Number.isSafeInteger(row?.through_seq) && row.through_seq > job.seq && Object.keys(row).length === 1) job.seq = row.through_seq;
        else if (!Number.isSafeInteger(row?.seq) || row.seq <= job.seq || !Object.hasOwn(row, "event") || row.event == null) damaged = true;
        else retainEvent(job, row);
      } catch { damaged = true; }
    }
    return damaged ? "部分事件不完整或序号异常，可读取的事件已保留，原文件可供核查。" : null;
  }
  list() { return [...this.jobs.values()].map(({ events, ...job }) => job).sort((a,b) => b.created_at.localeCompare(a.created_at)); }
  get(id: string, after = 0) {
    const job = this.jobs.get(id);
    if (!job) return null;
    let events = job.events;
    if (this.journalled.has(id) && !this.controls.has(id) && (after === 0 || job.seq > after)) {
      if (this.cachedHistory?.id !== id) {
        const restored = { ...job, events: [] };
        const error = this.readJournal(restored);
        if (error || restored.seq !== job.seq) {
          job.status = "failed";
          const reason = error ?? "任务事件数与归档摘要不符，请核对原文件。";
          if (!job.error?.includes(reason)) job.error = [job.error, reason].filter(Boolean).join(" ");
        }
        this.cachedHistory = { id, events: restored.events };
      }
      events = this.cachedHistory.events;
    }
    return { ...job, events: events.filter(e => e.seq > after) };
  }
  start(key: string, title: string, run: (signal: AbortSignal, emit: (event: unknown) => void) => Promise<void>) {
    if (this.closing) throw new Error("后台任务服务正在关闭。");
    const existing = [...this.jobs.values()].find(j => j.key === key && ["running", "cancelling"].includes(j.status));
    if (existing) return existing.id;
    if (this.controls.size >= 3) throw new Error("已有三个后台任务运行，请等待或中止一个任务。");
    const now = new Date().toISOString();
    const job: Job = { id: crypto.randomUUID(), key, title, status: "running", created_at: now, updated_at: now, seq: 0, events: [] };
    const controller = new AbortController();
    fs.writeFileSync(this.journalFile(job.id), "", { flag: "wx", mode: 0o600 });
    this.journalled.add(job.id);
    try { this.save(job); }
    catch (error) {
      this.journalled.delete(job.id);
      fs.unlinkSync(this.journalFile(job.id));
      throw error;
    }
    this.jobs.set(job.id, job); this.controls.set(job.id, controller);
    let appendFailed = false;
    let trimmed = 0;
    const emit = (event: unknown) => {
      if (job.status !== "running" && job.status !== "cancelling") return;
      const entry = { seq: job.seq + 1, event: structuredClone(event) };
      if (appendFailed) throw Error("任务事件未能保存。");
      try {
        fs.appendFileSync(this.journalFile(job.id), JSON.stringify(entry) + "\n");
        if (retainEvent(job, entry)) trimmed++;
        if (trimmed >= 600) { this.compactJournal(job); trimmed = 0; }
      } catch (error) { appendFailed = true; throw error; }
      job.updated_at = new Date().toISOString();
    };
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal, emit);
    }).then(() => {
      job.status = controller.signal.aborted ? "cancelled" : "completed";
    }, () => {
      job.status = controller.signal.aborted ? "cancelled" : "failed";
      job.error = controller.signal.aborted ? "任务已中止，已完成内容保留。" : "任务未完成，已完成内容保留。请检查任务阶段或数据连接。";
    }).finally(() => {
      if (appendFailed) { job.status = "failed"; job.error = "任务事件未能保存到磁盘，请检查磁盘空间和文件权限。"; }
      job.updated_at = new Date().toISOString(); this.controls.delete(job.id);
      try {
        if (trimmed && !appendFailed) this.compactJournal(job);
        this.save(job);
        job.events = [];
      } catch { job.status = "failed"; job.error = "任务状态未能保存到磁盘，请检查磁盘空间和文件权限。"; }
      if (this.closing && !this.controls.size) this.release();
      else { try { this.prune(); } catch { /* 下次再清 */ } }
    });
    return job.id;
  }
  /** 还在跑的任务数(更新前要求为 0,免得换代码时打断用户的任务) */
  busy(): number {
    return [...this.jobs.values()].filter(j => j.status === "running" || j.status === "cancelling").length;
  }

  cancel(id: string) {
    const job = this.jobs.get(id); const control = this.controls.get(id);
    if (!job || !control || (job.status !== "running" && job.status !== "cancelling")) return false;
    job.status = "cancelling";
    try { this.save(job); } finally { control.abort(); }
    return true;
  }
}
