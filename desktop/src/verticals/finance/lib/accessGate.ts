/**
 * 请求被明确拒绝（HTTP 401 / 403）以后，什么时候再发。全站的轮询都认它（query/pollRules.ts）。
 *
 * 被拒不是「连不上」：远程访问的口令过期、换了新链接（access_required，desktop/remote-access.ts），或这台设备不让做这件事
 * （remote_forbidden）——条件不变，隔几秒再问一遍还是被拒。当网络故障定时重试，页面开着不动就会一直问。
 *
 * 现在被拒以后不排定时器，等下面任一件事再发一次：
 * - 能用了的信号 `accessRegained()`：台账又读到了（components/layout/LedgerBoundary.tsx）；
 * - 窗口重新获得焦点（用户从别的标签页 / 程序回到这一页，可能刚用完整链接重新打开过）。
 * 用户点「立即重试」照旧马上发。
 */

/** 被明确拒绝（401 / 403）：不按网络故障定时重试 */
export function deniedByServer(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

const regained = new Set<() => void>();

/** 能用了：被拒后等着的请求各发一次 */
export function accessRegained(): void {
  for (const run of [...regained]) { try { run(); } catch { /* 一处重发出错不挡别处 */ } }
}

/** 被拒以后等下一次机会（能用了的信号，或窗口重新获得焦点）再跑一次 `run`；只跑一次。返回取消函数 */
export function waitForAccess(run: () => void): () => void {
  const win = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  let waiting = true;
  const cancel = () => {
    waiting = false;
    regained.delete(fire);
    win?.removeEventListener("focus", fire);
  };
  function fire() {
    if (!waiting) return;
    cancel();
    run();
  }
  regained.add(fire);
  win?.addEventListener("focus", fire);
  return cancel;
}
