/**
 * 盯盘回放（纯函数）：回放时钟、时间轴、帧的选取，以及「回放帧数据源」的接口。
 *
 * 时间轴：09:25 到 15:00，午休（11:30–13:00）跳过，一共 245 个交易分钟；位置 pos 是 0–245 的数（可以带小数，播放时连续走）。
 * 速度：1× = 每秒走 1 个交易分钟（全天约 4 分钟播完），2×、4× 类推。
 *
 * 数据源（ReplaySource）：按日期给出一串帧，每帧带时刻和它有的那几路数据（poll / intraday / board）。
 * 面板在注册表里写了回放要哪几路（todayBoard.ts 的 needs）；回放源没带的那一路，面板原地写「这块不支持回放」。
 * 现在的回放源是当天存下的 6 张时点快照（snapshotSource：只有 intraday 一路）。
 * 后端的分钟帧就绪后只换数据源：见 replaySource.ts 的 REPLAY_SOURCE_KIND 和 parseServerFrames。
 */
import type { TodayPanelMeta, TodayStage, WatchChannel } from "../todayBoard.ts";
import type { IntradayResult, ReplayFrame as ServerFrame, ReplayFrameView, WatchBoardView, WatchThemesView, WatchView } from "../watchTypes.ts";
import { REBUILT_TAG, frameViews } from "./frameViews.ts";

export const REPLAY_OPEN = 9 * 60 + 25;
export const REPLAY_LUNCH_START = 11 * 60 + 30;
export const REPLAY_LUNCH_END = 13 * 60;
export const REPLAY_CLOSE = 15 * 60;
const MORNING = REPLAY_LUNCH_START - REPLAY_OPEN;
export const REPLAY_LENGTH = MORNING + (REPLAY_CLOSE - REPLAY_LUNCH_END);
export const REPLAY_SPEEDS = [1, 2, 4] as const;
export type ReplaySpeed = typeof REPLAY_SPEEDS[number];
/** 1× 时每秒走几个交易分钟 */
export const MINUTES_PER_SECOND = 1;

/** "09:35" / "09:35:10" → 当天第几分钟；认不出 → null */
export function minuteOf(clock: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(clock ?? "");
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v < 24 * 60 ? v : null;
}
export const clockOf = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export const clampPos = (pos: number): number => (Number.isFinite(pos) ? Math.min(REPLAY_LENGTH, Math.max(0, pos)) : 0);

/** 时间轴位置 → 当天第几分钟（午休跳过：位置 125 是 11:30，再往后一格是 13:01） */
export function posToMinute(pos: number): number {
  const p = Math.floor(clampPos(pos));
  return p <= MORNING ? REPLAY_OPEN + p : REPLAY_LUNCH_END + (p - MORNING);
}

/** 当天第几分钟 → 时间轴位置（开盘前算 0，午休里算 11:30，收盘后算末尾） */
export function minuteToPos(minute: number): number {
  if (minute <= REPLAY_OPEN) return 0;
  if (minute <= REPLAY_LUNCH_START) return minute - REPLAY_OPEN;
  if (minute < REPLAY_LUNCH_END) return MORNING;
  return Math.min(REPLAY_LENGTH, MORNING + (minute - REPLAY_LUNCH_END));
}

export interface ReplayState {
  /** 在不在回放 */
  on: boolean;
  playing: boolean;
  speed: ReplaySpeed;
  pos: number;
}
export const initialReplay = (): ReplayState => ({ on: false, playing: false, speed: 1, pos: 0 });

export type ReplayAction =
  | { type: "enter"; pos?: number } | { type: "exit" } | { type: "play" } | { type: "pause" } | { type: "toggle" }
  | { type: "restart" } | { type: "speed"; speed: number } | { type: "seek"; pos: number } | { type: "tick"; ms: number };

export function replayReducer(s: ReplayState, a: ReplayAction): ReplayState {
  switch (a.type) {
    case "enter": return { ...s, on: true, playing: false, pos: clampPos(a.pos ?? 0) };
    case "exit": return { ...initialReplay(), speed: s.speed };
    case "pause": return s.playing ? { ...s, playing: false } : s;
    // 播到头了再按播放：从头来
    case "play": return !s.on || s.playing ? s : { ...s, playing: true, pos: s.pos >= REPLAY_LENGTH ? 0 : s.pos };
    case "toggle": return replayReducer(s, { type: s.playing ? "pause" : "play" });
    case "restart": return s.on ? { ...s, pos: 0 } : s;
    case "speed": return (REPLAY_SPEEDS as readonly number[]).includes(a.speed) ? { ...s, speed: a.speed as ReplaySpeed } : s;
    case "seek": return s.on ? { ...s, pos: clampPos(a.pos) } : s;
    case "tick": {
      if (!s.on || !s.playing || !(a.ms > 0)) return s;
      const pos = clampPos(s.pos + (a.ms / 1000) * MINUTES_PER_SECOND * s.speed);
      // 走到 15:00 自动停
      return pos >= REPLAY_LENGTH ? { ...s, pos: REPLAY_LENGTH, playing: false } : { ...s, pos };
    }
  }
}

/** 回放时刻对应信息流的哪个阶段：09:30 前是竞价，15:00 是收盘后，其余盘中 */
export function replayStage(minute: number): TodayStage {
  return minute < 9 * 60 + 30 ? "auction" : minute >= REPLAY_CLOSE ? "closed" : "live";
}

// ---------------------------------------------------------------- 帧

export interface ReplayFrame {
  /** 这一帧是当天第几分钟的 */
  minute: number;
  poll?: WatchView | null;
  intraday?: IntradayResult | null;
  board?: WatchBoardView | null;
  /** 题材那一组读数（题材榜、资金流、天梯、龙头、风向标、开仓读数、竞价榜），由分钟帧拼出来 */
  themes?: WatchThemesView | null;
  /** 后端分钟帧的原样内容 */
  digest?: MinuteFrame | null;
  /** 这一分钟的视图原样（帧 + 那一刻之前的异动、事件 + 当天定格的竞价榜） */
  view?: ReplayFrameView | null;
}
/** 后端分钟帧（形状照后端 watch_replay.ts 的 ReplayFrame） */
export type MinuteFrame = ServerFrame;
export interface ReplaySource {
  visibleUntil?: number;
  /** snapshots = 时点快照；minutes = 后端的分钟帧 */
  kind: "snapshots" | "minutes";
  date: string;
  /** 界面上写的来源，如「6 个时点快照」 */
  label: string;
  /** 这一天的帧是收盘后回填的精简帧（回放条和面板头上标「回填，精简」） */
  rebuilt?: boolean;
  /** 这个回放源带了哪几路数据 */
  channels: WatchChannel[];
  /** 有数据的时刻（升序，当天第几分钟），时间轴上画刻度 */
  marks: number[];
  /** 截至这一分钟的画面；这一分钟之前还没有任何帧 → null */
  frameAt(minute: number): ReplayFrame | null;
}

/** 升序的帧时刻里，不晚于 minute 的最后一个的下标；都晚于它 → -1 */
export function frameIndexAt(marks: readonly number[], minute: number): number {
  let lo = 0, hi = marks.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid]! <= minute) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

/** 以实际采集时刻为准。人工验证缺少历史版本，回看不显示现在的记录。 */
function capturedMinute(r: IntradayResult, s: IntradayResult["auction"]) {
  if (!s || s.date !== r.date) return null;
  const captured = Date.parse(s.captured_at);
  const minutes = Math.floor((captured - Date.parse(`${r.date}T00:00:00+08:00`)) / 60000);
  return minutes >= 0 && minutes < 1440 ? Math.max(minutes, minuteOf(s.slot) ?? 0) : null;
}
export function cutIntraday(r: IntradayResult, minute: number, asOf = Infinity): IntradayResult {
  const eligible = (s: IntradayResult["auction"]) => s != null && (capturedMinute(r, s) ?? Infinity) <= minute && Date.parse(s.captured_at) <= asOf;
  const slots = r.slots.map(s => s.state === "saved" && eligible(s.snapshot) ? s
    : { ...s, state: "upcoming" as const, reason: null, snapshot: null });
  const auction = eligible(r.auction) ? r.auction : null;
  return {
    ...r, today: false, slots, auction,
    auction_reason: auction ? null : "所选时刻之前没有可用竞价快照",
    checks: { set_date: null, items: [] },
    gaps: slots.flatMap(s => s.snapshot?.gaps ?? []),
    warnings: ["回放只展示当时已采集的快照，人工验证没有历史版本。"],
  };
}

/** 现在的回放源：当天存下的时点快照（只有 intraday 一路） */
export function snapshotSource(r: IntradayResult): ReplaySource {
  const marks = r.slots.filter(s => s.state === "saved").map(s => capturedMinute(r, s.snapshot)).filter((m): m is number => m != null).sort((a, b) => a - b);
  return {
    kind: "snapshots", date: r.date, channels: ["intraday"], marks,
    label: marks.length ? `${marks.length} 个时点快照` : "这一天没存到时点快照",
    frameAt: minute => ({ minute, intraday: cutIntraday(r, minute) }),
  };
}

/** 后端分钟帧拼成的回放源：帧里有哪一路就算带了哪一路；时点快照那一路仍然由 intraday 裁出来 */
export function frameSource(date: string, frames: readonly ReplayFrame[], intraday: IntradayResult | null): ReplaySource {
  const sorted = [...frames].sort((a, b) => a.minute - b.minute);
  const marks = sorted.map(f => f.minute);
  const channels: WatchChannel[] = [];
  if (intraday) channels.push("intraday");
  if (sorted.some(f => f.poll)) channels.push("poll");
  if (sorted.some(f => f.board)) channels.push("board");
  if (sorted.some(f => f.digest)) channels.push("frame");
  return {
    kind: "minutes", date, channels, marks, label: `${sorted.length} 帧`,
    frameAt: minute => {
      const at = frameIndexAt(marks, minute);
      const f = at < 0 ? null : sorted[at]!;
      if (!f && !intraday) return null;
      return { minute, poll: f?.poll ?? null, board: f?.board ?? null, digest: f?.digest ?? null, intraday: intraday ? cutIntraday(intraday, minute) : null };
    },
  };
}

/** 面板在这个回放源下能不能画；不能时给原因（原地写出来，不拿实时数据冒充） */
export function panelReplay(meta: Pick<TodayPanelMeta, "needs" | "noReplay">, channels: readonly WatchChannel[]): { ok: boolean; reason: string } {
  if (meta.noReplay) return { ok: false, reason: meta.noReplay };
  const missing = meta.needs.filter(c => !channels.includes(c));
  if (!missing.length) return { ok: true, reason: "" };
  return { ok: false, reason: `回放的记录里没有${missing.map(c => CHANNEL_TEXT[c]).join("和")}` };
}
export const CHANNEL_TEXT: Record<WatchChannel, string> = { poll: "个股报价与异动", intraday: "时点快照", board: "涨跌分布、题材和排名", frame: "面板读数的分钟帧", themes: "题材、资金流和风向标读数" };

/**
 * 后端分钟帧的回放源：times 是那天有帧的时刻（时间轴刻度）；帧一次只取当前这一分钟的（loaded），不把一整天拉下来。
 * loaded 比回放时刻晚（刚拖回去、新的一帧还没到）时不拿它冒充。帧在 frameViews.ts 里拼回盯盘轮询、盘中面板、题材读数三路。
 * rebuilt = 这一天有几帧是收盘后回填的；liveThemes、frozen 见 frameViews。
 */
export function minuteSource(date: string, times: readonly string[], intraday: IntradayResult | null, loaded: ReplayFrameView | null,
  opts: { rebuilt?: number; liveThemes?: WatchThemesView | null; frozen?: { morning: MinuteFrame | null; closing: MinuteFrame | null } } = {}): ReplaySource {
  const marks = times.map(minuteOf).filter((m): m is number => m != null).sort((a, b) => a - b);
  const loadedAt = loaded ? minuteOf(loaded.frame.t) : null;
  const channels: WatchChannel[] = [...(intraday ? ["intraday" as const] : []), "poll", "board", "themes", "frame"];
  const views = loaded ? frameViews(loaded, opts.liveThemes ?? null, opts.frozen) : null;
  const rebuilt = Boolean(opts.rebuilt && opts.rebuilt >= marks.length);
  return {
    kind: "minutes", date, channels, marks, rebuilt,
    label: `${marks.length} 帧分钟读数${rebuilt ? ` · ${REBUILT_TAG}` : opts.rebuilt ? ` · 其中 ${opts.rebuilt} 帧是回填的` : ""}`,
    frameAt: minute => {
      const ok = loaded && views && loadedAt != null && loadedAt <= minute;
      return {
        minute, intraday: intraday ? cutIntraday(intraday, minute) : null,
        digest: ok ? loaded.frame : null, view: ok ? loaded : null, poll: ok ? views.poll : null, board: ok ? views.board : null, themes: ok ? views.themes : null,
      };
    },
  };
}

/** 「那天有哪些帧」的返回 → 时刻列表；认不出的丢掉 */
export function parseFrameTimes(raw: unknown): string[] {
  const list = raw && typeof raw === "object" ? (raw as { times?: unknown }).times : null;
  return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string" && minuteOf(t) != null) : [];
}
/** 「某一分钟的帧」的返回：帧认得出才要；异动、事件不是数组就当没有 */
export function parseFrameView(raw: unknown): ReplayFrameView | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Partial<ReplayFrameView>;
  const f = o.frame;
  if (!f || typeof f !== "object" || Array.isArray(f) || typeof f.t !== "string" || minuteOf(f.t) == null || typeof o.date !== "string") return null;
  return { date: o.date, time: typeof o.time === "string" ? o.time : f.t, exact: o.exact === true, frame: f, panels: Array.isArray(o.panels) ? o.panels : [],
    alerts: Array.isArray(o.alerts) ? o.alerts : [], events: Array.isArray(o.events) ? o.events : [], auction: o.auction && typeof o.auction === "object" ? o.auction : null };
}
/** 「某一分钟的帧」的返回 → 帧本身；没有帧或认不出 → null */
export function parseMinuteFrame(raw: unknown): MinuteFrame | null {
  return parseFrameView(raw && typeof raw === "object" && !("date" in (raw as object)) ? { ...(raw as object), date: "1970-01-01" } : raw)?.frame ?? null;
}
