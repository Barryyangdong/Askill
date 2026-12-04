/**
 * 盯盘页头的工具：形态切换（信息流 / 看板）、回放、数据状态条、折叠导航、全屏、分享截图。
 * 封盘按钮在 Lockdown.tsx，语音开关在 VoiceSettings.tsx；页面（pages/Watch.tsx）把它们排在一起。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Anchored } from "./Anchored";
import { Camera, History, Maximize, Minimize, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { cn } from "@/lib/utils";
import { enterFullscreen, leaveFullscreen } from "../../immersive/entry";
import { useFullscreenFlag } from "../../immersive/shell";
import { captureElement, saveBlob } from "./capture";
import { WATCH_FORMS, type WatchForm, type WatchStatus } from "./status";

export function FormSwitch({ value, onChange }: { value: WatchForm; onChange: (form: WatchForm) => void }) {
  return <SegmentedToggle value={value} options={WATCH_FORMS} onChange={onChange} label="盯盘形态" />;
}

const DOT: Record<WatchStatus["kind"], string> = { live: "bg-live", settled: "bg-flat", idle: "bg-flat", replay: "bg-accent", loading: "bg-flat", error: "bg-warn" };
/** 数据状态条：一个状态点 + 一句话 */
export function DataStatus({ status, className }: { status: WatchStatus; className?: string }) {
  return (
    <span className={cn("watch-status num", className)} role="status" data-kind={status.kind}>
      <span className={cn("status-dot", DOT[status.kind])} aria-hidden="true" />{status.text}
    </span>
  );
}

export function ReplayButton({ on, disabled, onClick }: { on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="watch-tool" aria-pressed={on} data-on={on ? "true" : undefined} disabled={disabled} onClick={onClick}
      title={on ? "退出回放，回到实时" : "回放今天的盘面：从 09:25 起，可暂停、调速、拖时间轴"}>
      <History className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />回放
    </button>
  );
}

/** 折叠导航：藏起侧栏、顶栏和页头，只留看板；Esc 或条上的按钮展开 */
export function useCollapsedNav(): [boolean, (next: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    document.documentElement.dataset.watchCollapsed = "1";
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Escape" || e.defaultPrevented || document.querySelector("[data-overlay-open]")) return;
      setOn(false);
    };
    window.addEventListener("keydown", onKey);
    return () => { delete document.documentElement.dataset.watchCollapsed; window.removeEventListener("keydown", onKey); };
  }, [on]);
  return [on, setOn];
}

export function CollapseButton({ on, onChange }: { on: boolean; onChange: (next: boolean) => void }) {
  const Icon = on ? PanelLeftOpen : PanelLeftClose;
  return (
    <button type="button" className="watch-tool watch-tool-icon" aria-pressed={on} onClick={() => onChange(!on)} aria-label={on ? "展开导航" : "折叠导航"}
      title={on ? "展开导航（Esc）" : "折叠导航：藏起侧栏和页头，只留内容"}>
      <Icon className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />{on && "展开导航"}
    </button>
  );
}

export function FullscreenButton() {
  const on = useFullscreenFlag();
  const Icon = on ? Minimize : Maximize;
  return (
    <button type="button" className="watch-tool watch-tool-icon" aria-pressed={on} aria-label={on ? "退出全屏" : "全屏"} title={on ? "退出浏览器全屏" : "浏览器全屏"}
      onClick={() => { if (on) void leaveFullscreen(); else void enterFullscreen(); }}>
      <Icon className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** 分享截图：把 target 那一块渲染成 PNG 下载；截图里自动遮掉持仓金额、股数和盈亏 */
export function CaptureButton({ target, parts }: { target: RefObject<HTMLElement | null>; parts: (string | null | undefined)[] }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const run = useCallback(async () => {
    const el = target.current;
    if (!el || busy) return;
    setBusy(true); setNote(null);
    try {
      const shot = await captureElement(el, { parts });
      saveBlob(shot.blob, shot.fileName);
      setNote(`已存成 ${shot.fileName}${shot.masked ? `，遮了 ${shot.masked} 处持仓读数` : ""}`);
    } catch (e) {
      setNote(`截图没成：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  }, [target, parts, busy]);
  useEffect(() => { if (!note) return; const t = window.setTimeout(() => setNote(null), 6000); return () => window.clearTimeout(t); }, [note]);
  return (
    <span className="relative inline-flex" data-capture-skip ref={anchor}>
      <button type="button" className="watch-tool watch-tool-icon" onClick={() => void run()} disabled={busy} aria-busy={busy || undefined} aria-label="分享截图"
        title="把当前内容存成一张 PNG：自动遮掉持仓金额、股数和盈亏，打上日期时间">
        <Camera className={cn("h-3.5 w-3.5", busy && "animate-pulse")} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {note && <Anchored anchor={anchor}><span role="status" className="watch-tool-note floating">{note}</span></Anchored>}
    </span>
  );
}
