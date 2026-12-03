import type { CodeBuddyConnectJob } from "@/lib/backend";

type Call = (body: { action: "start"; allow_install?: boolean } | { action: "status" | "cancel"; id: string }, signal?: AbortSignal) => Promise<CodeBuddyConnectJob>;

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

/**
 * 请本机服务跑一次 WorkBuddy 接入，直到有结论。
 * 没授权时由官方 CodeBuddy 命令行自己打开官方授权页，用户在那里扫码；本页面不经手账号、链接和登录文件。
 * 中途取消（关掉弹窗、点取消）会通知服务停掉这次接入。
 */
export async function runWorkBuddyAuthorization(call: Call, opts: { allowInstall?: boolean; signal: AbortSignal; onUpdate: (job: CodeBuddyConnectJob) => void; intervalMs?: number }): Promise<CodeBuddyConnectJob> {
  const { signal } = opts;
  // 发起这一步不带 signal：服务可能已经起了接入，拿到编号才能叫停它
  let job = await call({ action: "start", ...(opts.allowInstall ? { allow_install: true } : {}) });
  const cancel = () => { void call({ action: "cancel", id: job.id }).catch(() => {}); };
  if (signal.aborted) { cancel(); throw signal.reason; }
  signal.addEventListener("abort", cancel, { once: true });
  try {
    opts.onUpdate(job);
    while (job.state === "running") {
      await wait(opts.intervalMs ?? 1500, signal);
      job = await call({ action: "status", id: job.id }, signal);
      opts.onUpdate(job);
    }
    return job;
  } finally { signal.removeEventListener("abort", cancel); }
}

/** 扫码剩余时间写成「4:32」；不足一秒按 0:00 算，不出现负数 */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 服务报了剩余毫秒时，换算成本机的截止时刻（按收到的那一刻算，不受两边时钟差影响）。
 * 每次轮询都会再报一次：和手上的截止时刻差不到 1.5 秒就不动，免得倒计时来回跳。
 */
export function nextAuthDeadline(current: number | null, job: Pick<CodeBuddyConnectJob, "state" | "stage" | "authRemainingMs">, now: number): number | null {
  if (job.state !== "running" || job.stage !== "authorize" || typeof job.authRemainingMs !== "number") return null;
  const next = now + Math.max(0, job.authRemainingMs);
  return current !== null && Math.abs(current - next) < 1500 ? current : next;
}

/** 失败时给用户看的一句话：接入程序给的说明优先，没有就按代码说。 */
export function authorizeFailureText(job: Pick<CodeBuddyConnectJob, "code" | "detail">): string {
  const byCode: Record<string, string> = {
    auth_cancelled: "官方授权已取消，原配置保持不变。",
    auth_timeout: "扫码时间已过：官方授权页只等 5 分钟，这次没有授权，原配置保持不变。点「重新授权」会重新打开官方授权页。",
    mirror_integrity_mismatch: "国内镜像下载的命令行和 npm 官方源的校验值对不上，已删除、没有使用。请稍后重试。",
    auth_busy: "这台电脑上已有一次 CodeBuddy 授权在进行，等它结束后再试。",
    npm_not_found: "这台电脑的 Node.js 没带 npm，装不了官方独立命令行。请安装官方 Node.js 后重试，或改用模型 API。",
    remote_forbidden: "远程访问时不能在这里发起授权，请在运行工作台的那台电脑上操作。",
  };
  return (job.code && byCode[job.code]) || job.detail || "接入未完成，原配置保持不变。";
}
