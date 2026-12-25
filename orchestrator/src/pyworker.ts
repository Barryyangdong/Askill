/**
 * 常驻 Python 进程池(NDJSON 协议)。
 *
 * 为什么:页面与后台循环取数频繁,一次一进程时每次都要冷启动解释器、重新 import 依赖库
 * (CPU 0.1–1 秒),持续采集一天上万次。池里常驻 2–4 个进程,依次处理请求。
 *
 * 协议(与 `.agents/skills/data-access/scripts/fetch_endpoint.py --serve` 对应,一行一个 JSON):
 *   进程启动后先写 `{"ready": true, "protocol": 1, "pid": …}`;
 *   请求 `{"id": n, …调用方字段, "env": {变化的环境变量}}`;应答 `{"id": n, "exit_code", "envelope", "stderr", "error"?}`。
 *   stdin 关闭即退出 —— 本进程退出或被杀时管道随之关闭,子进程不会成为孤儿。
 *
 * 行为约定:
 * - 每个子进程同一时刻只处理一个请求;请求排队(有上限,满了直接拒绝,不无限堆积)。
 * - 请求分两档:`high`(有人在等,默认)和 `low`(后台、补数)。空出来的进程先给 high;
 *   low 最多占 size−1 个进程(池里至少留一个给 high,size=1 时留不出来),
 *   排了超过 `lowMaxWaitMs` 的 low 插到 high 前面(仍受「留一个」约束)—— 后台不会被页面请求饿死。
 *   只有一个进程时,插队每 `lowMaxWaitMs` 至多一次:积压时排着的 low 往往个个都超时,不限的话会一个接一个全跑在 high 前面。
 *   档位可以给函数,派活那一刻才求值:后台发起的取数中途有页面请求合并进来,就按 high 排(改了档位后调 `reprioritized()`)。
 * - 再往上一档 `now`:用户当场点开、正盯着等的取数(比如点开的一张图)。排在所有 high / low 前面(含排太久的 low);
 *   进程都在忙时多起一个进程专门接它(总数最多 size + 1)。high、low 合起来最多占 size 个进程,
 *   多出来的那个只给 now —— 不然一屏页面的批量取数会把点开的那张图挤到后面(实测排队 6–11 秒)。
 * - 每个请求有超时;超时只能杀掉那个子进程(解释器里的调用无法从外部打断),之后按需重启。
 * - 调用方可用 AbortSignal 取消,取消后立即以 `cancelled` 失败。还在排队的直接移出;正在执行的让它跑完、应答丢掉
 *   (杀掉的话下一个请求要等解释器冷启动,比等它跑完更久),从派出去算起满 `CANCELLED_RUN_MS` 还没完才杀。
 * - 子进程崩溃、启动失败:连续失败按指数退避再试;退避期间若一个可用进程都没有,
 *   排队与新来的请求立即以 `unavailable` 失败 —— 调用方据此退回一次一进程的老路径。
 * - 子进程处理满一定请求数或空闲一段时间后自行退役,控制内存、不占资源。
 * - 子进程的 stderr 按行转给日志(先过调用方提供的脱敏函数、截断、限速)。
 * - 池在空闲时不阻止本进程退出;本进程退出时同步杀掉所有子进程。
 *
 * 本文件是 Core:不含任何垂类概念,协议里的业务字段由调用方组装。
 */
import { spawn, type ChildProcess } from "node:child_process";

export type PyWorkerErrorCode = "unavailable" | "queue_full" | "timeout" | "cancelled" | "crashed" | "overflow" | "protocol" | "closed";

export class PyWorkerError extends Error {
  readonly code: PyWorkerErrorCode;
  constructor(code: PyWorkerErrorCode, message: string) {
    super(message);
    this.name = "PyWorkerError";
    this.code = code;
  }
}

/** 没人等了的执行中请求,从派出去算起最多跑这么久;到点还没完就杀掉那个子进程 */
export const CANCELLED_RUN_MS = 10_000;

export interface PyWorkerReply {
  exit_code: number | null;
  envelope: unknown;
  stderr: string;
  error?: string;
  /** 处理这次请求的子进程 pid(诊断与测试用) */
  pid: number;
}

export interface PyWorkerPoolOptions {
  command: string;
  args: string[];
  cwd: string;
  /** 子进程启动时的环境(每次启动时取一次) */
  env: () => Record<string, string>;
  /** 最多几个子进程,默认 3 */
  size?: number;
  /** 排队上限,默认 64 */
  maxQueue?: number;
  /** 等 ready 行的时限,默认 20 秒 */
  startTimeoutMs?: number;
  /** 每个子进程处理多少个请求后退役,默认 500 */
  maxRequestsPerWorker?: number;
  /** 空闲多久退役,默认 5 分钟 */
  idleMs?: number;
  /**
   * 至少一直备着几个子进程,默认 0:空闲退役不退到这个数以下,退役、崩溃后补上,`warm()` 先起好。
   * 第一个请求不用等 Python 启动(约 3 秒)。
   */
  keepWarm?: number;
  /** low 档排了这么久就插到 high 前面,默认 30 秒 */
  lowMaxWaitMs?: number;
  /** 被取消的执行中请求最多跑多久(从派出去算起),默认 CANCELLED_RUN_MS */
  cancelledRunMs?: number;
  /** 单行应答上限,默认 64 MB */
  maxLineBytes?: number;
  /** 连续失败的退避:首次等待与上限,默认 1 秒 / 60 秒 */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** 被杀子进程从 SIGTERM 到 SIGKILL 的宽限,默认 2 秒 */
  killGraceMs?: number;
  log?: (line: string) => void;
  /** 写日志前的脱敏 */
  redact?: (text: string) => string;
}

export interface PyWorkerCallOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** 本次请求希望子进程看到的完整环境;只把与子进程启动时不同的项发过去(null = 本次取消该变量) */
  env?: Record<string, string>;
  /** 档位,默认 high。给函数时在派活那一刻求值(见文件头) */
  priority?: PyWorkerPriority | (() => PyWorkerPriority);
  /** 派给子进程、开始执行时叫一次(调用方据此区分「还在排队」和「已经在跑」) */
  onStart?: () => void;
}

export type PyWorkerPriority = "now" | "high" | "low";

export interface PyWorkerStats {
  workers: number;
  busy: number;
  queued: number;
  /** 排队里 low 档的个数(含在 queued 里) */
  queuedLow: number;
  spawned: number;
  served: number;
  crashes: number;
  startFailures: number;
  unavailableUntil: number;
}

interface Job {
  id: number;
  request: Record<string, unknown>;
  env?: Record<string, string>;
  resolve: (r: PyWorkerReply) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
  worker?: Worker;
  lane: () => PyWorkerPriority;
  queuedAt: number;
  /** 派出去的时刻 */
  startedAt?: number;
  /** 不管有没有人等,最晚跑到这一刻 */
  deadline: number;
  onStart?: () => void;
  /** 派出去那一刻是不是 low(算「low 占了几个进程」用) */
  ranLow?: boolean;
  /** 派出去那一刻是不是 now(多出来的那个进程只给 now;算 high / low 占了几个进程时不算它) */
  ranNow?: boolean;
}

type WorkerState = "starting" | "idle" | "busy" | "retiring" | "dead";

interface Worker {
  child: ChildProcess;
  pid: number;
  state: WorkerState;
  spawnEnv: Record<string, string>;
  served: number;
  job: Job | null;
  /** 被我们主动停掉的原因;非空时退出不算崩溃 */
  stopping: PyWorkerErrorCode | "retire" | null;
  /** 被停掉时是否还没握手(握手前被停 = 启动失败) */
  stoppedWhileStarting: boolean;
  buf: Buffer[];
  bufLen: number;
  errLine: string;
  logBudget: number;
  logWindowStart: number;
  startTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  /** 手上那个请求被取消了:到点还没应答就杀 */
  abandonTimer: NodeJS.Timeout | null;
  killTimer: NodeJS.Timeout | null;
}

const LIVE = new Set<ChildProcess>();
let exitHookInstalled = false;
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => { for (const c of LIVE) { try { c.kill("SIGKILL"); } catch { /* 已退出 */ } } });
}

const LOG_LINES_PER_MIN = 30;
const LOG_LINE_MAX = 300;

export class PyWorkerPool {
  readonly #o: Required<Omit<PyWorkerPoolOptions, "log" | "redact">> & Pick<PyWorkerPoolOptions, "log" | "redact">;
  readonly #workers = new Set<Worker>();
  readonly #queue: Job[] = [];
  #nextId = 1;
  #failures = 0;
  #retryAt = 0;
  #retryTimer: NodeJS.Timeout | null = null;
  #closed = false;
  /** 上一次派出 low 的时刻(只有一个进程时限制插队用) */
  #lastLowAt = 0;
  #stats = { spawned: 0, served: 0, crashes: 0, startFailures: 0 };

  constructor(opts: PyWorkerPoolOptions) {
    this.#o = {
      size: 3, maxQueue: 64, startTimeoutMs: 20_000, maxRequestsPerWorker: 500, idleMs: 300_000, keepWarm: 0, lowMaxWaitMs: 30_000, cancelledRunMs: CANCELLED_RUN_MS,
      maxLineBytes: 64 * 1024 * 1024, backoffBaseMs: 1_000, backoffMaxMs: 60_000, killGraceMs: 2_000,
      ...opts,
    };
    installExitHook();
  }

  get stats(): PyWorkerStats {
    let busy = 0;
    for (const w of this.#workers) if (w.state === "busy") busy++;
    const queuedLow = this.#queue.filter(j => j.lane() === "low").length;
    return { workers: this.#workers.size, busy, queued: this.#queue.length, queuedLow, ...this.#stats, unavailableUntil: this.#availableNow() ? 0 : this.#retryAt };
  }

  /** 发一个请求。失败一律抛 PyWorkerError;`unavailable` 表示池现在起不来,调用方应走备用路径。 */
  call(request: Record<string, unknown>, opts: PyWorkerCallOptions): Promise<PyWorkerReply> {
    if (this.#closed) return Promise.reject(new PyWorkerError("closed", "进程池已关闭"));
    if (opts.signal?.aborted) return Promise.reject(new PyWorkerError("cancelled", "已取消"));
    if (!this.#availableNow()) return Promise.reject(new PyWorkerError("unavailable", "常驻进程暂时起不来"));
    const p = opts.priority;
    const norm = (v: PyWorkerPriority | undefined): PyWorkerPriority => (v === "low" || v === "now" ? v : "high");
    const lane = typeof p === "function" ? () => norm(p()) : () => norm(p);
    // 两档各自一个排队上限:后台一下子塞满,页面请求照样排得进来
    const mine = lane();
    if (this.#queue.filter(j => j.lane() === mine).length >= this.#o.maxQueue) return Promise.reject(new PyWorkerError("queue_full", `排队已满(${this.#o.maxQueue})`));
    return new Promise<PyWorkerReply>((resolve, reject) => {
      const job: Job = { id: this.#nextId++, request, env: opts.env, resolve, reject, settled: false, signal: opts.signal, lane, queuedAt: Date.now(),
        deadline: Date.now() + opts.timeoutMs, ...(opts.onStart ? { onStart: opts.onStart } : {}),
        timer: setTimeout(() => this.#fail(job, new PyWorkerError("timeout", `超时(${Math.round(opts.timeoutMs / 1000)} 秒)`)), Math.max(1, opts.timeoutMs)) };
      if (opts.signal) {
        job.onAbort = () => this.#cancel(job);
        opts.signal.addEventListener("abort", job.onAbort, { once: true });
      }
      this.#queue.push(job);
      this.#dispatch();
    });
  }

  /** 排队请求的档位变了(档位函数的返回值变了):重新派一次活 */
  reprioritized(): void {
    this.#dispatch();
  }

  /** 先把要一直备着的子进程起好(keepWarm 个;正在退避、已关闭时不起) */
  warm(): void {
    if (this.#closed || Date.now() < this.#retryAt) return;
    const live = [...this.#workers].filter(w => w.state !== "dead" && w.state !== "retiring").length;
    for (let i = live; i < Math.min(this.#o.keepWarm, this.#o.size); i++) this.#spawn();
  }

  /** 关闭:拒绝排队请求,关掉子进程的 stdin 让它们自行退出,宽限后强杀。 */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#retryTimer) { clearTimeout(this.#retryTimer); this.#retryTimer = null; }
    for (const job of this.#queue.splice(0)) this.#settle(job, new PyWorkerError("closed", "进程池已关闭"));
    const exits = [...this.#workers].map(w => new Promise<void>(resolve => {
      if (w.state === "dead") return resolve();
      w.child.once("close", () => resolve());
      if (w.job) this.#settle(w.job, new PyWorkerError("closed", "进程池已关闭"));
      this.#stop(w, "closed");
    }));
    await Promise.all(exits);
  }

  // ---------------- 内部 ----------------

  /** 没有可用子进程而且还在退避期内 = 不可用 */
  #availableNow(): boolean {
    if (Date.now() >= this.#retryAt) return true;
    for (const w of this.#workers) if (w.state === "idle" || w.state === "busy" || w.state === "starting") return true;
    return false;
  }

  /** low 还能再占几个进程:size−1 减去正在跑 low 的(size=1 时不设限) */
  #lowRoom(): number {
    if (this.#o.size <= 1) return Infinity;
    let lowBusy = 0;
    for (const w of this.#workers) if (w.state === "busy" && w.job?.ranLow) lowBusy++;
    return this.#o.size - 1 - lowBusy;
  }

  /** high、low 合起来还能再占几个进程:size 减去正在跑 high / low 的(多出来的那个只给 now) */
  #normalRoom(): number {
    let busy = 0;
    for (const w of this.#workers) if (w.state === "busy" && w.job && !w.job.ranNow) busy++;
    return this.#o.size - busy;
  }

  /** 下一个该派的请求(不取出):最早的 now > 排太久的 low > 最早的 high > 最早的 low;low 没名额时只看 high */
  #pick(): number {
    let now = -1, high = -1, low = -1;
    for (let i = 0; i < this.#queue.length && now < 0; i++) {
      const l = this.#queue[i]!.lane();
      if (l === "now") now = i; else if (l === "low") { if (low < 0) low = i; } else if (high < 0) high = i;
    }
    if (now >= 0) return now;
    if (this.#normalRoom() <= 0) return -1;
    const lowOk = low >= 0 && this.#lowRoom() > 0;
    const nowMs = Date.now();
    const mayJump = this.#o.size > 1 || nowMs - this.#lastLowAt >= this.#o.lowMaxWaitMs;
    if (lowOk && mayJump && nowMs - this.#queue[low]!.queuedAt >= this.#o.lowMaxWaitMs) return low;
    if (high >= 0) return high;
    return lowOk ? low : -1;
  }

  #dispatch(): void {
    if (this.#closed) return;
    while (this.#queue.length) {
      const idle = [...this.#workers].find(w => w.state === "idle");
      if (!idle) break;
      const i = this.#pick();
      if (i < 0) break;
      this.#run(idle, this.#queue.splice(i, 1)[0]!);
    }
    if (!this.#queue.length) return;
    const live = [...this.#workers].filter(w => w.state !== "dead" && w.state !== "retiring");
    const starting = live.filter(w => w.state === "starting").length;
    // 排队里能派得出去的:now 全算;high 全算、low 只算还有名额的(留给 high 的那个进程不为 low 起),
    // 两者合起来不超过 high / low 还能占的进程数
    let nowN = 0, highN = 0, lowN = 0;
    for (const j of this.#queue) { const l = j.lane(); if (l === "now") nowN++; else if (l === "low") lowN++; else highN++; }
    const runnable = nowN + Math.min(highN + Math.min(lowN, Math.max(0, this.#lowRoom())), Math.max(0, this.#normalRoom()));
    // 需要的新进程数 = 还没被正在启动的进程认领的可派请求,且总数不超过 size(有 now 在等时 size + 1)
    const cap = this.#o.size + (nowN > 0 ? 1 : 0);
    const want = Math.min(runnable - starting, cap - live.length);
    if (want <= 0) return;
    if (Date.now() < this.#retryAt) {
      if (!live.length) {
        for (const job of this.#queue.splice(0)) this.#settle(job, new PyWorkerError("unavailable", "常驻进程暂时起不来"));
      } else this.#scheduleRetry();
      return;
    }
    for (let i = 0; i < want; i++) this.#spawn();
  }

  #scheduleRetry(): void {
    if (this.#retryTimer || this.#closed) return;
    this.#retryTimer = setTimeout(() => { this.#retryTimer = null; this.#dispatch(); }, Math.max(0, this.#retryAt - Date.now()));
    this.#retryTimer.unref();
  }

  #spawn(): void {
    const spawnEnv = this.#o.env();
    let child: ChildProcess;
    try {
      child = spawn(this.#o.command, this.#o.args, { cwd: this.#o.cwd, env: spawnEnv, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      this.#startFailed(`起不来:${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.#stats.spawned++;
    const w: Worker = { child, pid: child.pid ?? -1, state: "starting", spawnEnv, served: 0, job: null, stopping: null, stoppedWhileStarting: false,
      buf: [], bufLen: 0, errLine: "", logBudget: LOG_LINES_PER_MIN, logWindowStart: Date.now(), startTimer: null, idleTimer: null, abandonTimer: null, killTimer: null };
    this.#workers.add(w);
    LIVE.add(child);
    w.startTimer = setTimeout(() => { this.#log(w, "启动超时"); this.#stop(w, "timeout"); }, this.#o.startTimeoutMs);
    child.stdin?.on("error", () => undefined);   // EPIPE:子进程已退,交给 close 处理
    child.stdout?.on("data", (c: Buffer) => this.#onStdout(w, c));
    child.stderr?.on("data", (c: Buffer) => this.#onStderr(w, c));
    child.on("error", (e) => {
      this.#log(w, `进程错误:${e.message}`);
      // 起不来(ENOENT / EACCES)时不一定还有 close 事件:没有 pid 就当它已经退出
      if (child.pid === undefined) this.#onClose(w, null, null);
    });
    child.on("close", (code, sig) => this.#onClose(w, code, sig));
    this.#setRef(w, true);
  }

  /** 忙时保持本进程存活;空闲时不阻止本进程退出 */
  #setRef(w: Worker, on: boolean): void {
    const handles = [w.child, w.child.stdin, w.child.stdout, w.child.stderr] as unknown as ({ ref?: () => void; unref?: () => void } | null)[];
    for (const h of handles) { try { if (on) h?.ref?.(); else h?.unref?.(); } catch { /* 已关闭 */ } }
  }

  #onStdout(w: Worker, chunk: Buffer): void {
    // 已经在停它了:这时候才到的话没人要(还没起好就关了的,「起好了」那一句才到),不当协议错误
    if (w.stopping) return;
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(10, start);
      if (nl < 0) break;
      const part = chunk.subarray(start, nl);
      const line = w.bufLen ? Buffer.concat([...w.buf, part]).toString("utf8") : part.toString("utf8");
      w.buf = []; w.bufLen = 0;
      start = nl + 1;
      this.#onLine(w, line);
      if (w.state === "dead" || w.stopping) return;
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      w.bufLen += rest.length;
      if (w.bufLen > this.#o.maxLineBytes) {
        w.buf = []; w.bufLen = 0;
        if (w.job) this.#settle(w.job, new PyWorkerError("overflow", `应答超过 ${Math.round(this.#o.maxLineBytes / 1024 / 1024)} MB`));
        this.#stop(w, "overflow");
        return;
      }
      w.buf.push(Buffer.from(rest));
    }
  }

  #onLine(w: Worker, line: string): void {
    if (!line.trim()) return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(line) as Record<string, unknown>; }
    catch { return this.#protocolError(w, "应答不是 JSON"); }
    if (w.state === "starting") {
      if (msg.ready !== true || msg.protocol !== 1) return this.#protocolError(w, "握手不对");
      if (w.startTimer) { clearTimeout(w.startTimer); w.startTimer = null; }
      w.state = "idle";
      this.#failures = 0;
      this.#retryAt = 0;
      this.#idle(w);
      return;
    }
    const job = w.job;
    if (!job || msg.id !== job.id) return this.#protocolError(w, "应答编号对不上");
    w.job = null;
    if (w.abandonTimer) { clearTimeout(w.abandonTimer); w.abandonTimer = null; }
    w.served++;
    this.#stats.served++;
    this.#failures = 0;
    const exit = msg.exit_code;
    this.#settle(job, null, {
      exit_code: typeof exit === "number" ? exit : null,
      envelope: msg.envelope ?? null,
      stderr: typeof msg.stderr === "string" ? msg.stderr : "",
      ...(typeof msg.error === "string" ? { error: msg.error } : {}),
      pid: w.pid,
    });
    if (w.served >= this.#o.maxRequestsPerWorker) this.#stop(w, "retire");
    else this.#idle(w);
  }

  #protocolError(w: Worker, why: string): void {
    this.#log(w, `协议错误:${why}`);
    if (w.job) this.#settle(w.job, new PyWorkerError("protocol", `常驻进程${why}`));
    this.#stop(w, "protocol");
  }

  #idle(w: Worker): void {
    w.state = "idle";
    this.#setRef(w, false);
    if (w.idleTimer) clearTimeout(w.idleTimer);
    const arm = () => {
      w.idleTimer = setTimeout(() => {
        if (w.state !== "idle") return;
        // 要一直备着的那几个不退役,接着等
        const live = [...this.#workers].filter(x => x.state !== "dead" && x.state !== "retiring").length;
        if (live <= this.#o.keepWarm) arm(); else this.#stop(w, "retire");
      }, this.#o.idleMs);
      w.idleTimer.unref();
    };
    arm();
    this.#dispatch();
  }

  #run(w: Worker, job: Job): void {
    if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null; }
    w.state = "busy";
    w.job = job;
    job.worker = w;
    job.ranLow = job.lane() === "low";
    job.ranNow = job.lane() === "now";
    job.startedAt = Date.now();
    if (job.ranLow) this.#lastLowAt = job.startedAt;
    this.#setRef(w, true);
    const env = envDelta(w.spawnEnv, job.env);
    // 当场要的带上记号:取数脚本在各进程共用的限速队里也让它排前面(common.py 的 _em_take_turn)
    const line = JSON.stringify({ ...job.request, id: job.id, ...(job.ranNow ? { urgent: true } : {}), ...(env ? { env } : {}) }) + "\n";
    w.child.stdin?.write(line);
    job.onStart?.();
  }

  /** 取消:马上回给调用方。正在跑的不杀,让它跑完(应答到了按编号对上、丢掉),满时限还没完才杀 */
  #cancel(job: Job): void {
    const w = job.worker;
    const err = new PyWorkerError("cancelled", "已取消");
    if (job.settled || !w || w.job !== job) return this.#fail(job, err);
    this.#settle(job, err);
    const left = Math.min(job.startedAt! + this.#o.cancelledRunMs, job.deadline) - Date.now();
    w.abandonTimer = setTimeout(() => { if (w.job === job) { w.job = null; this.#stop(w, "cancelled"); } }, Math.max(0, left));
    // 没人等它了:不为它拦着本进程退出
    w.abandonTimer.unref();
    this.#setRef(w, false);
  }

  /** 超时(或取消时还在排队):还在排队就移出队列;正在跑就杀掉那个子进程 */
  #fail(job: Job, err: PyWorkerError): void {
    if (job.settled) return;
    const i = this.#queue.indexOf(job);
    if (i >= 0) this.#queue.splice(i, 1);
    const w = job.worker;
    this.#settle(job, err);
    if (w && w.job === job) { w.job = null; this.#stop(w, err.code); }
  }

  #settle(job: Job, err: Error | null, reply?: PyWorkerReply): void {
    if (job.settled) return;
    job.settled = true;
    clearTimeout(job.timer);
    if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
    if (err) job.reject(err); else job.resolve(reply!);
  }

  /** 主动停一个子进程:退役 = 关 stdin 让它自己退;其余 = SIGTERM,宽限后 SIGKILL */
  #stop(w: Worker, why: PyWorkerErrorCode | "retire"): void {
    if (w.state === "dead" || w.stopping) return;
    w.stopping = why;
    w.stoppedWhileStarting = w.state === "starting";
    w.state = "retiring";
    if (w.startTimer) { clearTimeout(w.startTimer); w.startTimer = null; }
    if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null; }
    if (w.abandonTimer) { clearTimeout(w.abandonTimer); w.abandonTimer = null; }
    try { w.child.stdin?.end(); } catch { /* 已关闭 */ }
    if (why !== "retire" && why !== "closed") { try { w.child.kill("SIGTERM"); } catch { /* 已退出 */ } }
    w.killTimer = setTimeout(() => { try { w.child.kill("SIGKILL"); } catch { /* 已退出 */ } }, this.#o.killGraceMs);
    w.killTimer.unref();
    // 关闭时保持引用,等子进程真正退出(close() 的 Promise 才能兑现);其余情况不阻止本进程退出
    this.#setRef(w, why === "closed");
    // 计划内的停止(退役 / 超时 / 取消)腾出名额,排队的请求可以立刻起新进程;
    // 出错的停止等进程真正退出、记过失败(决定要不要退避)之后再说
    if (!w.stoppedWhileStarting && (why === "retire" || why === "timeout" || why === "cancelled")) this.#dispatch();
  }

  #onClose(w: Worker, code: number | null, sig: NodeJS.Signals | null): void {
    if (w.state === "dead") return;
    const wasStarting = w.state === "starting" || w.stoppedWhileStarting;
    w.state = "dead";
    this.#workers.delete(w);
    LIVE.delete(w.child);
    for (const t of [w.startTimer, w.idleTimer, w.abandonTimer, w.killTimer]) if (t) clearTimeout(t);
    if (w.errLine) { this.#log(w, w.errLine); w.errLine = ""; }
    const planned = w.stopping;
    if (w.job) {
      this.#settle(w.job, new PyWorkerError("crashed", `常驻进程意外退出(退出码 ${code ?? sig})`));
      w.job = null;
    }
    if (planned === "closed" || (!wasStarting && (planned === "retire" || planned === "timeout" || planned === "cancelled"))) {
      // 计划内:不算失败
    } else if (wasStarting) {
      this.#startFailed(`启动失败(退出码 ${code ?? sig})`);
      return;
    } else {
      this.#stats.crashes++;
      this.#bumpFailure();
      this.#log(w, `意外退出(退出码 ${code ?? sig})`);
    }
    this.#dispatch();
    // 退役、崩溃后把要一直备着的补上(崩溃后的退避期内不补,过了退避再补)
    if (this.#o.keepWarm > 0 && !this.#closed) {
      const t = setTimeout(() => this.warm(), Math.max(1_000, this.#retryAt - Date.now()));
      t.unref();
    }
  }

  #startFailed(why: string): void {
    this.#stats.startFailures++;
    this.#bumpFailure();
    this.#o.log?.(`[pyworker] ${why}`);
    this.#dispatch();
  }

  #bumpFailure(): void {
    this.#failures++;
    const wait = Math.min(this.#o.backoffMaxMs, this.#o.backoffBaseMs * 2 ** (this.#failures - 1));
    this.#retryAt = Date.now() + wait;
  }

  #onStderr(w: Worker, chunk: Buffer): void {
    const text = w.errLine + chunk.toString("utf8");
    const lines = text.split("\n");
    w.errLine = (lines.pop() ?? "").slice(-LOG_LINE_MAX * 4);
    for (const l of lines) if (l.trim()) this.#log(w, l);
  }

  #log(w: Worker, line: string): void {
    if (!this.#o.log) return;
    const now = Date.now();
    if (now - w.logWindowStart > 60_000) { w.logWindowStart = now; w.logBudget = LOG_LINES_PER_MIN; }
    if (w.logBudget <= 0) return;
    if (--w.logBudget === 0) { this.#o.log(`[pyworker ${w.pid}] 日志过多,本分钟其余行省略`); return; }
    const clean = (this.#o.redact ?? ((s: string) => s))(line).slice(0, LOG_LINE_MAX);
    this.#o.log(`[pyworker ${w.pid}] ${clean}`);
  }
}

/** 本次请求的环境相对子进程启动时的差异:新增 / 改变的给值,删除的给 null。没有差异返回 undefined。 */
export function envDelta(base: Record<string, string>, want?: Record<string, string>): Record<string, string | null> | undefined {
  if (!want) return undefined;
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(want)) if (base[k] !== v) out[k] = v;
  for (const k of Object.keys(base)) if (!(k in want)) out[k] = null;
  return Object.keys(out).length ? out : undefined;
}
