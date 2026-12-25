/**
 * 沉浸式顶栏（52px）：品牌 · 交易日步进 · 定稿状态 · 场景导航（每个场景一个关键读数 + 加载状态点）· 一条工具栏（ⓘ 快捷键 · 巡航 · 全屏 · 退出）。
 * 控件和页头是同一套图标按钮（components/ui/IconButton）；快捷键只在悬停提示和 ⓘ 里，不常驻在栏上。
 * 手机（compact）：第一行只留换日、「更多」（巡航、全屏）和退出，附加控件、场景导航各占一行，退出永远在屏幕里。
 * 巡航时底边一条细进度条，走完一格切下一个场景。
 */
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minimize, Pause, Play, X } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { Toolbar } from "@/components/ui/Toolbar";
import { InfoTip } from "../review/blocks/InfoTip";
import { dayLabel } from "@/lib/tradingCalendar";
import type { TradingDay } from "@/lib/tradingDay";
import { PRODUCT_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { formatCombo } from "../../../core/lib/hotkeys";
import { SCENES, type SceneId } from "../review/panelRegistry";
import { CRUISE_MS } from "./sceneState";

export type SceneStatus = "loading" | "ready" | "error";
export interface SceneNavItem { reading: string | null; status: SceneStatus }
/** 顶栏导航上的一个场景（盘面用注册表的 SCENES，题材看板传自己的） */
export interface SceneTab { id: SceneId; title: string; short: string }

const STATUS_LABEL: Record<SceneStatus, string> = { loading: "加载中", ready: "已就绪", error: "有没取到的" };

export function ImmersiveTopBar({ td, status, scene, items, cruising, cruiseKey, fullscreen, pages, page, compact = false, onScene, onPage, onCruise, onFullscreen, onExit,
  scenes = SCENES, label = "沉浸式复盘", slot, hints }: {
  td: TradingDay | null;
  scenes?: SceneTab[];
  label?: string;
  /** 定稿状态后面的附加控件（题材看板的题材切换） */
  slot?: ReactNode;
  /** 替换 ⓘ「快捷键」里的那几条 */
  hints?: ReactNode;
  /** 定稿状态：文字 + 是否已定稿（null = 还在确定复盘日） */
  status: { text: string; settled: boolean } | null;
  scene: SceneId;
  items: SceneNavItem[];
  cruising: boolean;
  /** 进度条的 key：场景 / 分页变了就重新走 */
  cruiseKey: string;
  fullscreen: boolean;
  pages: number;
  page: number;
  /** 手机：次要控件收进「更多」 */
  compact?: boolean;
  onScene: (scene: SceneId) => void;
  /** 小屏翻到场景的另一屏：平板没有方向键，得点得到 */
  onPage?: () => void;
  onCruise: () => void;
  onFullscreen: () => void;
  onExit: () => void;
}) {
  const keys = hints ?? <><span><kbd>[</kbd> <kbd>]</kbd> 换日</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>;
  return (
    <header className="imm-top tools-32">
      <span className="imm-brand">{PRODUCT_NAME}</span>
      <span className="imm-top-label">{label}</span>
      {td && <><div className="imm-day" role="group" aria-label="交易日">
        <IconButton label="上一个交易日" shortcut="[" icon={<ChevronLeft />} onClick={() => td.step(-1)} />
        <span className="num imm-day-label" aria-live="polite">{dayLabel(td.date)}</span>
        <IconButton label="下一个交易日" shortcut="]" icon={<ChevronRight />} onClick={() => td.step(1)} disabled={td.isLatest} />
      </div>
      <span className="imm-status" role="status">
        <span className="status-dot" style={{ background: `hsl(var(${status ? (status.settled ? "--live" : "--delay") : "--offline"}))` }} aria-hidden="true" />
        {status?.text ?? "正在确定复盘日"}
      </span></>}
      <div className="imm-top-extra">{slot}</div>

      {scenes.length > 0 ? <nav className="imm-nav" aria-label="场景">
        {scenes.map((s, i) => {
          const item = items[i];
          const active = s.id === scene;
          return (
            <button key={s.id} type="button" aria-current={active ? "page" : undefined} onClick={() => onScene(s.id)}
              title={`${s.title}（${s.id}）${item ? ` · ${STATUS_LABEL[item.status]}` : ""}`} className={cn("imm-nav-item", active && "is-active")}>
              <span className="imm-nav-name"><span className="num imm-nav-index">{s.id}</span>{s.short}
                {item && item.status !== "ready" && <span className={cn("status-dot imm-nav-dot", item.status === "loading" && "is-loading")}
                  style={{ background: `hsl(var(${item.status === "error" ? "--error" : "--delay"}))` }} role="img" aria-label={STATUS_LABEL[item.status]} />}
              </span>
              <span className="num imm-nav-reading">{item?.reading ?? (item?.status === "loading" ? "…" : "—")}</span>
            </button>
          );
        })}
        {pages > 1 && <button type="button" className="num imm-pages" onClick={onPage} title="这个场景分两屏：点一下或按 ↑ / ↓ 翻屏"
          aria-label={`第 ${page + 1} 屏，共 ${pages} 屏，点一下翻屏`}>{page + 1}/{pages}</button>}
      </nav> : <span className="am-spacer" aria-hidden="true" />}

      {/* 右侧一条工具栏，和页头同一套图标按钮；快捷键不常驻：各按钮的在悬停提示里，其余的收在 ⓘ「快捷键」里 */}
      <Toolbar label="看板工具" className="imm-tools">
        {!compact && <InfoTip label="快捷键" align="end"><span className="imm-keys">{!scenes.length && <span>点标题聚焦，点题材或股票联动</span>}{keys}</span></InfoTip>}
        {/* imm-top-btn：巡航时点它不算「任意点击暂停」（shell.tsx） */}
        {compact && scenes.length > 0 && <OverflowMenu label="更多" className="imm-top-btn" dot={cruising ? "accent" : undefined} items={[
          { key: "cruise", label: cruising ? "暂停巡航" : "自动巡航", hint: `每个场景 ${CRUISE_MS / 1000} 秒`, icon: cruising ? <Pause /> : <Play />, onSelect: onCruise },
          { key: "fullscreen", label: fullscreen ? "退出浏览器全屏" : "浏览器全屏", icon: fullscreen ? <Minimize /> : <Maximize />, onSelect: onFullscreen },
        ]} />}
        {!compact && scenes.length > 0 && <IconButton label={cruising ? "暂停巡航" : "自动巡航"} shortcut="空格" hint={`每个场景 ${CRUISE_MS / 1000} 秒，任意按键暂停`} tooltipAlign="end"
          icon={cruising ? <Pause /> : <Play />} pressed={cruising} onClick={onCruise} className="imm-top-btn">{cruising ? "暂停" : "巡航"}</IconButton>}
        {(!compact || !scenes.length) && <IconButton label={fullscreen ? "退出浏览器全屏" : "浏览器全屏"} shortcut="F" tooltipAlign="end" icon={fullscreen ? <Minimize /> : <Maximize />} pressed={fullscreen} onClick={onFullscreen} />}
        <IconButton label="退出看板" shortcut="Esc" tooltipAlign="end" icon={<X />} onClick={onExit} className="imm-exit">退出</IconButton>
      </Toolbar>
      {cruising && <span key={cruiseKey} className="imm-cruise" style={{ animationDuration: `${CRUISE_MS}ms` }} aria-hidden="true" />}
    </header>
  );
}
