/**
 * 盯盘 · 回放帧。交易时段每分钟把各面板的关键读数落一帧，回放时按「某日某分钟」取。
 *
 * - 存在 `<数据根>/shortline/replay/<日期>.jsonl`，一行一帧（一分钟最多一帧，先到的留下）；只留最近 keep_days 个有帧的交易日（默认 20）。
 *   带完整读数的帧按字段估一帧 50–80 KB、一天约 15 MB（没实测过）；换日后前一天的文件压成 `<日期>.jsonl.gz`。
 * - 帧里**没有**成交、股数、成本、金额：持仓管理不留帧。行情池（pool）里有「持有哪几只」和它们的公开报价（和盯盘轮询返回的一样，不带股数成本），
 *   只留在本机，页面不得把它放进给 AI 的上下文。
 * - 帧分两层：精简读数（indices / breadth / themes / theme_limits / ranks / flow / gate / vane / dragon），和能让面板原样重画的完整读数
 *   （board = 盘中面板四块的 data、board_ladder、pool、gate_read、vane_today、dragon_today）。回填的帧只有精简读数。
 * - 取某一分钟的帧时，视图另外带上那一刻之前的个股异动 alerts、盯盘事件 events（都来自当天的记录文件）和当天定格的竞价榜 auction。
 * - `rebuilt: true` 的帧是收盘后用分钟线、涨停池首封时间等回填的（见 replay_backfill.ts），帧里的 approx 写明哪些是近似。
 *   取这种帧时再用交易模式那条线的分钟池补上昨日梯队、题材涨停、昨日风向标逐只的报价（见 replay_minute_pool.ts，不改已落盘的帧）。
 *
 * 视图 `shortline_watch_replay`：
 * - `GET`（不带参数）→ 有帧的日子和每个面板支不支持回放；
 * - `GET ?date=YYYY-MM-DD` → 那天有哪些帧（时间列表）；
 * - `GET ?date=…&time=HH:MM` → 不晚于那一分钟的最近一帧（没有更早的帧时不返回未来帧）；现场帧到实际采集的那一分钟才看得到。
 * - `POST {action:"backfill", date?}` → 用已有数据回填那一天（只支持最近一个交易日，见 replay_backfill.ts）。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { ServiceError, type ServiceContext } from "../../service.ts";
import type { GateRead } from "./open_gate.ts";
import { readAuction, type AuctionData } from "./watch_auction.ts";
import type { BreadthData, RanksData, ThemeLimitsData, VaneData } from "./watch_board.ts";
import { loadEvents, type WatchEvent } from "./watch_events.ts";
import { loadAlerts, type Alert } from "./watch.ts";
import { enrichRebuilt } from "./replay_minute_pool.ts";
import type { BoardFetch } from "./watch_board.ts";

export interface ReplayThemeRow { code: string; name: string; level: 1 | 2; pct: number | null; limit_up: number | null; limit_down: number | null; up_ratio: number | null; grade: number | null; amount_yuan: number | null }
export interface ReplayStockRow { code: string; name: string; pct: number | null; note?: string }
export interface ReplayPoolRow { code: string; name: string; price: number | null; pct: number | null; limit: "up" | "down" | null }
export interface ReplayLadderStock { code: string; name: string; boards: number; label: string; first_seal: string | null; broken_times: number | null; tags: string[]; price: number | null; pct: number | null; limit: "up" | "down" | null }
export interface ReplayCohortRow { code: string; name: string; boards: number; label: string; sector: string; price: number | null; pct: number | null; at_limit: boolean | null }
/** 今日风向标 / 大盘风向标、龙头模式的完整读数：形状同 shortline_watch_themes 的 vane.data / dragon.data（这里不重复声明，避免两个文件互相引用） */
export type ReplayBlock = Record<string, unknown>;
export interface ReplayFrame {
  /** HH:MM */
  t: string;
  at: string;
  rebuilt?: boolean;
  /** 这一帧里哪些读数是近似的、怎么来的 */
  approx?: string[];
  indices: { symbol: string; name: string; price: number | null; pct: number | null }[] | null;
  breadth: { up: number; down: number; flat: number; up_ratio: number | null; limit_up: number; limit_down: number; amount_yuan: number | null; bins: [string, number][] | null } | null;
  themes: ReplayThemeRow[] | null;
  /** 题材涨停（按涨停原因归组的前几栏） */
  theme_limits: { tag: string; limit_up: number; highest: number }[] | null;
  ranks: { gainers: ReplayStockRow[]; losers: ReplayStockRow[]; amount: ReplayStockRow[] } | null;
  flow: { net_in: { code: string; name: string; net_yuan: number }[]; net_out: { code: string; name: string; net_yuan: number }[];
    /** 这一帧的资金流是哪个源的（腾讯 / 东财 / 新浪）；旧帧没有 */
    source?: string } | null;
  gate: { score: number | null; band_label: string | null; verdict_label: string } | null;
  vane: { strongest: ReplayThemeRow[]; divergent: ReplayThemeRow[] } | null;
  dragon: { code: string; name: string; limit_up: number; leaders: { code: string; name: string; roles: string[]; boards: number; pct: number | null }[] }[] | null;
  // ---- 下面是能让面板原样重画的完整读数；回填的帧没有（键不存在）
  /** 盘中面板四块（shortline_watch_board 各块的 data 原样；ranks 每个榜只留前 20，非全市场分组只留前 10） */
  board?: { breadth: BreadthData | null; themes: ThemeLimitsData | null; ranks: RanksData | null; vane: VaneData | null };
  /** 实时连板天梯：今天的涨停梯队和每只此刻的价格、涨幅、在不在涨停价 */
  board_ladder?: { date: string; settled: boolean; total: number; levels: { boards: number; stocks: ReplayLadderStock[] }[] } | null;
  /** 昨日梯队（上一交易日的涨停股）此刻的报价：实时连板天梯、昨日梯队、竞价最强回放时用。上一交易日的天梯没取到时是 null */
  cohort?: { sample_date: string; rows: ReplayCohortRow[] } | null;
  /** 行情池：自选和持有的票此刻的公开报价（不带股数、成本）。只在本机，不进 AI */
  pool?: { personal: true; watch: ReplayPoolRow[]; holdings: ReplayPoolRow[] } | null;
  /** 开仓读数全文（打分明细、绝对规则） */
  gate_read?: GateRead;
  vane_today?: ReplayBlock;
  dragon_today?: ReplayBlock;
}

export interface ReplayPanel { id: string; label: string; supported: boolean; reason: string | null }
/** 每个面板支不支持回放、不支持的原因 */
export const REPLAY_PANELS: readonly ReplayPanel[] = [
  { id: "market_mood", label: "大盘情绪（指数、涨跌分布、量能）", supported: true, reason: null },
  { id: "themes", label: "全部题材", supported: true, reason: null },
  { id: "theme_limits", label: "题材涨停", supported: true, reason: null },
  { id: "ranks", label: "综合排名", supported: true, reason: null },
  { id: "flow", label: "题材资金流向", supported: true, reason: null },
  { id: "theme_ladder", label: "实时题材天梯", supported: true, reason: null },
  { id: "pool", label: "行情池（自选 / 持有的报价）", supported: true, reason: null },
  { id: "alerts", label: "异动", supported: true, reason: null },
  { id: "board_ladder", label: "实时连板天梯", supported: true, reason: null },
  { id: "vane_prev", label: "昨日风向标", supported: true, reason: null },
  { id: "voice", label: "语音盯盘（事件流）", supported: true, reason: null },
  { id: "dragon", label: "龙头模式·实时", supported: true, reason: null },
  { id: "vane_today", label: "今日风向标 / 大盘风向标", supported: true, reason: null },
  { id: "gate", label: "开仓管理", supported: true, reason: null },
  { id: "minute", label: "题材分时 / 题材日 K", supported: true, reason: null },
  { id: "auction", label: "竞价榜", supported: true, reason: null },
  { id: "theme_members", label: "题材成分股", supported: true, reason: null },
  { id: "positions", label: "持仓管理", supported: false, reason: "持仓只在本机实时计算，不落帧（成交、持仓、金额不进任何留存的读数）" },
];
export const REPLAY_START = "09:25";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^\d{2}:\d{2}$/;
const dir = (dataRoot: string) => path.join(dataRoot, "shortline", "replay");
export const replayFile = (dataRoot: string, day: string) => path.join(dir(dataRoot), `${day}.jsonl`);
/** 换日后压好的那一份 */
export const replayGzFile = (dataRoot: string, day: string) => `${replayFile(dataRoot, day)}.gz`;

interface DayIndex { stamp: number; frames: ReplayFrame[] }
const cache = new Map<string, DayIndex>();
function readDay(dataRoot: string, day: string): ReplayFrame[] {
  let file = replayFile(dataRoot, day);
  let stamp: number, gz = false;
  try { stamp = fs.statSync(file).mtimeMs; } catch {
    file = replayGzFile(dataRoot, day); gz = true;
    try { stamp = fs.statSync(file).mtimeMs; } catch { return []; }
  }
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit.frames;
  const by = new Map<string, ReplayFrame>();
  let text = "";
  try { text = gz ? zlib.gunzipSync(fs.readFileSync(file)).toString("utf8") : fs.readFileSync(file, "utf8"); } catch { return []; }
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { const f = JSON.parse(line) as ReplayFrame; if (f && HM.test(f.t) && !by.has(f.t)) by.set(f.t, f); } catch { /* 坏行跳过 */ }
  }
  const frames = [...by.values()].sort((a, b) => a.t.localeCompare(b.t));
  cache.set(file, { stamp, frames });
  if (cache.size > 3) cache.delete(cache.keys().next().value!);
  return frames;
}

export function replayDays(dataRoot: string): string[] {
  try { return [...new Set(fs.readdirSync(dir(dataRoot)).flatMap((n) => { const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.gz)?$/.exec(n); return m ? [m[1]!] : []; }))].sort(); } catch { return []; }
}

/** 落一帧：这一分钟已经有帧就不写（返回 false）。写完顺手清掉超出保留天数的旧文件 */
export function appendFrame(dataRoot: string, day: string, frame: ReplayFrame, keepDays: number): boolean {
  if (!DATE.test(day) || !HM.test(frame.t) || frame.t < REPLAY_START) return false;
  if (readDay(dataRoot, day).some((f) => f.t === frame.t)) return false;
  const file = replayFile(dataRoot, day);
  const fresh = !fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 这一天已经压过了（补写以前的日子）：解开接着写
  if (fresh && fs.existsSync(replayGzFile(dataRoot, day))) {
    fs.writeFileSync(file, zlib.gunzipSync(fs.readFileSync(replayGzFile(dataRoot, day))), { mode: 0o600 });
    fs.rmSync(replayGzFile(dataRoot, day), { force: true });
  }
  fs.appendFileSync(file, `${JSON.stringify(frame)}\n`, { mode: 0o600 });
  if (fresh) {
    const days = replayDays(dataRoot);
    const drop = new Set(days.slice(0, Math.max(0, days.length - Math.max(1, keepDays))));
    for (const d of days) {
      if (drop.has(d)) { fs.rmSync(replayFile(dataRoot, d), { force: true }); fs.rmSync(replayGzFile(dataRoot, d), { force: true }); continue; }
      // 更早的日子不会再写了：压起来
      if (d < day && fs.existsSync(replayFile(dataRoot, d))) {
        try { fs.writeFileSync(replayGzFile(dataRoot, d), zlib.gzipSync(fs.readFileSync(replayFile(dataRoot, d))), { mode: 0o600 }); fs.rmSync(replayFile(dataRoot, d), { force: true }); } catch { /* 没压成：原文件还在，照常能读 */ }
      }
    }
    cache.clear();
  }
  return true;
}

export const framesOf = (dataRoot: string, day: string): ReplayFrame[] => readDay(dataRoot, day);
export function frameAt(dataRoot: string, day: string, hm: string): { frame: ReplayFrame; exact: boolean } | null {
  const frames = readDay(dataRoot, day);
  if (!frames.length) return null;
  let hit: ReplayFrame | null = null;
  for (const f of frames) { if (f.t <= hm) hit = f; else break; }
  return hit ? { frame: hit, exact: hit.t === hm } : { frame: frames[0]!, exact: false };
}
/** 回填帧另有近似标记。现场帧必须到实际记录的分钟才能见到（迟到的帧不提前出现在更早的分钟） */
export function visibleAt(f: ReplayFrame, date: string, hm: string): boolean {
  return f.t <= hm && (f.rebuilt === true || Date.parse(f.at) <= Date.parse(`${date}T${hm}:59.999+08:00`));
}

export interface ReplayIndexView { days: { date: string; frames: number; first: string | null; last: string | null; rebuilt: number }[]; panels: readonly ReplayPanel[]; start: string }
export interface ReplayDayView { date: string; times: string[]; rebuilt: number; panels: readonly ReplayPanel[]; reason: string | null }
export interface ReplayFrameView {
  date: string; time: string; exact: boolean; frame: ReplayFrame; panels: readonly ReplayPanel[];
  /** 这一分钟（含）之前的个股异动，新的在前，最多 200 条 */
  alerts: Alert[];
  /** 这一分钟（含）之前的盯盘事件（不含持仓那一类：它只在内存里），新的在前，最多 200 条 */
  events: WatchEvent[];
  /** 当天定格的竞价榜（09:25 之后的帧才带；那天没有定格就是 null） */
  auction: AuctionData | null;
}

export async function watchReplay(ctx: ServiceContext, query: Record<string, string>, deps: { fetch?: BoardFetch } = {}): Promise<ReplayIndexView | ReplayDayView | ReplayFrameView> {
  const { date, time } = query;
  if (date !== undefined && !DATE.test(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  if (time !== undefined && !HM.test(time)) throw new ServiceError("bad_query", "time 要写成 HH:MM");
  if (date === undefined) {
    return {
      days: replayDays(ctx.dataRoot).map((d) => { const fs_ = readDay(ctx.dataRoot, d); return { date: d, frames: fs_.length, first: fs_[0]?.t ?? null, last: fs_[fs_.length - 1]?.t ?? null, rebuilt: fs_.filter((f) => f.rebuilt).length }; }).reverse(),
      panels: REPLAY_PANELS, start: REPLAY_START,
    };
  }
  const frames = readDay(ctx.dataRoot, date);
  if (time === undefined) {
    // 迟到的帧到真正采集那一分钟才可见；时间轴与按分钟读帧遵循同一边界
    const start = Date.parse(`${date}T00:00:00+08:00`);
    const times = [...new Set(frames.flatMap((f) => {
      if (visibleAt(f, date, f.t)) return [f.t];
      const minute = Math.floor((Date.parse(f.at) - start) / 60_000);
      return minute >= 0 && minute < 1440 ? [`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`] : [];
    }))].sort();
    return { date, times, rebuilt: frames.filter((f) => f.rebuilt).length, panels: REPLAY_PANELS,
      reason: frames.length ? null : `${date} 没有留下回放帧（那天盯盘页和持续监测都没开着；最近一个交易日可以回填）` };
  }
  const visible = frames.filter((f) => visibleAt(f, date, time));
  const last = visible.at(-1);
  if (!last) throw new ServiceError("not_found", `${date} 没有回放帧`);
  const upto = `${time}:59`;
  const cutoff = Date.parse(`${date}T${upto}.999+08:00`);
  const auction = time >= "09:25" ? readAuction(ctx.dataRoot, date) : null;
  // 回填帧：昨日梯队、题材涨停、昨日风向标逐只的报价用分钟池补上（见 replay_minute_pool.ts）
  const frame = await enrichRebuilt(ctx, last, date, deps.fetch);
  return {
    date, time: last.t, exact: last.t === time, frame, panels: REPLAY_PANELS,
    // 按时刻排好再截前 200 条：尾盘一阵密集的异动不把上午的挤掉
    alerts: (await loadAlerts(ctx.dataRoot, date, upto)).slice(0, 200),
    // 持仓那一类不进回放（个人的事件本来也不写进当天的公共事件文件，这里再挡一道）
    events: loadEvents(ctx.dataRoot, date).filter((e) => !e.personal && e.kind !== "position" && e.ts <= upto && Date.parse(e.at) <= cutoff).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 200),
    // 现场定格的竞价榜到它算出来的那一刻才看得到；收盘后回填的那份照给
    auction: auction && (auction.rebuilt || Date.parse(auction.as_of ?? "") <= cutoff) ? auction : null,
  };
}
/** 测试用 */
export function resetReplay(): void { cache.clear(); }
