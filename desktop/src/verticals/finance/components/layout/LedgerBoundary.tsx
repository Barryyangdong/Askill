import { useEffect, useState, type ReactNode } from "react";
import { queryClient } from "@/lib/query/client";
import { readLedger } from "@/lib/query/personal";
import { hydrateNotes } from "@/lib/notes";
import { hydrateWatch } from "@/lib/watchlist";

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

export function LedgerBoundary({ pathname, children }: { pathname: string; children: ReactNode }) {
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    loadLedger().then(() => { if (current) setState("ready"); },
      () => { if (current) setState("failed"); });
    return () => { current = false; };
  }, [attempt]);
  const section = pathname.split("/")[1] ?? "";
  const independent = ["", "watch", "workbench", "shortline", "sectors", "signals", "settings"].includes(section);
  return <>
    {state === "failed" && <div role="alert" className="mb-3 rounded-lg border border-warning/40 px-3 py-2 text-sm">
      个人台账读取失败。请检查本机服务，或继续查看可用的行情与设置。
      <button type="button" className="ml-2 text-primary underline" onClick={() => {
        setState("loading"); setAttempt(value => value + 1);
      }}>重试台账</button>
      <p className="mt-2 text-xs text-muted-foreground">
        如本机服务尚未启动，请在项目目录运行启动脚本，待服务就绪后重试。
        Windows 使用 <code>scripts\start.cmd</code>，macOS 或 Linux 使用 <code>./scripts/start</code>。
      </p>
    </div>}
    {state === "ready" || independent ? children : state === "loading" ?
      <p role="status" className="p-4 text-sm text-muted-foreground">正在读取个人台账…</p> : null}
  </>;
}
