import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { backend, friendlyAgentError } from "@/lib/backend";
import { saveLlm } from "@/lib/llm";
import { LLM_KEY } from "@/lib/llmStore";
import { connectWorkBuddy } from "@/lib/aiConnection";

/** Explicit Skill handoff only: merely opening settings never configures a provider. */
export function WorkBuddySetup({ onDone }: { onDone: (message: string) => void }) {
  const [state, setState] = useState("正在自动连接 WorkBuddy…");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    // Deferring one tick lets StrictMode cancel its rehearsal before any request.
    const timer = window.setTimeout(() => { void (async () => {
      try {
        const result = await connectWorkBuddy({
          read: () => localStorage.getItem(LLM_KEY), probe: backend.llmProbe, save: saveLlm,
        }, ctl.signal);
        if (ctl.signal.aborted) return;
        if (result.ok) onDone(result.message);
        else { setFailed(true); setState(result.message); }
      } catch (e) { if (!ctl.signal.aborted) { setFailed(true); setState(friendlyAgentError(e)); } }
    })(); }, 0);
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, []);
  return <section aria-label="Skill 自动接入 WorkBuddy" className="mb-4 rounded border border-border p-4 text-sm">
    <strong>WorkBuddy 自动接入</strong><p role={failed ? "alert" : "status"} className="mt-2 text-muted-foreground">{state}</p>
    {failed && <p className="mt-2 text-xs text-muted-foreground">接入未完成，原配置保持不变。由 Skill 继续检查 CLI 和登录状态。</p>}
  </section>;
}

/** Mounted outside the routed page so browsing during official login keeps the same handoff. */
export function WorkBuddyWorkspaceSetup({ id }: { id: string }) {
  const [message, setMessage] = useState("正在接入 WorkBuddy，可先浏览盯盘与复盘。");
  const [done, setDone] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!id || dismissed) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 30 * 60_000;
    const poll = async () => {
      let stage;
      try {
        stage = (await backend.claimWorkBuddySetup(id, controller.signal)).state;
      } catch {
        if (controller.signal.aborted) return;
        setMessage("暂时连不上本机服务，恢复后会继续接入。");
      }
      if (controller.signal.aborted) return;
      if ((!stage || stage === "waiting") && Date.now() < deadline) {
        timer = setTimeout(poll, stage ? 2500 : 5000);
        return;
      }
      if (stage === "verified") {
        try {
          const result = await connectWorkBuddy({
            read: () => localStorage.getItem(LLM_KEY), probe: backend.llmProbe, save: saveLlm,
          }, controller.signal);
          if (controller.signal.aborted) return;
          setMessage(result.message);
        } catch (e) { if (controller.signal.aborted) return; setMessage(friendlyAgentError(e)); }
      } else setMessage(stage === "failed" ? "WorkBuddy 接入未完成，详情可在 Skill 中查看。" : "本次自动接入已结束，可到设置检查 AI 连接。");
      setDone(true);
    };
    timer = setTimeout(poll, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, dismissed]);
  if (!id || dismissed) return null;
  return <section aria-label="WorkBuddy 接入进度" className="mb-3 flex flex-wrap items-center gap-3 rounded border p-2 text-xs">
    <span role="status">{message}</span>
    {done && <><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/settings">接入 AI 设置</Link>
      <button type="button" onClick={() => setDismissed(true)}>关闭提示</button></>}
  </section>;
}
