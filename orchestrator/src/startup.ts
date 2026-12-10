#!/usr/bin/env node
/**
 * macOS / Linux 产品启动器：预检 → 同时启动本机 API、后台进程与浏览器界面 → 等待页面与 API 真实可用 → 打开浏览器。
 *
 * 这里属于分发 Core，只负责进程、端口与健康检查，不知道任何垂类业务。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ensureAccessToken, isPlainRemoteHttp, normalizePublicUrl, type AccessToken } from "./access_token.ts";
import { readConfiguredDataRoot, resolveDataRoot } from "./data_root.ts";
import { ACCESS_COOKIE, PRODUCT_NAME } from "./brand.ts";
import { chooseStartupPorts, DEFAULT_API_PORT, DEFAULT_UI_PORT, portRequestFrom, productAlreadyRunning, takePortArgs, type PortChoice } from "./startup_ports.ts";
import { BACKGROUND_PROCESS_ENV } from "./background_services.ts";
import { ChildSupervisor, RESTART_EXIT_CODE, type SupervisorOptions } from "./supervisor.ts";
import { ensureUiBuild } from "./ui_build.ts";

export interface StartupArgs {
  openBrowser: boolean;
  help: boolean;
  /** 远程访问模式：页面对外开放（先打包再由 vite preview 提供），每个请求都要过访问口令 */
  remote: boolean;
  /** 云平台给页面端口（默认 UI_PORT）分配的公网根地址；给了就直接拼出发给使用者的链接 */
  publicUrl: string | null;
  /** 重新生成访问口令，旧链接立即失效 */
  rotateAccess: boolean;
  /** 用已经打包好的页面（desktop/dist，由 vite preview 提供），不起开发服务器、不重新打包。免安装包用它 */
  prebuilt: boolean;
  /**
   * 用开发服务器（热更新，改代码用）。默认不用：本机也先打包（源码变了才重打，见 ui_build.ts）再由 vite preview 提供 ——
   * 开发服务器每个页面第一次打开现编译、React 是开发版，慢一点的电脑上打开页面、切换都要等。
   */
  dev: boolean;
  /** 用户指定的页面 / 本机 API 端口；null = 用默认（被占用或被系统保留时自动换），见 startup_ports.ts */
  port: number | null;
  apiPort: number | null;
}

const USAGE = [
  "用法: scripts/start [--no-open] [--dev | --prebuilt] [--port <端口>] [--api-port <端口>] [--remote [--public-url <地址>] [--rotate-access]]",
  "  --no-open          启动后不自动打开浏览器",
  "  （默认）           先打包页面再提供（第一次约半分钟，之后只在代码更新后重新打包），打开页面、切换都快",
  "  --dev              用开发服务器（改代码时热更新；打开页面会慢一些）。也可以设环境变量 VRA_UI_DEV=1",
  "  --prebuilt         用已经打包好的页面（desktop/dist），不检查、不重新打包。免安装包用它",
  `  --port <端口>       页面端口。默认 ${DEFAULT_UI_PORT}，被占用或被系统保留时自动换一个空闲的，打开的就是实际用的地址；`,
  "                     指定了就只用它，不能用直接报错。远程访问模式下页面端口不自动换",
  `  --api-port <端口>   本机 API 端口（默认 ${DEFAULT_API_PORT}，规则同上）。两个端口也可以用环境变量 VRA_UI_PORT / VRA_API_PORT 指定`,
  "  --remote           远程访问模式：页面对外开放，凭访问链接进入（先打包页面，首次约半分钟）。",
  "                     给云端 Agent 部署在自己的云电脑上、再把链接发给使用者用；本机自己用不需要它",
  `  --public-url <地址> 云平台给页面端口（默认 ${DEFAULT_UI_PORT}）分配的公网根地址（如 https://xxx.example.app），直接拼出发给使用者的链接`,
  "  --rotate-access    换一条新的访问链接（先停掉正在运行的服务；新服务起来后旧链接立即失效）",
].join("\n");

export function parseStartupArgs(args: readonly string[]): StartupArgs {
  const ports = takePortArgs(args);
  const out: StartupArgs = {
    openBrowser: true, help: false, remote: false, publicUrl: null, rotateAccess: false, prebuilt: false, dev: false, port: ports.ui, apiPort: ports.api,
  };
  if (out.port !== null && out.port === out.apiPort) throw new Error(`--port 和 --api-port 不能相同（都是 ${out.port}）`);
  args = ports.rest;
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--no-open") out.openBrowser = false;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--remote") out.remote = true;
    else if (arg === "--rotate-access") out.rotateAccess = true;
    else if (arg === "--prebuilt") out.prebuilt = true;
    else if (arg === "--dev") out.dev = true;
    else if (arg === "--public-url" || arg.startsWith("--public-url=")) {
      const value = arg === "--public-url" ? args[++i] : arg.slice("--public-url=".length);
      if (!value || value.startsWith("--")) throw new Error("--public-url 后面要跟地址，如 --public-url https://xxx.example.app");
      out.publicUrl = normalizePublicUrl(value);
    } else unknown.push(arg);
  }
  if (unknown.length > 0) throw new Error(`未知参数:${unknown.join(", ")}（可用:--no-open、--dev、--prebuilt、--port、--api-port、--remote、--public-url、--rotate-access、--help）`);
  if (!out.remote && (out.publicUrl !== null || out.rotateAccess)) throw new Error("--public-url 和 --rotate-access 只能和 --remote 一起用");
  if (out.dev && out.prebuilt) throw new Error("--dev 和 --prebuilt 不能一起用");
  if (out.dev && out.remote) throw new Error("远程访问模式不能用开发服务器（--dev）：页面对外只走打包好的");
  return out;
}

/** 要不要用开发服务器：--dev 或环境变量 VRA_UI_DEV=1 */
export function uiDevRequested(args: Pick<StartupArgs, "dev">, env: NodeJS.ProcessEnv = process.env): boolean {
  return args.dev || /^(1|true|yes|on)$/i.test((env.VRA_UI_DEV ?? "").trim());
}

export function repoRootFromStartup(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** 启动前只查会让两棵进程必然失败的条件；业务配置完整性由 doctor 负责。 */
export function startupMissingFiles(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  prebuilt = false,
): string[] {
  const configured = readConfiguredDataRoot(repoRoot);
  const dataRoot = resolveDataRoot(repoRoot, configured, env);
  const required: [string, string][] = [
    [path.join(repoRoot, "orchestrator", "node_modules", "@modelcontextprotocol", "sdk", "package.json"), "orchestrator 依赖"],
    [path.join(repoRoot, "desktop", "node_modules", "vite", "package.json"), "界面依赖"],
    [path.join(dataRoot, "config.json"), "产品初始化配置"],
  ];
  if (prebuilt) required.push([path.join(repoRoot, "desktop", "dist", "index.html"), "打包好的页面（desktop/dist）"]);
  return required.filter(([file]) => !fs.existsSync(file)).map(([, label]) => label);
}

/**
 * 子进程各拿什么环境(后台 worker 进程与 API 同一份 apiEnv)。远程模式:访问口令只给页面服务器(平台放在环境变量里的也从 API 那份剥掉);
 * API 只知道自己在远程模式 —— 页面不能改这台机器要运行的程序位置,页面填的模型地址只收 https 公网域名。
 * 本机模式:外面环境里残留的 VRA_REMOTE / VRA_PUBLIC_URL 一律去掉,不能因此对外开放或误开远程限制。
 * 推送里的链接要用对外地址:API 只拿到 VRA_PUSH_LINK_BASE(不是口令,只用来拼链接),不拿 VRA_PUBLIC_URL。
 */
/**
 * Linux(glibc)的内存分配器调成「大块用完就还给系统」:后台进程每 30 秒要过手几十 MB 的数据,
 * 默认设置下大块会越攒越多碎片,进程常驻内存涨到堆的好几倍(2026-12-10 网站版实测 JS 堆不到 170MB,进程 600–800MB,
 * 被容器内存上限反复杀掉)。使用者自己设过的不覆盖;macOS / Windows 不认这些变量,不设。
 */
export const LINUX_MALLOC_ENV: Readonly<Record<string, string>> = {
  MALLOC_ARENA_MAX: "2",
  MALLOC_MMAP_THRESHOLD_: "131072",
  MALLOC_TRIM_THRESHOLD_: "131072",
};
export function withMallocTuning(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== "linux") return env;
  const out = { ...env };
  for (const [k, v] of Object.entries(LINUX_MALLOC_ENV)) if (out[k] === undefined) out[k] = v;
  return out;
}

export function startupChildEnvs(env: NodeJS.ProcessEnv, access: Pick<AccessToken, "token"> | null, publicUrl: string | null,
  ports: Pick<PortChoice, "ui" | "api"> = { ui: DEFAULT_UI_PORT, api: DEFAULT_API_PORT }, platform: NodeJS.Platform = process.platform):
  { apiEnv: NodeJS.ProcessEnv; uiEnv: NodeJS.ProcessEnv } {
  // 两个进程都知道实际端口：页面服务器按它监听、把 /api 转给对的 API；API 拼推送里的本机链接要用页面端口
  // VRA_LAUNCHER_RESTART:告诉 API 这个启动器会接住「更新完请重启」
  // VRA_BACKGROUND_PROCESS=separate:定时任务与后台服务放在独立的 worker 进程(用 apiEnv 启动),API 只处理 HTTP
  env = withMallocTuning({ ...env, VRA_UI_PORT: String(ports.ui), VRA_API_PORT: String(ports.api), VRA_LAUNCHER_RESTART: "1", [BACKGROUND_PROCESS_ENV]: "separate" }, platform);
  if (!access) {
    const local: NodeJS.ProcessEnv = { ...env };
    delete local.VRA_REMOTE;
    delete local.VRA_PUBLIC_URL;
    delete local.VRA_PUSH_LINK_BASE;
    return { apiEnv: local, uiEnv: local };
  }
  const uiEnv: NodeJS.ProcessEnv = { ...env, VRA_REMOTE: "1", VRA_ACCESS_TOKEN: access.token };
  if (publicUrl) uiEnv.VRA_PUBLIC_URL = publicUrl; else delete uiEnv.VRA_PUBLIC_URL;
  const apiEnv: NodeJS.ProcessEnv = { ...env, VRA_REMOTE: "1" };
  delete apiEnv.VRA_ACCESS_TOKEN;
  delete apiEnv.VRA_PUBLIC_URL;
  if (publicUrl) apiEnv.VRA_PUSH_LINK_BASE = publicUrl; else delete apiEnv.VRA_PUSH_LINK_BASE;
  return { apiEnv, uiEnv };
}

/**
 * 选端口（规则见 startup_ports.ts）。换链接时页面端口被占 = 旧服务还拿着旧口令在跑：不停掉它，换了也不生效。
 */
export async function resolveStartupPorts(
  args: Pick<StartupArgs, "remote" | "rotateAccess" | "port" | "apiPort">,
  env: NodeJS.ProcessEnv,
  deps: Parameters<typeof chooseStartupPorts>[1] = {},
): Promise<PortChoice> {
  try {
    return await chooseStartupPorts(portRequestFrom({ ui: args.port, api: args.apiPort }, env, args), deps);
  } catch (error) {
    if (args.rotateAccess) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n换新访问链接要先停掉正在运行的服务（在它的终端按 Ctrl+C），再运行 scripts/start --remote --rotate-access；新服务起来后旧链接和旧 cookie 才失效。`);
    }
    throw error;
  }
}

export interface WaitReadyOptions {
  probe: () => Promise<boolean>;
  failure?: () => string | null;
  timeoutMs?: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** 可测试的就绪循环：重试网络瞬断，同时在子进程提前退出时立即停止等待。 */
export async function waitUntilReady(options: WaitReadyOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const intervalMs = options.intervalMs ?? 250;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const started = now();
  while (now() - started < timeoutMs) {
    const failed = options.failure?.();
    if (failed) throw new Error(failed);
    if (await options.probe()) return;
    await sleep(intervalMs);
  }
  throw new Error(`启动等待超过 ${Math.ceil(timeoutMs / 1000)} 秒，请查看上方日志。`);
}

function tokenFile(repoRoot: string, env: NodeJS.ProcessEnv): string {
  const configured = readConfiguredDataRoot(repoRoot);
  return path.join(resolveDataRoot(repoRoot, configured, env), "api.token");
}

function apiToken(repoRoot: string, env: NodeJS.ProcessEnv): string {
  if (env.VRA_API_TOKEN && env.VRA_API_TOKEN.length >= 16) return env.VRA_API_TOKEN;
  try {
    const token = fs.readFileSync(tokenFile(repoRoot, env), "utf8").trim();
    return token.length >= 16 ? token : "";
  } catch {
    return "";
  }
}

/** 跑一个必须成功的前置步骤（远程模式的页面打包），失败就停在这里，不带着旧页面或空目录对外 */
async function reachable(url: string, headers?: Record<string, string>): Promise<boolean> {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(1_000) });
    return response.ok;
  } catch {
    return false;
  }
}

function childFailure(label: string, child: ChildProcess, launchError: Error | null): string | null {
  if (launchError) return `${label}无法启动:${launchError.message}`;
  if (child.exitCode !== null) return `${label}启动失败（退出码 ${child.exitCode}）。`;
  if (child.signalCode !== null) return `${label}启动失败（信号 ${child.signalCode}）。`;
  return null;
}

export const WORKER_GIVE_UP_NOTE = "后台进程已停止自动重启:定时任务和持续监测暂停,页面仍可使用。排查上方日志后重新运行启动命令即可恢复。";

export interface BackendSupervisors {
  /** 本机 API:放弃重启 / 正常收工 / 请求整套重启(退出码 75)时由关停监视器接手 */
  api: ChildSupervisor;
  /** 后台进程:崩溃各自重启;放弃重启时只记日志,不连累页面与 API */
  worker: ChildSupervisor;
}

/**
 * 守护本机 API 与后台进程:两者各自按退避重启、互不牵连 —— API 崩溃不打断定时任务和持续监测,反之亦然。
 * 后台进程放弃重启(连续失败)时只打一行说明,页面照常可用;API 放弃时仍由关停监视器同步关闭整套(与以前一样)。
 */
export function superviseBackend(opts: {
  spawnApi: () => ChildProcess;
  spawnWorker: () => ChildProcess;
  log?: (line: string) => void;
  supervisor?: Omit<SupervisorOptions, "label" | "spawn" | "log">;
}): BackendSupervisors {
  const log = opts.log ?? ((line: string) => console.error(line));
  const api = new ChildSupervisor({ ...opts.supervisor, label: "本机 API", spawn: opts.spawnApi, log }).start();
  const worker = new ChildSupervisor({ ...opts.supervisor, label: "后台进程", spawn: opts.spawnWorker, log });
  worker.once("exit", (code: number | null, signal: NodeJS.Signals | null, detail?: string | null) => {
    log(`[start] ${detail ?? `后台进程已退出(${code === null ? `信号 ${signal ?? "未知"}` : `退出码 ${code}`})。`}${WORKER_GIVE_UP_NOTE}`);
  });
  worker.start();
  return { api, worker };
}

/** 关停时:先让守护器不再重启,再结束它当前的子进程 */
export function stopSupervised(supervisors: readonly ChildSupervisor[], kill: (child: ChildProcess) => void = stopChild): void {
  for (const supervisor of supervisors) {
    const child = supervisor.stop();
    if (child) kill(child);
  }
}

export function stopChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  try {
    if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch {
    try { child.kill("SIGTERM"); } catch { /* 已退出 */ }
  }
}

function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : null;
  if (!command) return;
  const opener = spawn(command, [url], { detached: true, stdio: "ignore" });
  opener.once("error", () => { /* 没有 opener 时终端里仍有可点击地址 */ });
  opener.unref();
}

type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export interface ShutdownOutcome {
  /** restart = 本机 API 更新完代码,请求用新代码整套重启 */
  kind: "signal" | "child_exit" | "restart";
  message?: string;
  signal?: StopSignal;
}

export interface ShutdownMonitor {
  wait: Promise<ShutdownOutcome>;
  dispose: () => void;
}

/**
 * 信号监听必须在首个异步健康检查前装好；否则启动窗口内 Ctrl+C/关闭终端会绕过 finally，
 * 留下 detached 的 API 与界面进程组。
 */
/** 能报告退出的东西:子进程本身,或守护它的 ChildSupervisor(放弃重启时第三个参数是说明) */
export type ExitSource = Pick<NodeJS.EventEmitter, "once" | "removeListener">;

export function createShutdownMonitor(
  api: ExitSource,
  ui: ExitSource,
  signalSource: NodeJS.Process = process,
): ShutdownMonitor {
  let settled = false;
  let resolveOutcome: (outcome: ShutdownOutcome) => void = () => {};
  const wait = new Promise<ShutdownOutcome>((resolve) => { resolveOutcome = resolve; });
  const finish = (outcome: ShutdownOutcome) => {
    if (settled) return;
    settled = true;
    resolveOutcome(outcome);
  };
  const signalHandlers = new Map<StopSignal, () => void>([
    ["SIGINT", () => finish({ kind: "signal", signal: "SIGINT" })],
    ["SIGTERM", () => finish({ kind: "signal", signal: "SIGTERM" })],
    ["SIGHUP", () => finish({ kind: "signal", signal: "SIGHUP" })],
  ]);
  const exited = (label: string, code: number | null, signal: NodeJS.Signals | null, detail?: string | null) => {
    finish({
      kind: "child_exit",
      message: detail ? `${detail}另一进程将同步关闭。`
        : `${label}已停止（${code === null ? `信号 ${signal ?? "未知"}` : `退出码 ${code}`}），另一进程将同步关闭。`,
    });
  };
  const apiExit = (code: number | null, signal: NodeJS.Signals | null, detail?: string | null) =>
    code === RESTART_EXIT_CODE ? finish({ kind: "restart" }) : exited("本机 API", code, signal, detail);
  const uiExit = (code: number | null, signal: NodeJS.Signals | null) => exited("浏览器界面", code, signal);
  for (const [signal, handler] of signalHandlers) signalSource.once(signal, handler);
  api.once("exit", apiExit);
  ui.once("exit", uiExit);

  return {
    wait,
    dispose: () => {
      for (const [signal, handler] of signalHandlers) signalSource.removeListener(signal, handler);
      api.removeListener("exit", apiExit);
      ui.removeListener("exit", uiExit);
    },
  };
}

export async function runStartup(
  args: StartupArgs,
  repoRoot = repoRootFromStartup(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<void | { restart: StartupArgs }> {
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (process.platform === "win32") {
    throw new Error(args.remote ? "远程访问模式目前只支持 macOS / Linux。" : "Windows 请运行 scripts\\start.cmd。");
  }

  const missing = startupMissingFiles(repoRoot, env, args.prebuilt);
  if (missing.length > 0) {
    throw new Error(`还没有完成安装（缺少:${missing.join("、")}）。请先运行 scripts/setup${args.prebuilt ? "；用 --prebuilt 还要先在 desktop 目录运行 npm run build" : ""}。`);
  }
  const ports = await resolveStartupPorts(args, env, { alreadyRunning: port => productAlreadyRunning(port, repoRoot, env) });
  for (const note of ports.notes) console.log(`[start] ${note}`);

  // 远程模式：口令只交给页面服务器（环境变量），本机 API 进程拿不到也用不着
  const access = args.remote ? ensureAccessToken(repoRoot, env, args.rotateAccess) : null;
  const desktopDir = path.join(repoRoot, "desktop");
  const viteBin = path.join(desktopDir, "node_modules", "vite", "bin", "vite.js");
  const { apiEnv, uiEnv } = startupChildEnvs(env, access, args.publicUrl, ports);
  // 页面默认用打包好的（源码变了才重打）；--dev 或 VRA_UI_DEV=1 用开发服务器。本机打包失败时这次先用开发服务器，照样能用
  let preview = Boolean(access) || args.prebuilt || !uiDevRequested(args, env);
  if (preview && !args.prebuilt) {
    try {
      await ensureUiBuild(repoRoot, uiEnv);
    } catch (error) {
      if (access) throw error;
      console.log(`[start] ${error instanceof Error ? error.message : String(error)} 这次先用开发服务器（打开页面会慢一些），下次启动再打包。`);
      preview = false;
    }
  }

  const detached = true;
  // 本机 API 与后台进程各由一个守护器拉起:非 0 退出(崩溃 / 被杀)按 1s、2s、4s…(上限 30s)自动重启,
  // 互不牵连。API 连续 5 次失败才放弃并同步关闭页面;退出码 0 视为正常收工,与以前一样同步关闭。
  const spawnApi = () => spawn(process.execPath, ["orchestrator/src/api.ts", "--port", String(ports.api), "--host", "127.0.0.1"], {
    cwd: repoRoot, env: apiEnv, detached, stdio: "inherit",
  });
  // 后台进程:定时任务 + 持续监测等,不监听任何端口;状态经数据目录交给 API(见 background_services.ts)
  const spawnWorker = () => spawn(process.execPath, ["orchestrator/src/worker.ts"], {
    cwd: repoRoot, env: apiEnv, detached, stdio: "inherit",
  });
  const { api, worker } = superviseBackend({ spawnApi, spawnWorker });
  // 绑定策略交给 Vite 配置：默认回环；VRA_LAN=1 开放开发界面；远程模式由 vite preview 对外。API 始终只绑回环。
  // 打包好的页面（--prebuilt）本机模式也由 vite preview 提供，同样只听回环。
  const uiBase = `http://127.0.0.1:${ports.ui}`;
  const ui = preview
    ? spawn(process.execPath, [viteBin, "preview"], { cwd: desktopDir, env: uiEnv, detached, stdio: "inherit" })
    : spawn("npm", ["run", "dev", "--prefix", "desktop"], { cwd: repoRoot, env: uiEnv, detached, stdio: "inherit" });
  let uiLaunchError: Error | null = null;
  ui.once("error", (error) => { uiLaunchError = error; });
  const shutdown = createShutdownMonitor(api, ui);

  try {
    const startupOutcome = await Promise.race([
      waitUntilReady({
        // API 启动期间崩溃由守护器重启;只有它放弃了才算启动失败
        failure: () => (api.done ? api.giveUpMessage ?? "本机 API 已退出。" : null) ?? childFailure("浏览器界面", ui, uiLaunchError),
        probe: async () => {
          const token = apiToken(repoRoot, env);
          if (!token) return false;
          const [apiOk, uiOk] = await Promise.all([
            reachable(`http://127.0.0.1:${ports.api}/health`, { Authorization: `Bearer ${token}` }),
            reachable(uiBase, access ? { Cookie: `${ACCESS_COOKIE}=${access.token}` } : undefined),
          ]);
          return apiOk && uiOk;
        },
      }).then(() => ({ kind: "ready" as const })),
      shutdown.wait,
    ]);
    if (startupOutcome.kind === "signal") return;
    if (startupOutcome.kind === "child_exit") throw new Error(startupOutcome.message);
    if (startupOutcome.kind === "restart") return restartArgs(args, ports);

    const url = access ? `${uiBase}/?access=${access.token}` : uiBase;
    if (access) console.log(remoteLinkLines(access, args.publicUrl, args.rotateAccess, ports.ui).join("\n"));
    else console.log(`\n${PRODUCT_NAME} 已启动:${url}\n按 Ctrl+C 关闭。`);
    if (args.openBrowser) openBrowser(url);
    const stopOutcome = await shutdown.wait;
    if (stopOutcome.kind === "child_exit") throw new Error(stopOutcome.message);
    if (stopOutcome.kind === "restart") {
      console.log(`\n[start] 已更新到新版本，正在重启…`);
      return restartArgs(args, ports);
    }
  } finally {
    shutdown.dispose();
    stopChild(ui);
    stopSupervised([api, worker]);
  }
}

/**
 * 更新后重启用的参数:端口固定成这次实际用的(页面标签页的地址不变),不再开浏览器,不再换访问口令。
 */
export function restartArgs(args: StartupArgs, ports: Pick<PortChoice, "ui" | "api">): { restart: StartupArgs } {
  return { restart: { ...args, openBrowser: false, rotateAccess: false, help: false, port: ports.ui, apiPort: ports.api } };
}

export function startupArgv(args: StartupArgs): string[] {
  const out = ["--port", String(args.port), "--api-port", String(args.apiPort)];
  if (!args.openBrowser) out.push("--no-open");
  if (args.remote) out.push("--remote");
  if (args.publicUrl) out.push("--public-url", args.publicUrl);
  if (args.prebuilt) out.push("--prebuilt");
  if (args.dev) out.push("--dev");
  return out;
}

/** 等端口空出来(旧的页面和 API 退干净),最多等 timeoutMs */
export async function waitPortsFree(ports: number[], timeoutMs = 20_000): Promise<boolean> {
  const free = (port: number) => new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await Promise.all(ports.map(free))).every(Boolean)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/** 用新代码重新跑启动器:支持 execve 就原地替换(终端、进程号都不变),否则起一个子进程并跟着它退出 */
async function relaunch(args: StartupArgs): Promise<never> {
  await waitPortsFree([args.port!, args.apiPort!]);
  const entry = fileURLToPath(import.meta.url);
  const argv = [process.execPath, entry, ...startupArgv(args)];
  const execve = (process as unknown as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (typeof execve === "function") execve(process.execPath, argv, process.env);
  const child = spawn(process.execPath, argv.slice(1), { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise<never>(() => child.once("exit", (code) => process.exit(code ?? 1)));
}

/** 链接本身就是凭据：只打在终端里给部署者看，不写日志文件 */
/** 远程模式启动成功后打印给部署者(云端 Agent)看的几行:本机链接、发给使用者的链接、口令从哪来、风险提示 */
export function remoteLinkLines({ token, source }: AccessToken, publicUrl: string | null, rotated: boolean,
  uiPort = DEFAULT_UI_PORT): string[] {
  const link = (base: string) => `${base}/?access=${token}`;
  const lines = [
    "",
    `${PRODUCT_NAME} 已启动（远程访问模式）。按 Ctrl+C 关闭。`,
    `本机打开：${link(`http://127.0.0.1:${uiPort}`)}`,
    publicUrl
      ? `发给使用者的链接：${link(publicUrl)}`
      : `发给使用者的链接：把云平台给 ${uiPort} 端口分配的公网地址（只用 https 的那个）接上 /?access=${token}`,
    source === "env" ? "（访问口令来自环境变量 VRA_ACCESS_TOKEN。）"
      : source === "file" ? "（沿用上次的访问链接，机器重启也不变。）"
      : rotated ? "（已换成新的访问链接；之前发出去的旧链接已经失效。）" : "（新生成的访问链接，之后重启沿用同一条。）",
    "⚠️ 拿到链接的人能用这台机器上的全部功能（包括这里已登录的订阅 Agent），只发给你要给的人；",
    "   换新链接、让旧链接失效：先在这里按 Ctrl+C 停掉服务，再运行 scripts/start --remote --rotate-access（新服务起来后旧链接才失效）",
  ];
  if (!publicUrl) {
    lines.push("提示：启动时加 --public-url <平台给的 https 地址>，访问 cookie 才能确定带上 Secure 标记（有的代理不告诉后台用户走的是 https）。");
  }
  if (publicUrl && isPlainRemoteHttp(publicUrl)) {
    lines.push("⚠️ 这个公网地址是明文 http：使用者在页面里填的 API key 会明文经过网络。请改用平台给的 https 地址。");
  }
  return lines;
}

function isEntryPath(argv1: string | undefined): boolean {
  return /[\\/]startup\.(ts|js|mjs|cjs)$/.test(argv1 ?? "");
}

if (isEntryPath(process.argv[1])) {
  let args: StartupArgs;
  try {
    args = parseStartupArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[start] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  runStartup(args).then((result) => result ? relaunch(result.restart) : undefined).catch((error) => {
    console.error(`[start] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
