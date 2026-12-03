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
import type { IntradayResult, WatchBoardView, WatchView } from "../watchTypes.ts";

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
  /** 后端分钟帧的原样内容（面板读数的精简版）；形状见 replaySource.ts 的 MinuteFrame */
  digest?: MinuteFrame | null;
}
/** 后端分钟帧：键是面板读数的名字（indices、breadth、themes、ranks、flow、gate、vane、dragon…），值的形状照后端 watch_replay.ts */
export type MinuteFrame = { t: string; rebuilt?: boolean; approx?: string[] } & Record<string, unknown>;
export interface ReplaySource {
  /** snapshots = 时点快照；minutes = 后端的分钟帧 */
  kind: "snapshots" | "minutes";
  date: string;
  /** 界面上写的来源，如「6 个时点快照」 */
  label: string;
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

/**
 * 把一天的时点快照裁到某一分钟：晚于这一刻的时点改回「待存」（图表横轴仍是 6 个时点，后面的空着），
 * 验证条件只留到这一刻为止的读数。按时点自己的时刻算（09:35 那张在回放 09:35 时出现），不按实际存的时间。
 */
export function cutIntraday(r: IntradayResult, minute: number): IntradayResult {
  const late = (slot: string) => (minuteOf(slot) ?? 0) > minute;
  return {
    ...r,
    slots: r.slots.map(s => (late(s.slot) ? { ...s, state: s.state === "skipped" ? "skipped" as const : "upcoming" as const, reason: null, snapshot: null } : s)),
    auction: late("09:25") ? null : r.auction,
    auction_reason: late("09:25") ? "回放还没到 09:25" : r.auction_reason,
    checks: { ...r.checks, items: r.checks.items.map(it => ({ ...it, points: it.points.filter(p => !late(p.slot)) })) },
  };
}

/** 现在的回放源：当天存下的时点快照（只有 intraday 一路） */
export function snapshotSource(r: IntradayResult): ReplaySource {
  const marks = r.slots.filter(s => s.snapshot).map(s => minuteOf(s.slot)).filter((m): m is number => m != null).sort((a, b) => a - b);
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
export const CHANNEL_TEXT: Record<WatchChannel, string> = { poll: "个股报价与异动", intraday: "时点快照", board: "涨跌分布、题材和排名", frame: "面板读数的分钟帧" };

/**
 * 后端分钟帧的回放源：times 是那天有帧的时刻（时间轴刻度）；帧一次只取当前这一分钟的（loaded），不把一整天拉下来。
 * loaded 比回放时刻晚（刚拖回去、新的一帧还没到）时不拿它冒充。
 */
export function minuteSource(date: string, times: readonly string[], intraday: IntradayResult | null, loaded: MinuteFrame | null): ReplaySource {
  const marks = times.map(minuteOf).filter((m): m is number => m != null).sort((a, b) => a - b);
  const loadedAt = loaded ? minuteOf(loaded.t) : null;
  const channels: WatchChannel[] = intraday ? ["intraday", "frame"] : ["frame"];
  return {
    kind: "minutes", date, channels, marks, label: `${marks.length} 帧分钟读数`,
    frameAt: minute => ({
      minute, intraday: intraday ? cutIntraday(intraday, minute) : null,
      digest: loaded && loadedAt != null && loadedAt <= minute ? loaded : null,
    }),
  };
}

/** 「那天有哪些帧」的返回 → 时刻列表；认不出的丢掉 */
export function parseFrameTimes(raw: unknown): string[] {
  const list = raw && typeof raw === "object" ? (raw as { times?: unknown }).times : null;
  return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string" && minuteOf(t) != null) : [];
}
/** 「某一分钟的帧」的返回 → MinuteFrame；没有帧或认不出 → null */
export function parseMinuteFrame(raw: unknown): MinuteFrame | null {
  const f = raw && typeof raw === "object" ? (raw as { frame?: unknown }).frame : null;
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const t = (f as { t?: unknown }).t;
  return typeof t === "string" && minuteOf(t) != null ? f as MinuteFrame : null;
}
