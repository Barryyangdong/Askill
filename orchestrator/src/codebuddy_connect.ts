import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 页面上点「连接 WorkBuddy」时，由本机服务代跑 Skill 自带的接入程序（skills/askill/scripts/connect-workbuddy.mjs）。
 * 那套程序负责：找本机命令行 → 真实探测 → 没授权时让官方命令行自己打开官方授权页（用户扫码）→ 再探测 → 保存命令行位置。
 * 这里只转述进度和结论：不读、不存任何登录文件或账号信息，授权页的链接也不经过这里。
 */
export type ConnectState = "running" | "done" | "failed" | "cancelled";
export type ConnectJob = {
  id: string;
  state: ConnectState;
  message: string;
  code?: string;
  detail?: string;
  /** 正在等用户在官方授权页扫码确认时为 "authorize"；其余阶段不给 */
  stage?: "authorize";
  /** 扫码还剩多少毫秒（按接入程序报的授权等待上限算，到 0 时接入程序会结束这次授权）；只在 stage 为 authorize 时给 */
  authRemainingMs?: number;
};

type Spawner = (file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdio: ["ignore", "pipe", "pipe"]; windowsHide: true }) => ChildProcess;

const OVERALL_TIMEOUT = 15 * 60_000;
// 接入程序报的扫码等待超过这个就不当真（官方授权页目前等 5 分钟）
const MAX_AUTH_WAIT = 30 * 60_000;
const MAX_LINE = 240;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
// 授权页地址带一次性参数：即便某一行进度里出现了网址，也不转给页面
const URL_LIKE = /https?:\/\/\S+/g;

export const CONNECT_SCRIPT = path.join("skills", "askill", "scripts", "connect-workbuddy.mjs");

export class CodeBuddyConnects {
  private job?: ConnectJob & { child?: ChildProcess; timer?: ReturnType<typeof setTimeout>; authDeadline?: number };
  private opts: { repoRoot: string; uiOrigin: () => string; spawn?: Spawner; node?: string; timeoutMs?: number; now?: () => number };
  constructor(opts: CodeBuddyConnects["opts"]) { this.opts = opts; }
  private now() { return (this.opts.now ?? Date.now)(); }

  /** 同一时间只跑一个接入；已有在跑的就把它交回去，不再起第二个官方授权页。 */
  start(input: { site?: unknown; allowInstall?: unknown }): ConnectJob {
    if (this.job?.state === "running") return this.view();
    const site = input.site === "international" ? "international" : "cn";
    const script = path.join(this.opts.repoRoot, CONNECT_SCRIPT);
    const id = randomUUID();
    if (!fs.statSync(script, { throwIfNoEntry: false })?.isFile()) {
      this.job = { id, state: "failed", message: "接入未完成", code: "skill_missing", detail: "项目里没有找到 WorkBuddy 接入程序（skills/askill），请重新获取完整源码。" };
      return this.view();
    }
    const args = [script, "--repo", this.opts.repoRoot, "--ui-url", this.opts.uiOrigin(), "--site", site,
      "--launch", "page", "--install-cli", input.allowInstall === true ? "yes" : "no"];
    const child = (this.opts.spawn ?? spawn)(this.opts.node ?? process.execPath, args,
      { cwd: this.opts.repoRoot, env: process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const job: NonNullable<typeof this.job> = { id, state: "running", message: "正在检测本机 WorkBuddy / CodeBuddy 命令行…", child };
    this.job = job;
    let out = "", err = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { out = (out + chunk).slice(-64 * 1024); });
    child.stderr?.on("data", (chunk: string) => {
      err += chunk;
      let end;
      while ((end = err.indexOf("\n")) >= 0) {
        const line = err.slice(0, end).trim();
        err = err.slice(end + 1);
        if (job.state !== "running") continue;
        const wait = authWaitMs(line);
        if (wait !== undefined) { job.authDeadline = this.now() + wait; continue; }
        const msg = progressLine(line);
        // 授权之后的下一条进度（实测连接、保存……）说明扫码这一步已经过去
        if (msg) { job.message = msg; job.authDeadline = undefined; }
      }
      err = err.slice(-8 * 1024);
    });
    job.timer = setTimeout(() => this.stop(job, "failed", "connect_timeout", "接入超过 15 分钟没有结束，已停止。可以再点一次重新开始。"), this.opts.timeoutMs ?? OVERALL_TIMEOUT);
    job.timer.unref?.();
    // 本机服务退出时一并停掉，不留下孤立的接入程序和官方授权会话
    const onExit = () => { if (child.exitCode === null) child.kill("SIGTERM"); };
    process.once("exit", onExit);
    child.once("close", () => process.removeListener("exit", onExit));
    child.once("error", () => this.settle(job, { ok: false, code: "spawn_failed", detail: "无法启动接入程序。" }));
    child.once("close", () => this.settle(job, parseResult(out) ?? { ok: false, code: "setup_failed", detail: lastJsonDetail(err) }));
    return this.view();
  }

  status(id: unknown): ConnectJob | undefined {
    return typeof id === "string" && this.job?.id === id ? this.view() : undefined;
  }

  cancel(id: unknown): ConnectJob | undefined {
    const job = this.job;
    if (typeof id !== "string" || job?.id !== id) return undefined;
    if (job.state === "running") this.stop(job, "cancelled", "auth_cancelled", "已取消本次接入，原配置保持不变。");
    return this.view();
  }

  private stop(job: NonNullable<typeof this.job>, state: ConnectState, code: string, detail: string) {
    if (job.state !== "running") return;
    Object.assign(job, { state, code, detail, message: state === "cancelled" ? "已取消" : "接入未完成", authDeadline: undefined });
    console.log(`[workbuddy-connect] ${state} ${code}`);
    clearTimeout(job.timer);
    // 接入程序收到 SIGTERM 会关掉它拉起的官方命令行，不会留下半截的授权会话
    if (job.child && job.child.exitCode === null) job.child.kill("SIGTERM");
  }

  private settle(job: NonNullable<typeof this.job>, result: { ok: boolean; code?: string; detail?: string }) {
    clearTimeout(job.timer);
    if (job.state !== "running") return;
    job.authDeadline = undefined;
    // 只记结论和错误码（不含说明、链接或账号），下次接不上时能从启动日志看出停在哪
    console.log(`[workbuddy-connect] ${result.ok ? "done" : "failed " + (result.code && CODE.test(result.code) ? result.code : "setup_failed")}`);
    if (result.ok) Object.assign(job, { state: "done", message: "本机服务已通过真实连接测试", code: undefined, detail: undefined });
    else Object.assign(job, { state: "failed", message: "接入未完成", code: result.code && CODE.test(result.code) ? result.code : "setup_failed", detail: clean(result.detail) || "接入未完成。" });
  }

  private view(): ConnectJob {
    const { id, state, message, code, detail, authDeadline } = this.job!;
    const waiting = state === "running" && authDeadline !== undefined;
    return { id, state, message, ...(code ? { code } : {}), ...(detail ? { detail } : {}),
      // 给剩余时长而不是截止时刻：页面按自己收到的时刻倒数，不受两边时钟差影响
      ...(waiting ? { stage: "authorize" as const, authRemainingMs: Math.max(0, authDeadline - this.now()) } : {}) };
  }
}

/** 接入程序在发出官方授权时写一行 {"event":"auth_waiting","timeout_ms":N}；认出来就返回 N，否则 undefined。 */
export function authWaitMs(line: string): number | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const json = JSON.parse(line) as { event?: unknown; timeout_ms?: unknown };
    const ms = json?.event === "auth_waiting" ? json.timeout_ms : undefined;
    return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 && ms <= MAX_AUTH_WAIT ? Math.round(ms) : undefined;
  } catch { return undefined; }
}

function clean(text: unknown): string {
  return typeof text === "string" ? text.replace(URL_LIKE, "").replace(/\s+/g, " ").trim().slice(0, MAX_LINE) : "";
}

/** 只转述接入程序自己写的中文进度；带网址的那条（工作台地址）不要。 */
export function progressLine(line: string): string {
  if (!line || line.startsWith("{") || URL_LIKE.test(line)) { URL_LIKE.lastIndex = 0; return ""; }
  URL_LIKE.lastIndex = 0;
  return /[一-鿿]/.test(line) ? line.slice(0, MAX_LINE) : "";
}

export function parseResult(stdout: string): { ok: boolean; code?: string; detail?: string } | undefined {
  const last = stdout.trim().split("\n").at(-1);
  if (!last) return undefined;
  try {
    const json = JSON.parse(last);
    return json && typeof json === "object" ? { ok: json.ok === true && json.verified === true, code: json.code, detail: json.detail } : undefined;
  } catch { return undefined; }
}

function lastJsonDetail(stderr: string): string | undefined {
  try { return JSON.parse(stderr.trim().split("\n").at(-1) ?? "").detail; } catch { return undefined; }
}
