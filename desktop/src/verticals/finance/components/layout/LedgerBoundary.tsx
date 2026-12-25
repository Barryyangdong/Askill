import { useEffect, useRef, useState, type ReactNode } from "react";
import { queryClient } from "@/lib/query/client";
import { readLedger } from "@/lib/query/personal";
import { hydrateNotes } from "@/lib/notes";
import { hydrateWatch } from "@/lib/watchlist";
import { accessRegained, deniedByServer, waitForAccess } from "@/lib/accessGate";
import { pollWhileVisible } from "@/lib/pollLoop";
import { backoffMs } from "@/lib/query/pollRules";

/** 没读到时从多久起退避（第一次 4 秒，之后翻倍，见 query/pollRules.ts） */
const RETRY_MS = 2000;

// 自选和笔记的本机缓存吃同一份台账；读失败不会生成空台账。
// 台账走查询层（只在内存）：侧栏「我的」和页面里的台账查询直接用这一份，不再等第二遍。
let bootstrap: Promise<void> | undefined;
function loadLedger() {
  if (!bootstrap) {
    const snapshot = readLedger(queryClient);
    bootstrap = Promise.all([hydrateNotes(snapshot), hydrateWatch(snapshot)])
      .then(() => undefined)
      .catch(error => { bootstrap = undefined; throw error; });
  }
  return bootstrap;
}

/**
 * 台账没读到以后隔多久自己再读（毫秒，越隔越久）：本机服务正在重启、刚更新完，起来了就自动补上，提示条留到读到为止。
 * false = 被拒了（远程访问的口令过期、换了新链接）：隔几秒再问还是被拒，等能用了、或回到这一页时再读（lib/accessGate.ts）。
 * 用户点「重试台账」照旧马上读。
 */
export const ledgerRetry = (error: unknown, failures = 1): number | false => backoffMs(error, failures, RETRY_MS);

export function LedgerBoundary({ pathname, children }: { pathname: string; children: ReactNode }) {
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);
  // 上一次没读到以后隔多久再读（见 ledgerRetry）
  const [retry, setRetry] = useState<number | false>(false);
  const failures = useRef(0), denied = useRef(false);
  useEffect(() => {
    let current = true;
    loadLedger().then(() => {
      if (!current) return;
      setState("ready");
      // 被拒之后又读到了：别处停着等的请求也各发一次
      if (denied.current) { denied.current = false; accessRegained(); }
    }, (error: unknown) => {
      if (!current) return;
      denied.current = deniedByServer(error);
      setRetry(ledgerRetry(error, ++failures.current));
      setState("failed");
    });
    return () => { current = false; };
  }, [attempt]);
  useEffect(() => {
    if (state !== "failed") return;
    const again = () => setAttempt(value => value + 1);
    if (retry === false) return waitForAccess(again);
    // 到点了页面还藏着就先不读，露出来再读
    return pollWhileVisible(async () => { again(); return null; }, retry, { firstMs: retry, onShow: false });
  }, [state, attempt, retry]);
  const section = pathname.split("/")[1] ?? "";
  const independent = ["", "watch", "workbench", "shortline", "sectors", "signals", "settings"].includes(section);
  return <>
    {state === "failed" && <div role="alert" className="mb-3 rounded-lg border border-warning/40 px-3 py-2 text-sm">
      个人台账读取失败。请检查本机服务，或继续查看可用的行情与设置。
      <button type="button" className="ml-2 text-primary underline" onClick={() => {
        setState("loading"); setAttempt(value => value + 1);
      }}>重试台账</button>
      <p className="mt-2 text-xs text-muted-foreground">
        如本机服务尚未启动，请在项目目录运行启动脚本，服务就绪后这里会自动重读。
        Windows 使用 <code>scripts\start.cmd</code>，macOS 或 Linux 使用 <code>./scripts/start</code>。
      </p>
    </div>}
    {state === "ready" || independent ? children : state === "loading" ?
      <p role="status" className="p-4 text-sm text-muted-foreground">正在读取个人台账…</p> : null}
  </>;
}
