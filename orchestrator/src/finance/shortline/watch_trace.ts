/**
 * 盯盘 · 现场天梯变化（视图 `shortline_watch_trace`）：按回放帧回看某个时段里连板天梯的成员怎么变，或某个题材到那一刻为止的分时和成分股。
 *
 * - 只投影现场天梯的股票代码、名称和采集时刻；不把行情池（pool，含持有哪几只）、个人异动或整帧交给页面。
 * - 回填的帧（rebuilt）不进天梯变化：它没有真实的采集时刻。
 * - 迟到的帧到真正采集的那一分钟才看得到（同 watch_replay.ts 的 visibleAt），不拿未来的读数补早盘。
 *
 * `GET ?date=YYYY-MM-DD&from=HH:MM&time=HH:MM` → 这段时间里每一帧天梯有哪些票；
 * `GET …&topic=<题材代码>` → 这个题材到 time 为止的分时（帧里存的题材涨跌幅）、当时那一版名单的成分股（报价取帧里的天梯和龙头）、日 K。
 */
import { ServiceError, type ServiceContext } from "../../service.ts";
import type { ThemeDetail } from "./watch_themes.ts";
import { readUniverse, universeDates } from "./theme_universe.ts";
import { themeMembers } from "./theme_calc.ts";
import { ownThemeKline } from "./theme_kline.ts";
import { validDate } from "./history.ts";
import { clockOf } from "./intraday.ts";
import { framesOf, visibleAt, type ReplayFrame } from "./watch_replay.ts";

const validTime = (s: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
/** 现场帧真正采集的时刻（北京时间）；回填帧、时刻不对的帧没有 */
export function captureClock(frame: ReplayFrame, day: string) {
  if (frame.rebuilt || !Number.isFinite(Date.parse(frame.at))) return null;
  const c = clockOf(new Date(frame.at));
  return c.day === day && c.hm >= frame.t ? c : null;
}
export function marketTrace(frames: ReplayFrame[], date: string, from: string, time: string) {
  const rows: { time: string; at: string; stocks: [string, string][] }[] = [];
  for (const f of frames) {
    if (!visibleAt(f, date, time) || !f.board_ladder || f.board_ladder.date !== date) continue;
    const captured = captureClock(f, date);
    if (!captured || captured.hm < from || captured.hm > time) continue;
    const members = new Map<string, string>();
    for (const level of f.board_ladder.levels) for (const s of level.stocks) {
      if (/^\d{6}$/.test(s.code)) members.set(s.code, s.name);
    }
    if (!members.size && f.board_ladder.total !== 0) continue;
    rows.push({ time: captured.hm, at: captured.hms, stocks: [...members] });
  }
  return { date, from, time, rows };
}

export async function watchTrace(ctx: ServiceContext, query: Record<string, string>, _signal?: AbortSignal, now = Date.now()) {
  const { date = "", from = "", time = "" } = query;
  if (!validDate(date) || !validTime(from) || !validTime(time) || from > time) throw new ServiceError("bad_query", "请选择同一交易日内的有效时段");
  const clock = clockOf(new Date(now));
  if (date > clock.day) throw new ServiceError("bad_query", "暂无该日可见快照");
  const until = date === clock.day && time > clock.hm ? clock.hm : time;
  if (query.topic !== undefined && !/^(?:pt[0-9A-Za-z]{6,10}|BK[0-9]{4})$/.test(query.topic)) throw new ServiceError("bad_query", "请选择题材代码");
  const frames = framesOf(ctx.dataRoot, date);
  if (query.topic) return replayTheme(ctx.dataRoot, frames, date, until, query.topic);
  return marketTrace(frames, date, from, until);
}

/** 题材更名、移除或本机没装最新名单时，分时仍取当时存下的同代码快照 */
function replayTheme(root: string, frames: ReplayFrame[], date: string, time: string, code: string): ThemeDetail {
  const visible = frames.filter((f) => visibleAt(f, date, time));
  const frame = visible.at(-1);
  const topic = frame?.themes?.find((t) => t.code === code);
  const points: { time: string; pct: number }[] = [];
  let rebuilt = false;
  for (const f of visible) {
    const row = f.themes?.find((t) => t.code === code);
    if (!topic || row?.name !== topic.name || row.pct == null || !Number.isFinite(row.pct)) continue;
    points.push({ time: f.t, pct: row.pct });
    if (f.rebuilt) rebuilt = true;
  }
  // 收盘后生成的名单不能反用于早盘：只接入当时已经生成的最近一版
  const cutoff = Date.parse(`${date}T${time}:59.999+08:00`);
  let universe = null;
  for (const day of universeDates(root).reverse()) {
    if (day > date) continue;
    const u = readUniverse(root, day);
    if (u && Date.parse(u.built_at) <= cutoff) { universe = u; break; }
  }
  const def = topic && universe?.themes.find((t) => t.code === code && t.name === topic.name);
  const members = def && universe ? themeMembers(def, universe, new Map(), null, null, 0, "回放只留了当时的名单和龙头，不算近几日涨停") : null;
  if (members) {
    const ladder = new Map(frame?.board_ladder?.levels.flatMap((l) => l.stocks.map((s) => [s.code, s] as const)));
    const leaders = frame?.dragon?.find((t) => t.code === code)?.leaders;
    const rows = [...members.ranked, ...members.others];
    for (const row of rows) {
      const s = ladder.get(row.code), lead = leaders?.find((l) => l.code === row.code);
      row.pct = s?.pct ?? lead?.pct ?? null;
      row.price = s?.price ?? null;
      row.limit = s?.limit ?? null;
      row.boards = s?.boards ?? lead?.boards ?? 0;
      row.board_label = s?.label ?? null;
      row.first_seal = s?.first_seal ?? null;
      row.roles = lead?.roles ?? [];
      row.facts = [];
    }
    members.ranked = rows.filter((r) => r.roles.length || r.limit === "up");
    members.others = rows.filter((r) => !r.roles.length && r.limit !== "up");
    members.priced = rows.filter((r) => r.price != null).length;
  }
  const before = time >= "15:00" ? new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) : date;
  const kline = def ? ownThemeKline(root, def.members, before, 120, null) : null;
  return {
    kind: "theme", code, name: topic?.name ?? code, stat: null,
    def: { kind: def?.kind ?? "题材", level: topic?.level ?? 2, parent: def?.parent ?? null, parent_name: null,
      parent_overlap: def?.parent_overlap ?? null, cross: def?.cross ?? false, members: def?.members.length ?? 0 },
    members, members_reason: members ? null : "未留存该时点可用的题材名单",
    minute: points.length ? { date, source: rebuilt ? "题材分钟快照（含回填）" : "现场题材分钟快照", points } : null,
    minute_reason: points.length ? null : "当前时点前未留存题材涨跌幅",
    kline: kline ? { bars: kline.bars, source: `${kline.source} · 名单 ${universe?.date}` } : null,
    kline_reason: kline ? null : def ? "当时成分股历史行情不足" : "当时题材名单未留存，不能重算日线",
    fund: null, fund_reason: "未留存该时点的逐分钟资金流", history: [],
  };
}
