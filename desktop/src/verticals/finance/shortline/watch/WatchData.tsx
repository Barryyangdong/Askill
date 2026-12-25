/**
 * 盯盘的统一数据源层：看板、全屏看板两种看法的面板都从这里取数。
 *
 *   const d = useWatchData("themes");   // 面板里
 *   d.poll / d.r / d.board              // 三路数据：盯盘轮询、时点快照、盘中面板轮询
 *   d.mode === "replay"                 // 回放时这三路来自回放帧，不是实时轮询
 *   d.supported / d.reason              // 回放时这个面板能不能画（按注册表的 needs 和回放源带的数据算）
 *
 * - 实时：useWatchPoll（3 秒一轮）+ useIntraday（当天时点快照）+ useWatchBoard（盘中面板那一条）。
 * - 回放：页头「回放」打开，或交易日条选了以前的日子（原来的「盯盘回看」并到这里）。各路数据换成回放源在当前时刻的那一帧；
 *   回放源见 replaySource.ts（现在是时点快照；后端分钟帧就绪后只换那里）。
 * 面板联动也在这里给面板用：useWatchLink() 读写所在面板那个联动编号下的选中；<ThemeTag> 是可点的题材名。
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Panel } from "@/components/ui/Panel";
import { usePanelVariant } from "../../review/panelVariant";
import { useIntraday, type IntradayState } from "../IntradayTab";
import { marketShut, stageOf } from "../todayReadings";
import { todayPanelMeta, type TodayStage, type WatchChannel } from "../todayBoard";
import { useWatchBoard, type WatchBoard } from "../useWatchBoard";
import { useWatchPoll, type WatchPoll } from "../useWatchPoll";
import type { IntradayResult, ThemesPart } from "../watchTypes";
import { EMPTY_SELECTION, LINK_NONE, selectStock, selectTheme, type LinkedStock, type LinkSelection } from "./link";
import { clockOf, panelReplay, posToMinute, replayStage, type MinuteFrame, type ReplaySource } from "./replay";
import { useReplaySource } from "./replaySource";
import { useBoardStore, useReplayStore } from "./stores";
import { NO_POSITIONS, NO_THEMES, useWatchPositions, useWatchThemes, type WatchPositions, type WatchThemes } from "./themesData";

export interface WatchReplayInfo {
  /** 回放的是哪天 */
  date: string | null;
  minute: number;
  clock: string;
  /** 回放源；还在取 → null */
  source: ReplaySource | null;
  channels: WatchChannel[];
  /** 交易日条选了以前的日子（不是页头「回放」打开的）：退出 = 回到今天 */
  pinned: boolean;
}
export interface WatchData {
  mode: "live" | "replay";
  poll: WatchPoll;
  /** 时点快照；null = 还在取或没取到（看 intraday） */
  r: IntradayResult | null;
  /** 只在休市日有：上一个交易日的时点快照（整页停在那天收盘），null = 还在取。面板经 sessionSlots 读 */
  session?: IntradayResult | null;
  intraday: IntradayState;
  board: WatchBoard;
  /** 题材那一组读数（题材榜、资金流、题材天梯、龙头、风向标、开仓读数、竞价榜）；回放时由分钟帧拼出来 */
  themes: WatchThemes;
  /** 持仓管理读数：只在本机，不进 AI 上下文；回放时没有（持仓不落帧） */
  positions: WatchPositions;
  /** 回放时后端分钟帧里这一分钟的面板读数；实时、或回放源不是分钟帧时是 null */
  frame: MinuteFrame | null;
  /** 信息流按它排章；null = 还不知道（实时轮询第一拍没回来） */
  stage: TodayStage | null;
  replay: WatchReplayInfo | null;
  /** 打开「数据与口径」抽屉（没有就不画入口） */
  onOpenData?: () => void;
}

const noop = () => {};
const IDLE_POLL: WatchPoll = { data: null, error: null, live: true, receivedAt: null, refresh: noop };
const IDLE_BOARD: WatchBoard = { view: null, error: null };
export const EMPTY_WATCH: WatchData = { mode: "live", poll: IDLE_POLL, r: null, intraday: { state: "loading" }, board: IDLE_BOARD, themes: NO_THEMES, positions: NO_POSITIONS, frame: null, stage: null, replay: null };

/** 测试、嵌入用：由现成的几路数据拼一份实时的 WatchData */
export function liveWatchData(poll: WatchPoll, intraday: IntradayState, board: WatchBoard, stage: TodayStage | null, onOpenData?: () => void,
  themes: WatchThemes = NO_THEMES, positions: WatchPositions = NO_POSITIONS): WatchData {
  return { mode: "live", poll, r: intraday.state === "done" ? intraday.r : null, intraday, board, themes, positions, frame: null, stage, replay: null, onOpenData };
}

export interface WatchSource {
  data: WatchData;
  /** 实时的那几路（回放时也在：语音播报、封盘判定、退出回放后立刻有数） */
  livePoll: WatchPoll;
  liveIntraday: ReturnType<typeof useIntraday>;
}

/** 屏上这些面板要题材读数的哪几块、要不要全部二级题材、要不要持仓读数（按注册表的 parts / allThemes / positions 合起来） */
export function panelWants(panels: readonly string[]): { parts: ThemesPart[]; allThemes: boolean; positions: boolean } {
  const parts = new Set<ThemesPart>();
  let allThemes = false, positions = false;
  for (const id of panels) {
    const meta = todayPanelMeta(id);
    if (!meta) continue;
    for (const p of meta.parts ?? []) parts.add(p);
    allThemes ||= Boolean(meta.allThemes);
    positions ||= Boolean(meta.positions);
  }
  return { parts: [...parts], allThemes, positions };
}

/**
 * 页面级：取数并拼出 WatchData。panels = 屏上（或这一形态里）有哪些面板，决定问题材读数的哪几块、问不问持仓读数。date = 交易日条选的历史日（null = 今天）；forcedStage = 外部指定的阶段；
 * boardPoll = 盘中面板那条轮询什么时候开："always"（看板、全屏看板）或 "session"（信息流：盘中、收盘后两个阶段才有这些面板）。
 */
export function useWatchSource({ date, forcedStage, boardPoll = "always", onOpenData, panels = [] }: {
  date: string | null; forcedStage?: TodayStage; boardPoll?: "always" | "session"; onOpenData?: () => void; panels?: readonly string[];
}): WatchSource {
  const replayOn = useReplayStore(s => s.on) || Boolean(date);
  // 看以前的日子就是回放那一天：换到一个日子时回放从 09:25 开始（拖时间轴、播放才有效）；回到今天时退出回放
  const replayDispatch = useReplayStore(s => s.dispatch);
  const prevDate = useRef<string | null>(date);
  useEffect(() => {
    if (date && (date !== prevDate.current || !useReplayStore.getState().on)) replayDispatch({ type: "enter" });
    else if (!date && prevDate.current) replayDispatch({ type: "exit" });
    prevDate.current = date;
  }, [date, replayDispatch]);
  const minute = useReplayStore(s => posToMinute(s.pos));
  const livePoll = useWatchPoll(!date);
  const liveIntraday = useIntraday(date);
  const full = liveIntraday.st.state === "done" ? liveIntraday.st.r : null;
  const v = livePoll.data;
  // 休市日整页停在上一个交易日收盘：各时点快照看那一天的，点「回放」也放那一天；平时和上面是同一个查询，不多发请求
  const lastDay = !date && marketShut(v) ? v?.quote_day ?? null : null;
  const shown = useIntraday(lastDay ?? date).st;
  const shownFull = shown.state === "done" ? shown.r : null;
  const session = lastDay && shown.state !== "failed" ? shownFull : undefined;
  const liveStage = forcedStage ?? (v ? stageOf(v.phase, v.trading_day) : null);
  const liveBoard = useWatchBoard(!date && (boardPoll === "always" || liveStage === "live" || liveStage === "closed"));
  const want = useMemo(() => panelWants(panels), [panels]);
  // 题材读数：回放、看以前的日子时也接着问（题材天梯的逐日历史、资金流的口径说明从实时那份拿；面板读的是回放帧拼出来的那份）
  const liveThemes = useWatchThemes(true, want.parts, want.allThemes);
  // 持仓读数只在本机：只在看今天、屏上有持仓面板时问
  const livePositions = useWatchPositions(!date && !replayOn && want.positions);
  const { source } = useReplaySource(lastDay ?? date, shownFull, replayOn, minute, liveThemes.view);

  const data = useMemo<WatchData>(() => {
    if (!replayOn) return { mode: "live", poll: livePoll, r: full, ...(session === undefined ? {} : { session }), intraday: liveIntraday.st, board: liveBoard, themes: liveThemes, positions: livePositions, frame: null, stage: liveStage, replay: null, onOpenData };
    const frame = source?.frameAt(minute) ?? null;
    const r = frame?.intraday ?? null;
    return {
      mode: "replay",
      poll: { ...IDLE_POLL, data: frame?.poll ?? null },
      r, intraday: r ? { state: "done", r } : shown.state === "done" ? { state: "loading" } : shown,
      board: { view: frame?.board ?? null, error: null },
      themes: { view: frame?.themes ?? null, error: null },
      positions: NO_POSITIONS,
      frame: frame?.digest ?? null,
      stage: replayStage(minute),
      replay: { date: date ?? lastDay ?? source?.date ?? full?.date ?? null, minute, clock: clockOf(minute), source, channels: source?.channels ?? [], pinned: Boolean(date) },
      onOpenData,
    };
  }, [replayOn, livePoll, full, session, lastDay, shown, liveIntraday.st, liveBoard, liveThemes, livePositions, liveStage, source, minute, date, onOpenData]);
  return { data, livePoll, liveIntraday };
}

export const WatchDataContext = createContext<WatchData>(EMPTY_WATCH);
export function WatchDataProvider({ value, children }: { value: WatchData; children: ReactNode }) {
  const active = useBoardStore(s => s.activeId);
  const day = value.replay?.date ?? value.board.view?.quote_day ?? value.poll.data?.quote_day ?? "";
  const scope = [active, day].join("/");
  // 临时选中只存在本次页面，不写入用户的模版编号、台账或 AI 上下文。
  const [local, set] = useState({ scope, selection: EMPTY_SELECTION });
  const selection = local.scope === scope ? local.selection : EMPTY_SELECTION;
  const deck = useMemo(() => {
    const update = (fn: (current: LinkSelection) => LinkSelection) =>
      set(previous => ({ scope, selection: fn(previous.scope === scope ? previous.selection : EMPTY_SELECTION) }));
    return {
      selection,
      pickTheme: (theme: string | null) => update(s => selectTheme({ 1: s }, 1, theme)[1]!),
      pickStock: (stock: LinkedStock | null) => update(s => selectStock({ 1: s }, 1, stock)[1]!),
      clear: () => update(() => EMPTY_SELECTION),
    };
  }, [scope, selection]);
  useEffect(() => { set(old => old.scope === scope ? old : { scope, selection: EMPTY_SELECTION }); }, [scope]);
  return <WatchDataContext.Provider value={value}><DeckContext.Provider value={deck}>{children}</DeckContext.Provider></WatchDataContext.Provider>;
}

/** 这个面板在回放里能不能画（实时一律能） */
export function replaySupport(panelId: string | undefined, d: WatchData): { supported: boolean; reason: string } {
  if (d.mode !== "replay" || !d.replay) return { supported: true, reason: "" };
  const meta = panelId ? todayPanelMeta(panelId) : undefined;
  if (!meta) return { supported: true, reason: "" };
  const { ok, reason } = panelReplay(meta, d.replay.channels);
  return { supported: ok, reason };
}

/** 面板取数的唯一入口。panelId 给了才会判断「回放支不支持」 */
export function useWatchData(panelId?: string): WatchData & { supported: boolean; reason: string } {
  const d = useContext(WatchDataContext);
  return useMemo(() => ({ ...d, ...replaySupport(panelId, d) }), [d, panelId]);
}

/** 回放不支持的面板：原地写明，不拿实时数据冒充。信息流里自己带标题，看板格里标题由格子画 */
export function ReplayUnsupported({ title, reason }: { title: string; reason: string }) {
  const board = usePanelVariant() === "board";
  const body = (
    <div className="watch-replay-off" role="status">
      <p className="watch-replay-off-title">这块不支持回放</p>
      <p className="watch-replay-off-why">{reason}。</p>
    </div>
  );
  return board ? body : <Panel title={title} dense>{body}</Panel>;
}

// ---------------------------------------------------------------- 面板联动

export interface WatchPanelLink {
  /** 这一格的联动编号；0 = 不联动（信息流、全屏看板里的面板都是 0） */
  group: number;
  deck?: boolean;
  selection: LinkSelection;
  pickStock: (stock: LinkedStock | null) => void;
  pickTheme: (theme: string | null) => void;
}
const NO_LINK: WatchPanelLink = { group: LINK_NONE, selection: EMPTY_SELECTION, pickStock: noop, pickTheme: noop };
type DeckSelection = Omit<WatchPanelLink, "group" | "deck"> & { clear: () => void };
const DeckContext = createContext<DeckSelection>({ ...NO_LINK, clear: noop });
export const useDeckSelection = () => useContext(DeckContext);
export const WatchPanelLinkContext = createContext<WatchPanelLink>(NO_LINK);

/**
 * 面板里读写联动：
 *   const link = useWatchLink();
 *   link.selection.stock / link.selection.theme / link.selection.last   // 同编号面板当前选中的
 *   link.pickStock({ code, name }) / link.pickTheme(tag)                 // 自己画的元素被点时调（StockLink、ThemeTag 不用调，外框代劳）
 */
export const useWatchLink = (): WatchPanelLink => useContext(WatchPanelLinkContext);

/**
 * 可点的题材名：所在面板有联动编号时是按钮（点一下，同编号的面板跟着换题材）；没有联动时就是普通文字。
 * 选中态由看板外框统一画（按 data-theme-link），面板不用管。
 */
export function ThemeTag({ tag, className, children }: { tag: string; className?: string; children?: ReactNode }) {
  const link = useWatchLink();
  if (!link.group && !link.deck) return <span className={className}>{children ?? tag}</span>;
  return (
    <button type="button" data-theme-link={tag} aria-pressed={link.selection.theme === tag} title={link.deck ? tag + " · 联动本页题材" : `${tag} · 点一下，联动 ${link.group} 的面板跟着换`}
      className={className} onClick={() => link.pickTheme(tag)}>{children ?? tag}</button>
  );
}
