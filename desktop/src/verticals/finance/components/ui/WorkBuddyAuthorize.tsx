import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { ApiError, backend, friendlyAgentError } from "@/lib/backend";
import { authorizeFailureText, runWorkBuddyAuthorization } from "@/lib/workbuddyAuthorize";

type Phase = "idle" | "running" | "install" | "failed" | "saving" | "done";

const PRIVACY = "授权页由腾讯官方 CodeBuddy 打开，在浏览器里用微信扫码确认。本页面不经手账号、授权链接和登录文件。";

/**
 * 「一键授权接入」WorkBuddy：请本机服务跑 Skill 的接入程序。
 * 已授权就直接实测；没授权时官方命令行自己打开官方授权页，用户扫码后这里自动继续；
 * 内置命令行不支持外部授权时，问过用户再装官方独立命令行。
 * 服务那边测通之后，由 onConnected 在当前浏览器再实测一次并保存（测试通过才保存）。
 */
export function WorkBuddyAuthorize({ autoStart = false, onConnected }: { autoStart?: boolean; onConnected: () => Promise<void> | void }) {
  const [phase, setPhase] = useState<Phase>(autoStart ? "running" : "idle");
  const [message, setMessage] = useState(autoStart ? "正在检测本机 WorkBuddy / CodeBuddy 命令行…" : "");
  const inFlight = useRef<AbortController | null>(null);
  const connected = useRef(onConnected);
  connected.current = onConnected;

  const run = useCallback(async (allowInstall = false) => {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPhase("running");
    setMessage(allowInstall ? "正在安装腾讯官方独立 CodeBuddy 命令行…" : "正在检测本机 WorkBuddy / CodeBuddy 命令行…");
    try {
      const job = await runWorkBuddyAuthorization(backend.codeBuddyConnect, {
        allowInstall, signal: controller.signal, onUpdate: (next) => setMessage(next.message),
      });
      if (controller.signal.aborted) return;
      if (job.state === "done") {
        setPhase("saving"); setMessage("授权完成，正在当前浏览器实测并保存…");
        await connected.current();
        if (!controller.signal.aborted) { setPhase("done"); setMessage("WorkBuddy 已接入。"); }
      } else if (job.code === "install_consent_required") {
        setPhase("install");
      } else { setPhase("failed"); setMessage(authorizeFailureText(job)); }
    } catch (e) {
      if (controller.signal.aborted) return;
      setPhase("failed");
      setMessage(e instanceof ApiError && e.code === "remote_forbidden" ? authorizeFailureText({ code: "remote_forbidden" }) : friendlyAgentError(e));
    } finally { if (inFlight.current === controller) inFlight.current = null; }
  }, []);

  const cancel = () => {
    inFlight.current?.abort();
    inFlight.current = null;
    setPhase("failed"); setMessage("已取消本次接入，原配置保持不变。");
  };

  useEffect(() => {
    // 推迟一拍：StrictMode 的预演在发请求前就被取消，不会起两次官方授权
    const timer = autoStart ? window.setTimeout(() => void run(), 0) : undefined;
    return () => { window.clearTimeout(timer); inFlight.current?.abort(); inFlight.current = null; };
  }, [autoStart, run]);

  return (
    <section aria-label="WorkBuddy 一键授权接入" data-workbuddy-authorize={phase} className="space-y-2 text-caption leading-relaxed text-2">
      {phase === "idle" && <>
        <button type="button" onClick={() => void run()} className="rounded border border-line-strong px-3 py-1.5 text-xs font-medium text-1 hover:bg-layer">一键授权接入</button>
        <p className="text-muted-foreground">{PRIVACY}</p>
      </>}
      {(phase === "running" || phase === "saving") && <>
        <p role="status" className="flex items-center gap-2 text-1"><LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />{message}</p>
        <p className="text-muted-foreground">{PRIVACY} 扫码确认后这里会自动继续。</p>
        {phase === "running" && <button type="button" onClick={cancel} className="text-xs text-2 underline decoration-line-strong underline-offset-2 hover:decoration-current">取消</button>}
      </>}
      {phase === "install" && <>
        <p role="alert">WorkBuddy 桌面版的内置命令行不支持从这里授权，需要先装腾讯官方独立 CodeBuddy 命令行：npm 包 <span className="font-mono">@tencent-ai/codebuddy-code</span>，从 npm 官方源下载，装在你的用户目录里，不放进项目数据。</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => void run(true)} className="rounded border border-line-strong px-3 py-1.5 text-xs font-medium text-1 hover:bg-layer">安装并继续授权</button>
          <button type="button" onClick={() => setPhase("idle")} className="text-xs text-2 underline decoration-line-strong underline-offset-2 hover:decoration-current">暂不安装</button>
        </div>
      </>}
      {phase === "failed" && <>
        <p role="alert" className="alert-error">{message}</p>
        <button type="button" onClick={() => void run()} className="rounded border border-line-strong px-3 py-1.5 text-xs font-medium text-1 hover:bg-layer">重新授权</button>
      </>}
      {phase === "done" && <p role="status" className="text-1">{message}</p>}
    </section>
  );
}
