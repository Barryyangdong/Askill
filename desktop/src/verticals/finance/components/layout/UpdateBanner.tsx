import { useEffect, useState } from "react";
import { ArrowUpCircle, LoaderCircle, X } from "lucide-react";
import { backend } from "@/lib/backend";
import { announceUpdate, onUpdateChanged, runUpdate, upgradeSteps, type UpdateInfo } from "@/lib/update";

/** 页面顶部的新版提示:只在后端说有新版时出现。查失败不打扰,原因在「接入 AI」页的「新版提示」里看 */
export function UpdateBanner() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    backend.update().then((u) => { if (alive) setInfo(u); }).catch(() => { /* 只是提示:查不到就不显示 */ });
    const off = onUpdateChanged((u) => { setInfo(u); setHidden(false); });
    return () => { alive = false; off(); };
  }, []);
  // 一键更新的进度:有值时整条提示换成进度,不再显示按钮
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState("");
  const latest = info?.latest;
  if (hidden || !info?.update_available || !latest) return null;
  const updateNow = async () => {
    setFailure(""); setProgress("正在检查能否更新…");
    try {
      const { result, job } = await runUpdate({
        apply: () => backend.updateApply("apply"), status: () => backend.updateApply("apply_status"), health: backend.health,
      }, setProgress);
      if (result === "reloaded") { setProgress(`已更新到 v${job.to}，正在刷新页面…`); window.location.reload(); return; }
      setProgress("");
      if (result === "manual") setFailure(`已更新到 v${job.to}。${job.detail ?? "请关掉运行中的服务，再重新运行启动命令。"}`);
      else if (result === "timeout") setFailure("已更新，但服务还没重新起来。请看运行启动命令的终端窗口。");
      else setFailure(job.detail ?? "更新没完成，原版本保持不变。");
    } catch (e) {
      setProgress("");
      setFailure(e instanceof Error ? e.message : String(e));
    }
  };
  const act = async (action: "skip" | "disable") => {
    setBusy(true);
    setErr("");
    try {
      setInfo(announceUpdate(await backend.updateAct(action, action === "skip" ? latest.version : undefined)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" aria-label="新版提示" className="flex shrink-0 flex-wrap items-start gap-x-4 gap-y-2 border-b border-primary/20 bg-layer px-4 py-2.5 text-xs md:px-8">
      <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-3" />
      {/* 文字至少 14rem 宽:窄屏时按钮整组换到下一行,不把文字挤成一列 */}
      <div className="min-w-[14rem] flex-1">
        <p>
          <strong className="font-semibold">有新版本 v{latest.version}</strong>（你现在用的是 v{info.current}）。
          <a href={latest.url} target="_blank" rel="noreferrer" className="text-1 underline underline-offset-2">看看更新了什么</a>
        </p>
        <p className="mt-1 text-muted-foreground">{upgradeSteps(info.install)}</p>
        {err && <p role="alert" className="mt-1 text-destructive err-icon">没能保存：{err}</p>}
        {progress && <p role="status" className="mt-1 flex items-center gap-1.5 text-1"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />{progress}</p>}
        {failure && <p role="alert" className="mt-1 text-1">{failure}</p>}
      </div>
      {!progress && <div className="flex flex-wrap items-center gap-2">
        {info.install === "source" && <button disabled={busy} onClick={() => void updateNow()}
          className="h-7 rounded border border-line-strong bg-selected px-2.5 font-medium text-1 hover:bg-layer disabled:opacity-50">立即更新</button>}
        <button disabled={busy} onClick={() => void act("skip")} className="h-7 rounded border border-line-strong px-2.5 hover:bg-layer disabled:opacity-50">这个版本不再提示</button>
        <button disabled={busy} onClick={() => void act("disable")} title="关掉后不再联网检查；可在「接入 AI」页的「新版提示」里重新打开"
          className="h-7 rounded border border-line-strong px-2.5 hover:bg-layer disabled:opacity-50">关掉新版提示</button>
        <button onClick={() => setHidden(true)} aria-label="这次先不提示" title="这次先不提示（下次打开还会提示）"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
      </div>}
    </div>
  );
}
