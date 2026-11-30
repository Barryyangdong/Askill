/**
 * 沉浸式顶栏（52px）：品牌 · 交易日步进 · 定稿状态 · 场景导航（每个场景一个关键读数 + 加载状态点）· 快捷键提示 · 巡航 · 全屏 · 退出。
 * 巡航时底边一条细进度条，走完一格切下一个场景。
 */
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minimize, Pause, Play } from "lucide-react";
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

export function ImmersiveTopBar({ td, status, scene, items, cruising, cruiseKey, fullscreen, pages, page, onScene, onCruise, onFullscreen, onExit,
  scenes = SCENES, label = "沉浸式复盘", slot, hints }: {
  td: TradingDay;
  scenes?: SceneTab[];
  label?: string;
  /** 定稿状态后面的附加控件（题材看板的题材切换） */
  slot?: ReactNode;
  /** 替换右侧的快捷键提示 */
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
  onScene: (scene: SceneId) => void;
  onCruise: () => void;
  onFullscreen: () => void;
  onExit: () => void;
}) {
  return (
    <header className="imm-top">
      <span className="imm-brand">{PRODUCT_NAME}</span>
      <span className="imm-top-label">{label}</span>
      <div className="imm-day" role="group" aria-label="交易日">
        <button type="button" aria-label="上一个交易日" title="上一个交易日 [" onClick={() => td.step(-1)} className="imm-icon-btn"><ChevronLeft className="h-4 w-4" strokeWidth={1.75} /></button>
        <span className="num imm-day-label" aria-live="polite">{dayLabel(td.date)}</span>
        <button type="button" aria-label="下一个交易日" title="下一个交易日 ]" onClick={() => td.step(1)} disabled={td.isLatest} className="imm-icon-btn"><ChevronRight className="h-4 w-4" strokeWidth={1.75} /></button>
      </div>
      <span className="imm-status" role="status">
        <span className="status-dot" style={{ background: `hsl(var(${status ? (status.settled ? "--live" : "--delay") : "--offline"}))` }} aria-hidden="true" />
        {status?.text ?? "正在确定复盘日"}
      </span>
      {slot}

      <nav className="imm-nav" aria-label="场景">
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
        {pages > 1 && <span className="num imm-pages" title="这个场景分两屏：↑ / ↓ 翻屏">{page + 1}/{pages}</span>}
      </nav>

      <div className="imm-hints" aria-hidden="true">
        {hints ?? <><span><kbd>[</kbd> <kbd>]</kbd> 换日</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>}
      </div>
      <button type="button" onClick={onCruise} aria-pressed={cruising} title={`自动巡航：每个场景 ${CRUISE_MS / 1000} 秒，任意按键暂停（空格）`} className="imm-top-btn">
        {cruising ? <Pause className="h-3.5 w-3.5" strokeWidth={1.75} /> : <Play className="h-3.5 w-3.5" strokeWidth={1.75} />}{cruising ? "暂停" : "巡航"}
      </button>
      <button type="button" onClick={onFullscreen} aria-label={fullscreen ? "退出浏览器全屏" : "浏览器全屏"} title={fullscreen ? "退出浏览器全屏（F）" : "浏览器全屏（F）"} className="imm-icon-btn">
        {fullscreen ? <Minimize className="h-4 w-4" strokeWidth={1.75} /> : <Maximize className="h-4 w-4" strokeWidth={1.75} />}
      </button>
      <button type="button" onClick={onExit} className="imm-top-btn imm-exit">Esc 退出</button>
      {cruising && <span key={cruiseKey} className="imm-cruise" style={{ animationDuration: `${CRUISE_MS}ms` }} aria-hidden="true" />}
    </header>
  );
}
