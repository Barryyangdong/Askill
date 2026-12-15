/**
 * 后台任务(一跑几分钟的长任务)。
 *
 * - 任务在哪个服务进程发起就在哪个进程跑:跑任务的闭包里有输入和凭据,不落盘。
 * - 任务记录一条一个文档(`background-job`,不含事件),事件是按任务编号分段的记录流(`background-job-events`);
 *   默认实现就是数据目录 `background-jobs/` 下的 `<编号>.json` 和 `<编号>.events.jsonl`,旧版写下的照读。
 * - 任何一个进程都能列出、读进度和事件、取消:跑任务的进程节流落记录(至多每 400ms 一次,结束必落),事件逐条追加。
 * - 「谁在跑」靠占位:同一个 key 同时只跑一份(`jobs/key/…`),每个使用者同时最多 3 个(`jobs/slot`),
 *   跑任务的进程在任务期间占着 `jobs/run/<编号>`。标着运行中却没人占着的(进程没了)读到时就地改成失败。
 * - 别的进程来取消:记录改成 cancelling 并放标记 `jobs/cancel/<编号>`,跑任务的进程每 300ms 看一次。
 */
import { DETAIL_KIND } from "./guided_records.ts";
import crypto from "node:crypto";
import { coordination, type Release } from "./coordination.ts";
import { declareDocKind, declareStreamKind, userStore } from "./user_store.ts";

export interface Job {
  id: string; key: string; title: string; status: "running" | "cancelling" | "completed" | "failed" | "cancelled";
  created_at: string; updated_at: string; error?: string; seq: number;
  outcome?: "needs_input" | "partial" | "complete";
  events: { seq: number; event: unknown }[];
}
type JobEvent = Job["events"][number];
/** 存下来的记录:新格式事件在记录流里(`event_storage: "jsonl"`,`event_part` 是压缩后换到的分段);更早的格式事件内嵌 */
type Stored = Job & { event_storage?: string; event_part?: string };

const JOB_KIND = "background-job";
const EVENT_KIND = "background-job-events";
declareDocKind(JOB_KIND, { dir: "background-jobs" });
declareStreamKind(EVENT_KIND, { dir: "background-jobs", ext: ".events.jsonl" });

const runHold = (id: string) => `jobs/run/${id}`;
const cancelFlag = (id: string) => `jobs/cancel/${id}`;
const keyHold = (key: string) => `jobs/key/${crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 40)}`;
const SLOT_HOLD = "jobs/slot";
const MAX_RUNNING = 3;
const SAVE_EVERY_MS = 400;
const CANCEL_POLL_MS = 300;
const MAX_EVENTS = 600;
const INTERRUPTED = "服务重启，任务已中断；已生成内容保留，未自动重复调用。";
const ID = /^[a-f0-9][a-f0-9-]{0,63}$/;
const ACTIVE = new Set<Job["status"]>(["running", "cancelling"]);
const FINISHED = new Set<Job["status"]>(["completed", "failed", "cancelled"]);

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

/** 留一条事件;超过 600 条先丢最早的 preview。返回是否丢过 */
function retainEvent(job: Job, entry: JobEvent) {
  job.events.push(entry);
  let trimmed = false;
  if (job.events.length > MAX_EVENTS) {
    const index = job.events.findIndex(e => (e.event as {type?: string})?.type === "preview");
    if (index >= 0) { job.events.splice(index, 1); trimmed = true; }
  }
  job.seq = entry.seq;
  observeResult(job, entry.event);
  return trimmed;
}

function parseRecord(id: string, body: string): Stored | null {
  try {
    const rec = JSON.parse(body) as Stored;
    if (rec?.id !== id || !Array.isArray(rec.events)) return null;
    if (rec.event_storage !== "jsonl" && rec.status === "completed" && !rec.outcome) {
      for (const entry of rec.events) observeResult(rec, entry.event);
    }
    return rec;
  } catch { return null; /* Keep malformed files for diagnosis. */ }
}
const partOf = (rec: Stored) => (typeof rec.event_part === "string" && rec.event_part.startsWith(`${rec.id}.`) ? rec.event_part : rec.id);
function recordOf(job: Job, part: string): Stored {
  return { ...job, events: [], event_storage: "jsonl", ...(part !== job.id ? { event_part: part } : {}) };
}
function publicOf(rec: Stored): Omit<Job, "events"> {
  const { events, event_storage, event_part, ...job } = rec;
  return job;
}
function viewOf(rec: Stored, events: JobEvent[]): Job {
  return { ...publicOf(rec), events };
}
/** 压缩后的一段:留着的事件,末尾不是最新序号时补一行 through_seq */
function snapshotRows(job: Job): string[] {
  const rows = job.events.map(row => JSON.stringify(row));
  // The newest preview can itself be evicted when every earlier row is confirmed.
  if (job.events.at(-1)?.seq !== job.seq) rows.push(JSON.stringify({ through_seq: job.seq }));
  return rows;
}

/** 已结束任务的保留策略:超过天数或超出条数(按最近更新保留)的记录与事件一并删除 */
export interface JobRetention { maxAgeDays: number; maxFinished: number }
export function jobRetention(env: NodeJS.ProcessEnv = process.env): JobRetention {
  const num = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return { maxAgeDays: num(env.VRA_JOB_RETENTION_DAYS, 30), maxFinished: Math.floor(num(env.VRA_JOB_RETENTION_MAX, 200)) };
}

/** 这个使用者(数据目录)眼下真在跑的任务数:标着运行中、且有进程占着 */
export async function runningJobCount(dataRoot: string): Promise<number> {
  const { docs } = userStore(dataRoot);
  const c = coordination(dataRoot);
  let n = 0;
  for (const meta of await docs.list(JOB_KIND)) {
    if (!ID.test(meta.id)) continue;
    const doc = await docs.get(JOB_KIND, meta.id);
    const rec = doc && parseRecord(meta.id, doc.body);
    if (rec && ACTIVE.has(rec.status) && await c.held(runHold(rec.id))) n++;
  }
  return n;
}

/** 本进程正在跑的一个任务 */
interface Live {
  job: Job;
  controller: AbortController;
  /** 事件现在写到哪一段 */
  part: string;
  gen: number;
  /** 落盘一律排队,保证先后 */
  chain: Promise<void>;
  appendFailed: boolean;
  trimmed: number;
  saveTimer: NodeJS.Timeout | null;
  poll: NodeJS.Timeout | null;
  releases: Release[];
}

/** Only public output is persisted. Inputs and credentials remain in the runner closure. */
export class BackgroundJobs {
  private root: string;
  private live = new Map<string, Live>();
  /** 列举用:编号 → 版本与记录(不含事件) */
  private cache = new Map<string, { version: number; rec: Stored }>();
  /** 最近读过的一个已结束任务的事件 */
  private history: { id: string; part: string; events: JobEvent[]; reason: string | null } | null = null;
  private closing = false;
  private retention: JobRetention;
  private now: () => number;
  constructor(root: string, opts: { retention?: JobRetention; now?: () => number } = {}) {
    this.root = root;
    this.retention = opts.retention ?? jobRetention();
    this.now = opts.now ?? Date.now;
    void this.prune().catch(() => console.error("[background-jobs] 清理过期任务记录失败，已跳过。"));
  }
  private get store() { return userStore(this.root); }
  private get coord() { return coordination(this.root); }

  private async load(id: string): Promise<{ rec: Stored; version: number } | null> {
    const doc = await this.store.docs.get(JOB_KIND, id);
    const rec = doc && parseRecord(id, doc.body);
    return rec ? { rec, version: doc.version } : null;
  }

  /** 全部记录(不含事件);没变的不重读 */
  private async records(): Promise<Stored[]> {
    const seen = new Set<string>();
    const out: Stored[] = [];
    for (const meta of await this.store.docs.list(JOB_KIND)) {
      if (!ID.test(meta.id)) continue;
      seen.add(meta.id);
      let hit = this.cache.get(meta.id);
      if (hit?.version !== meta.version) {
        const loaded = await this.load(meta.id);
        if (!loaded) { this.cache.delete(meta.id); continue; }
        hit = { version: loaded.version, rec: { ...loaded.rec, events: [] } };
        this.cache.set(meta.id, hit);
      }
      out.push(hit.rec);
    }
    for (const id of this.cache.keys()) if (!seen.has(id)) this.cache.delete(id);
    return out;
  }

  /** 读事件流,重放出事件、序号、结论;返回能核对出的问题(没有是 null) */
  private async readJournal(job: Job, part: string): Promise<string | null> {
    const expected = job.seq;
    job.seq = 0;
    job.events = [];
    let rows: { body: string }[];
    try { rows = await this.store.streams.read(EVENT_KIND, part); }
    catch { return "任务事件文件缺失或不可读取，无法核对归档结果。"; }
    if (!rows.length) return expected > 0 ? "任务事件文件缺失或不可读取，无法核对归档结果。" : null;
    // A process may stop in the middle of its last append; an incomplete tail fails to parse and is reported.
    let damaged = false;
    for (const { body } of rows) {
      try {
        const row = JSON.parse(body);
        if (Number.isSafeInteger(row?.through_seq) && row.through_seq > job.seq && Object.keys(row).length === 1) job.seq = row.through_seq;
        else if (!Number.isSafeInteger(row?.seq) || row.seq <= job.seq || !Object.hasOwn(row, "event") || row.event == null) damaged = true;
        else retainEvent(job, row);
      } catch { damaged = true; }
    }
    return damaged ? "部分事件不完整或序号异常，可读取的事件已保留，原文件可供核查。" : null;
  }

  /** 标着运行中、却没有进程占着:就地改成失败(存不上也按失败给出,下次读到再改) */
  private async settle(rec: Stored): Promise<Stored> {
    if (!ACTIVE.has(rec.status) || this.live.has(rec.id)) return rec;
    if (await this.coord.held(runHold(rec.id))) return rec;
    const failed: Stored = { ...rec, status: "failed", updated_at: new Date().toISOString() };
    let historyError: string | null = null;
    if (rec.event_storage === "jsonl") {
      const probe: Job = { ...rec, events: [] };
      historyError = await this.readJournal(probe, partOf(rec));
      failed.seq = probe.seq;
      failed.title = probe.title;
      if (probe.outcome) failed.outcome = probe.outcome;
    }
    failed.error = [INTERRUPTED, historyError].filter(Boolean).join(" ");
    try {
      return await this.store.docs.update(JOB_KIND, rec.id, (cur) => {
        const now = cur === null ? null : parseRecord(rec.id, cur);
        if (!now) return { result: failed };
        if (!ACTIVE.has(now.status)) return { result: now };
        const { status, updated_at, seq, title, outcome, error } = failed;
        const next: Stored = { ...now, status, updated_at, seq, title, error, ...(outcome ? { outcome } : {}) };
        return { body: JSON.stringify(next), result: next };
      });
    } catch { return failed; }
  }

  /** 别处在跑的同 key 任务:等它的记录出现 */
  private async runningIdOf(key: string): Promise<string> {
    for (let i = 0; i < 60; i++) {
      const found = (await this.list()).find(j => j.key === key && ACTIVE.has(j.status));
      if (found) return found.id;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error("同一任务正在别处启动，请稍后重试。");
  }

  /**
   * 清理已结束的任务记录:超过保留天数的,以及超出保留条数的最旧的那些。运行中 / 取消中的不动。
   * 返回删除的任务 id。0 = 关闭对应的限制。
   */
  async prune(): Promise<string[]> {
    const { maxAgeDays, maxFinished } = this.retention;
    const finished: Stored[] = [];
    for (const rec of await this.records()) {
      if (this.live.has(rec.id)) continue;
      const settled = await this.settle(rec);
      if (FINISHED.has(settled.status)) finished.push(settled);
    }
    finished.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const cutoff = this.now() - maxAgeDays * 24 * 3600 * 1000;
    const doomed = finished.filter((j, i) => (maxAgeDays > 0 && Date.parse(j.updated_at) < cutoff) || (maxFinished > 0 && i >= maxFinished));
    if (!doomed.length) return [];
    const parts = await this.store.streams.parts(EVENT_KIND);
    const removed: string[] = [];
    for (const job of doomed) {
      try {
        if (job.key.startsWith("guided:")) await this.store.docs.remove(DETAIL_KIND, job.id);
        await this.store.docs.remove(JOB_KIND, job.id);
        for (const part of parts) if (part === job.id || part.startsWith(`${job.id}.`)) await this.store.streams.remove(EVENT_KIND, part);
        await this.coord.clearFlag(cancelFlag(job.id));
      } catch { continue; }
      this.cache.delete(job.id);
      if (this.history?.id === job.id) this.history = null;
      removed.push(job.id);
    }
    return removed;
  }

  /** 不再接新任务,并中止本进程正在跑的;各任务结束时自己归还占位 */
  close() {
    this.closing = true;
    for (const id of this.live.keys()) {
      // cancel aborts before it saves; a disk failure must not skip siblings.
      this.cancel(id).catch(() => console.error("[background-jobs] 无法保存取消状态；正在等待任务退出。"));
    }
  }

  async list(): Promise<Omit<Job, "events">[]> {
    const out = new Map<string, Omit<Job, "events">>();
    for (const rec of await this.records()) {
      if (this.live.has(rec.id)) continue;
      out.set(rec.id, publicOf(await this.settle(rec)));
    }
    for (const { job } of this.live.values()) out.set(job.id, publicOf(job));
    return [...out.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async get(id: string, after = 0): Promise<Job | null> {
    if (typeof id !== "string" || !ID.test(id)) return null;
    // 本进程在跑的:直接给内存里的(这一步不等待,调用那一刻的状态)
    const local = this.live.get(id);
    if (local) return { ...local.job, events: local.job.events.filter(e => e.seq > after) };
    const loaded = await this.load(id);
    if (!loaded) return null;
    let rec = await this.settle(loaded.rec);
    if (rec.event_storage !== "jsonl") return viewOf(rec, rec.events.filter(e => e.seq > after));
    if (ACTIVE.has(rec.status)) {
      // 别的进程在跑:记录是节流落的,事件以记录流为准;读的当口换了分段就重读
      for (let i = 0; ; i++) {
        const probe: Job = { ...rec, events: [] };
        await this.readJournal(probe, partOf(rec));
        const again = i < 3 ? await this.load(id) : null;
        if (!again || partOf(again.rec) === partOf(rec)) {
          const base = again?.rec ?? rec;
          return viewOf({ ...base, seq: Math.max(base.seq, probe.seq), title: probe.title, ...(probe.outcome ? { outcome: probe.outcome } : {}) },
            probe.events.filter(e => e.seq > after));
        }
        rec = again.rec;
      }
    }
    if (!(after === 0 || rec.seq > after)) return viewOf(rec, []);
    // 已结束:事件不会再变,读一次记下
    let hist = this.history;
    if (hist?.id !== id || hist.part !== partOf(rec)) {
      const restored: Job = { ...rec, events: [] };
      const error = await this.readJournal(restored, partOf(rec));
      const reason = error ?? (restored.seq !== rec.seq ? "任务事件数与归档摘要不符，请核对原文件。" : null);
      hist = this.history = { id, part: partOf(rec), events: restored.events, reason };
    }
    if (hist.reason) {
      const reason = hist.reason;
      rec = { ...rec, status: "failed", error: rec.error?.includes(reason) ? rec.error : [rec.error, reason].filter(Boolean).join(" ") };
    }
    return viewOf(rec, hist.events.filter(e => e.seq > after));
  }

  /**
   * 发起一个任务,返回编号。同 key 的已在跑(不论哪个进程)就返回它的编号。
   * `run` 在下一轮事件循环才开始:调用方先拿到编号。
   */
  async start(key: string, title: string, run: (signal: AbortSignal, emit: (event: unknown) => void, taskId: string) => Promise<void>): Promise<string> {
    return (await this.startDetailed(key, title, run)).id;
  }

  /** 同 `start`,另外说明是新建的(`created`)还是复用了已在跑的同 key 任务(那样 `run` 不会被调用) */
  async startDetailed(key: string, title: string, run: (signal: AbortSignal, emit: (event: unknown) => void, taskId: string) => Promise<void>): Promise<{ id: string; created: boolean }> {
    if (this.closing) throw new Error("后台任务服务正在关闭。");
    const c = this.coord;
    const releaseKey = await c.tryHold(keyHold(key));
    if (!releaseKey) return { id: await this.runningIdOf(key), created: false };
    const releases: Release[] = [releaseKey];
    const now = new Date().toISOString();
    const job: Job = { id: crypto.randomUUID(), key, title, status: "running", created_at: now, updated_at: now, seq: 0, events: [] };
    try {
      const releaseSlot = await c.tryHold(SLOT_HOLD, { limit: MAX_RUNNING });
      if (!releaseSlot) throw new Error("已有三个后台任务运行，请等待或中止一个任务。");
      releases.push(releaseSlot);
      if (this.closing) throw new Error("后台任务服务正在关闭。");
      const releaseRun = await c.tryHold(runHold(job.id));
      if (!releaseRun) throw new Error("后台任务编号冲突，请重试。");
      releases.push(releaseRun);
      await this.store.docs.put(JOB_KIND, job.id, JSON.stringify(recordOf(job, job.id)), { ifVersion: 0 });
    } catch (error) {
      for (const release of releases.reverse()) await release().catch(() => { /* 占位到期自己会放 */ });
      throw error;
    }
    const controller = new AbortController();
    const live: Live = { job, controller, part: job.id, gen: 0, chain: Promise.resolve(), appendFailed: false, trimmed: 0, saveTimer: null, poll: null, releases };
    this.live.set(job.id, live);
    const streams = this.store.streams;
    const emit = (event: unknown) => {
      if (!ACTIVE.has(job.status)) return;
      if (live.appendFailed) throw Error("任务事件未能保存。");
      const entry = { seq: job.seq + 1, event: structuredClone(event) };
      let line: string;
      try { line = JSON.stringify(entry); }
      catch (error) { live.appendFailed = true; throw error; }
      if (retainEvent(job, entry)) live.trimmed++;
      job.updated_at = new Date().toISOString();
      this.enqueue(live, async () => {
        try { await streams.append(EVENT_KIND, live.part, [line]); }
        catch { live.appendFailed = true; }
      });
      if (live.trimmed >= MAX_EVENTS) {
        live.trimmed = 0;
        const rows = snapshotRows(job);
        this.enqueue(live, () => this.compact(live, rows));
      }
      this.scheduleSave(live);
    };
    // 别的进程放了取消标记:停下
    live.poll = setInterval(() => {
      c.getFlag(cancelFlag(job.id)).then((flag) => { if (flag !== null) this.abortLocal(live); }, () => { /* 下一轮再看 */ });
    }, CANCEL_POLL_MS);
    live.poll.unref?.();
    setImmediate(() => {
      void Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return run(controller.signal, emit, job.id);
      }).then(() => {
        job.status = controller.signal.aborted ? "cancelled" : "completed";
      }, () => {
        job.status = controller.signal.aborted ? "cancelled" : "failed";
        job.error = controller.signal.aborted ? "任务已中止，已完成内容保留。" : "任务未完成，已完成内容保留。请检查任务阶段或数据连接。";
      }).finally(() => this.finish(live));
    });
    return { id: job.id, created: true };
  }

  /** 排进这个任务的落盘队列;队列本身不会失败,各步自己处理错误 */
  private enqueue(live: Live, step: () => Promise<void>): Promise<void> {
    live.chain = live.chain.then(step).catch(() => { /* 各步自己记下失败 */ });
    return live.chain;
  }

  private scheduleSave(live: Live) {
    if (live.saveTimer) return;
    live.saveTimer = setTimeout(() => {
      live.saveTimer = null;
      this.enqueue(live, () => this.saveRecord(live).catch(() => { /* 下一次再落 */ }));
    }, SAVE_EVERY_MS);
    live.saveTimer.unref?.();
  }

  /** 落记录;进行中的那几次遇到别处标了 cancelling 就照办 */
  private async saveRecord(live: Live, final = false) {
    const { job } = live;
    if (!final && !ACTIVE.has(job.status)) return;
    const remoteCancel = await this.store.docs.update(JOB_KIND, job.id, (cur) => {
      const stored = cur === null ? null : parseRecord(job.id, cur);
      const cancelling = !final && job.status === "running" && stored?.status === "cancelling";
      return { body: JSON.stringify(recordOf(cancelling ? { ...job, status: "cancelling" } : job, live.part)), result: cancelling };
    });
    if (remoteCancel) this.abortLocal(live);
  }

  /** 事件换到新的一段:写新段 → 记录指过去 → 删旧段 */
  private async compact(live: Live, rows: string[]) {
    if (live.appendFailed) return;
    const prev = live.part;
    const next = `${live.job.id}.${live.gen + 1}`;
    try {
      await this.store.streams.append(EVENT_KIND, next, rows);
      live.part = next;
      live.gen++;
      await this.saveRecord(live, !ACTIVE.has(live.job.status));
      await this.store.streams.remove(EVENT_KIND, prev).catch(() => false);
    } catch { live.appendFailed = true; }
  }

  private abortLocal(live: Live) {
    if (!ACTIVE.has(live.job.status)) return;
    live.job.status = "cancelling";
    live.controller.abort();
  }

  private async finish(live: Live) {
    const { job } = live;
    if (live.saveTimer) clearTimeout(live.saveTimer);
    if (live.poll) clearInterval(live.poll);
    live.saveTimer = live.poll = null;
    await live.chain;
    if (live.appendFailed) { job.status = "failed"; job.error = "任务事件未能保存到磁盘，请检查磁盘空间和文件权限。"; }
    job.updated_at = new Date().toISOString();
    try {
      if (live.trimmed && !live.appendFailed) {
        await this.compact(live, snapshotRows(job));
        if (live.appendFailed) { job.status = "failed"; job.error = "任务事件未能保存到磁盘，请检查磁盘空间和文件权限。"; }
      }
      await this.saveRecord(live, true);
    } catch { job.status = "failed"; job.error = "任务状态未能保存到磁盘，请检查磁盘空间和文件权限。"; }
    this.live.delete(job.id);
    await this.coord.clearFlag(cancelFlag(job.id)).catch(() => { /* 清理时再清 */ });
    for (const release of live.releases.reverse()) await release().catch(() => { /* 占位到期自己会放 */ });
    if (!this.closing) this.prune().catch(() => { /* 下次再清 */ });
  }

  /** 本进程还在跑的任务数(更新前要求为 0,免得换代码时打断用户的任务) */
  busy(): number {
    return [...this.live.values()].filter(l => ACTIVE.has(l.job.status)).length;
  }

  /** 是否受理:本进程的直接中止;别的进程的改成 cancelling 并放标记 */
  async cancel(id: string): Promise<boolean> {
    if (typeof id !== "string" || !ID.test(id)) return false;
    const live = this.live.get(id);
    if (live) {
      if (!ACTIVE.has(live.job.status)) return false;
      this.abortLocal(live);
      let failure: unknown = null;
      await this.enqueue(live, () => this.saveRecord(live).catch((error: unknown) => { failure = error ?? new Error("取消状态未能保存。"); }));
      if (failure) throw failure;
      return true;
    }
    const loaded = await this.load(id);
    if (!loaded) return false;
    const rec = await this.settle(loaded.rec);
    if (!ACTIVE.has(rec.status)) return false;
    const accepted = await this.store.docs.update(JOB_KIND, id, (cur) => {
      const now = cur === null ? null : parseRecord(id, cur);
      if (!now || !ACTIVE.has(now.status)) return { result: false };
      return { body: JSON.stringify({ ...now, status: "cancelling", updated_at: new Date().toISOString() }), result: true };
    });
    if (accepted) await this.coord.setFlag(cancelFlag(id), new Date().toISOString());
    return accepted;
  }
}
