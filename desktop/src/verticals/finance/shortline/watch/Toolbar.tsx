/**
 * 盯盘页头的工具：回放、状态芯片、「数据与口径」入口、「更多」菜单（折叠导航、全屏、分享截图）。全部用 components/ui 的 IconButton 一套样式。
 * 封盘按钮在 Lockdown.tsx，语音开关在 VoiceSettings.tsx；页面（pages/Watch.tsx）把它们排在一起。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Anchored } from "./Anchored";
import { Camera, History, Info, Maximize, Minimize, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { OverflowMenu, type MenuEntry } from "@/components/ui/OverflowMenu";
import { StatusChip } from "@/components/ui/StatusChip";
import { Tooltip } from "@/components/ui/Tooltip";
import { enterFullscreen, leaveFullscreen } from "../../immersive/entry";
import { useFullscreenFlag } from "../../immersive/shell";
import { captureElement, saveBlob } from "./capture";
import type { WatchChip } from "./status";

export function ReplayButton({ on, disabled, onClick }: { on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <IconButton label={on ? "退出回放" : "回放"} icon={<History />} pressed={on} dot={on ? "accent" : undefined} disabled={disabled} onClick={onClick}
      hint={on ? "回到实时" : "回放今天的盘面：从 09:25 起，可暂停、调速、拖时间轴"}>回放</IconButton>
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
  return (
    <IconButton label={on ? "展开导航" : "折叠导航"} icon={on ? <PanelLeftOpen /> : <PanelLeftClose />} pressed={on} onClick={() => onChange(!on)}
      shortcut={on ? "Esc" : undefined} hint={on ? undefined : "藏起侧栏和页头，只留内容"}>{on ? "展开导航" : null}</IconButton>
  );
}

export function FullscreenButton() {
  const on = useFullscreenFlag();
  return <IconButton label={on ? "退出全屏" : "浏览器全屏"} icon={on ? <Minimize /> : <Maximize />} pressed={on}
    onClick={() => { if (on) void leaveFullscreen(); else void enterFullscreen(); }} />;
}

/** 分享截图：把 target 那一块渲染成 PNG 下载；截图里自动遮掉持仓金额、股数和盈亏。run 给按钮和「更多」菜单共用 */
export function useCapture(target: RefObject<HTMLElement | null>, parts: (string | null | undefined)[]) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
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
  return { run, busy, note };
}

export const CAPTURE_HINT = "把当前内容存成一张 PNG：自动遮掉持仓金额、股数和盈亏，打上日期时间";

export function CaptureButton({ target, parts }: { target: RefObject<HTMLElement | null>; parts: (string | null | undefined)[] }) {
  const { run, busy, note } = useCapture(target, parts);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span className="relative inline-flex" data-capture-skip ref={anchor}>
      <IconButton label="分享截图" icon={<Camera />} hint={CAPTURE_HINT} onClick={() => void run()} disabled={busy} busy={busy} />
      {note && <Anchored anchor={anchor}><span role="status" className="watch-tool-note floating">{note}</span></Anchored>}
    </span>
  );
}

/**
 * 页头的「更多」：编辑 / 新建模版（extra）、折叠导航、浏览器全屏、分享截图（低频操作，不各占一个按钮）。
 * 截图的结果（存成了哪个文件、遮了几处）贴着这个按钮提示几秒。
 */
export function WatchMoreMenu({ onCollapse, capture, extra = [], defaultOpen }: {
  onCollapse: () => void; capture: { target: RefObject<HTMLElement | null>; parts: (string | null | undefined)[] }; defaultOpen?: boolean;
  /** 排在最前面的一组（编辑模版、新建模版） */
  extra?: MenuEntry[];
}) {
  const full = useFullscreenFlag();
  const shot = useCapture(capture.target, capture.parts);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span className="relative inline-flex" data-capture-skip ref={anchor}>
      <OverflowMenu label="更多" defaultOpen={defaultOpen} dot={shot.busy ? "accent" : undefined} items={[
        ...extra, ...(extra.length ? [{ type: "separator", key: "s0" } as MenuEntry] : []),
        { key: "collapse", label: "折叠导航", icon: <PanelLeftClose />, hint: "藏起侧栏和页头，只留内容", shortcut: "Esc 展开", onSelect: onCollapse },
        { key: "fullscreen", label: full ? "退出浏览器全屏" : "浏览器全屏", icon: full ? <Minimize /> : <Maximize />, onSelect: () => { if (full) void leaveFullscreen(); else void enterFullscreen(); } },
        { type: "separator", key: "s1" },
        { key: "capture", label: "分享截图", icon: <Camera />, hint: "存成 PNG，自动遮掉持仓金额、股数和盈亏", disabled: shot.busy, onSelect: () => void shot.run() },
      ]} />
      {shot.note && <Anchored anchor={anchor}><span role="status" className="watch-tool-note floating">{shot.note}</span></Anchored>}
    </span>
  );
}

/** 页头的状态芯片：一句短状态；点开 / 悬停是完整说明（detail）。旁边的 ⓘ 打开「数据与口径」抽屉 */
export function WatchStatusChip({ chip, detail, defaultOpen }: { chip: WatchChip; detail?: ReactNode; defaultOpen?: boolean }) {
  return <StatusChip tone={chip.tone} text={chip.text} detailLabel="盯盘状态" defaultOpen={defaultOpen} className="watch-status-chip">{detail}</StatusChip>;
}

export function DataInfoButton({ notes = 0, stale, onClick }: { notes?: number; stale?: number; onClick: () => void }) {
  return (
    <Tooltip label="数据与口径" hint={stale == null ? `提示 ${notes} 条 · 查看报价日期与覆盖范围` : `提示 ${notes} 条 · 报价超过一分钟或缺价 ${stale} 只`}>
      <button type="button" className="info-btn" aria-label={notes ? `数据与口径，${notes} 条提示` : "数据与口径"} aria-haspopup="dialog" onClick={onClick}>
        <Info aria-hidden="true" />
        {notes > 0 && <span className="icon-btn-dot" data-tone="warn" aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}
