import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { ApiError, backend, friendlyAgentError } from "@/lib/backend";
import { authorizeFailureText, formatCountdown, nextAuthDeadline, runWorkBuddyAuthorization } from "@/lib/workbuddyAuthorize";

export type AuthorizePhase = "idle" | "running" | "install" | "failed" | "saving" | "done";

const PRIVACY = "授权页由腾讯官方 CodeBuddy 打开，在浏览器里用微信扫码确认。本页面不经手账号、授权链接和登录文件。";
const BUTTON = "rounded border border-line-strong px-3 py-1.5 text-xs font-medium text-1 hover:bg-layer";
const LINK = "text-xs text-2 underline decoration-line-strong underline-offset-2 hover:decoration-current";

/** 等扫码时的倒计时：还有时间就说还剩多久，到点了说正在结束，不催促 */
export function ScanCountdown({ remainingMs }: { remainingMs: number }) {
  return remainingMs > 0
    ? <p className="text-1">请在 <span className="num">{formatCountdown(remainingMs)}</span> 内扫码确认，超时需要重新授权。</p>
    : <p className="text-1">扫码时间已到，正在结束这次授权…</p>;
}

export interface WorkBuddyAuthorizePanelProps {
  phase: AuthorizePhase;
  message: string;
  /** 正在等扫码时的剩余毫秒；不在这一步就不给 */
  remainingMs?: number | null;
  onStart: () => void;
  onInstall: () => void;
  onSkipInstall: () => void;
  onCancel: () => void;
}

/** 一键授权的展示部分：只按 props 渲染，发起、轮询和倒计时在 WorkBuddyAuthorize 里 */
export function WorkBuddyAuthorizePanel({ phase, message, remainingMs, onStart, onInstall, onSkipInstall, onCancel }: WorkBuddyAuthorizePanelProps) {
  const scanning = phase === "running" && typeof remainingMs === "number";
  return (
    <section aria-label="WorkBuddy 一键授权接入" data-workbuddy-authorize={phase} className="space-y-2 text-caption leading-relaxed text-2">
      {phase === "idle" && <>
        <button type="button" onClick={onStart} className={BUTTON}>一键授权接入</button>
        <p className="text-muted-foreground">{PRIVACY}</p>
      </>}
      {(phase === "running" || phase === "saving") && <>
        <p role="status" className="flex items-center gap-2 text-1"><LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />{message}</p>
        {scanning && <ScanCountdown remainingMs={remainingMs} />}
        <p className="text-muted-foreground">{PRIVACY} 扫码确认后这里会自动继续。</p>
        {phase === "running" && <button type="button" onClick={onCancel} className={LINK}>取消</button>}
      </>}
      {phase === "install" && <>
        <p role="alert">WorkBuddy 桌面版的内置命令行不支持从这里授权，需要先装腾讯官方独立 CodeBuddy 命令行：npm 包 <span className="font-mono">@tencent-ai/codebuddy-code</span>，先从 npm 官方源下载，连不上时改用国内镜像 npmmirror 并与官方源核对校验值；装在你的用户目录里，不放进项目数据。</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={onInstall} className={BUTTON}>安装并继续授权</button>
          <button type="button" onClick={onSkipInstall} className={LINK}>暂不安装</button>
        </div>
      </>}
      {phase === "failed" && <>
        <p role="alert" className="alert-error">{message}</p>
        <button type="button" onClick={onStart} className={BUTTON}>重新授权</button>
      </>}
      {phase === "done" && <p role="status" className="text-1">{message}</p>}
    </section>
  );
}

/**
 * 「一键授权接入」WorkBuddy：请本机服务跑 Skill 的接入程序。
 * 已授权就直接实测；没授权时官方命令行自己打开官方授权页，用户扫码后这里自动继续；
 * 等扫码时按服务报的剩余时间倒数（官方授权页只等 5 分钟），到点由接入程序结束这次授权。
 * 内置命令行不支持外部授权时，问过用户再装官方独立命令行。
 * 服务那边测通之后，由 onConnected 在当前浏览器再实测一次并保存（测试通过才保存）。
 */
export function WorkBuddyAuthorize({ autoStart = false, onConnected }: { autoStart?: boolean; onConnected: () => Promise<void> | void }) {
  const [phase, setPhase] = useState<AuthorizePhase>(autoStart ? "running" : "idle");
  const [message, setMessage] = useState(autoStart ? "正在检测本机 WorkBuddy / CodeBuddy 命令行…" : "");
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef<AbortController | null>(null);
  const connected = useRef(onConnected);
  connected.current = onConnected;

  const run = useCallback(async (allowInstall = false) => {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPhase("running");
    setDeadline(null);
    setMessage(allowInstall ? "正在安装腾讯官方独立 CodeBuddy 命令行…" : "正在检测本机 WorkBuddy / CodeBuddy 命令行…");
    try {
      const job = await runWorkBuddyAuthorization(backend.codeBuddyConnect, {
        allowInstall, signal: controller.signal, onUpdate: (next) => {
          setMessage(next.message);
          const at = Date.now();
          setNow(at);
          setDeadline((current) => nextAuthDeadline(current, next, at));
        },
      });
      if (controller.signal.aborted) return;
      setDeadline(null);
      if (job.state === "done") {
        setPhase("saving"); setMessage("授权完成，正在当前浏览器实测并保存…");
        await connected.current();
        if (!controller.signal.aborted) { setPhase("done"); setMessage("WorkBuddy 已接入。"); }
      } else if (job.code === "install_consent_required") {
        setPhase("install");
      } else { setPhase("failed"); setMessage(authorizeFailureText(job)); }
    } catch (e) {
      if (controller.signal.aborted) return;
      setDeadline(null);
      setPhase("failed");
      setMessage(e instanceof ApiError && e.code === "remote_forbidden" ? authorizeFailureText({ code: "remote_forbidden" }) : friendlyAgentError(e));
    } finally { if (inFlight.current === controller) inFlight.current = null; }
  }, []);

  // 只在等扫码时每秒走一次表
  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const cancel = () => {
    inFlight.current?.abort();
    inFlight.current = null;
    setDeadline(null);
    setPhase("failed"); setMessage("已取消本次接入，原配置保持不变。");
  };

  useEffect(() => {
    // 推迟一拍：StrictMode 的预演在发请求前就被取消，不会起两次官方授权
    const timer = autoStart ? window.setTimeout(() => void run(), 0) : undefined;
    return () => { window.clearTimeout(timer); inFlight.current?.abort(); inFlight.current = null; };
  }, [autoStart, run]);

  return <WorkBuddyAuthorizePanel phase={phase} message={message} remainingMs={deadline === null ? null : deadline - now}
    onStart={() => void run()} onInstall={() => void run(true)} onSkipInstall={() => setPhase("idle")} onCancel={cancel} />;
}
