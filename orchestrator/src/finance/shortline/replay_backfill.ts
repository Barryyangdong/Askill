/**
 * 盯盘 · 回放帧的回填：当天盘中没开着（或中途才开）时，收盘后用已有数据尽量重建那一天每分钟的帧。
 *
 * 只能回填**最近一个交易日**：用到的分钟线（腾讯板块指数分时、板块逐分钟主力净流入、指数分时）源站只给最近一个交易日的。
 * 回填的帧标 `rebuilt: true`，和盘中实录的帧相比是近似的（每帧的 approx 里写明）：
 * - 指数：腾讯指数分时，准确。
 * - 题材涨跌幅：用**腾讯板块指数**的分时（腾讯编的指数），不是成分股流通市值加权；只回填一级题材和收盘时最热的若干个二级题材。
 * - 题材涨停家数、题材涨停栏、龙头：按涨停池里每只票的**首封时间**累计（到这一分钟为止封过板的只数）——中途炸板、收盘没封住的票不在收盘涨停池里，
 *   所以盘中「曾经涨停后来开了」的票数不出来，早盘的家数会偏少。连板数是收盘时的。
 * - 资金流：腾讯板块逐分钟主力净流入（当日累计），准确，但只有回填的那些题材。
 * - 涨跌分布、综合排名、开仓读数、跌停家数：没有逐分钟的全市场数据，回填帧里是 null。
 * 已经有帧的分钟不覆盖（盘中实录的优先）。
 */
import { ServiceError, fetchEndpoint, type ServiceContext } from "../../service.ts";
import { failedNote } from "../schedule.ts";
import { fetchBehind } from "./behind.ts";
import { roundTo } from "./history.ts";
import { gradeOf, isWideTheme, rolesOf, STRONG_MIN_LIMIT_UPS, strongestThemes } from "./theme_calc.ts";
import { latestUniverse, resultOf, type RankResult, type ThemeDef, type Universe } from "./theme_universe.ts";
import { watchConfig } from "./watch_config.ts";
import { appendFrame, framesOf, type ReplayFrame, type ReplayThemeRow } from "./watch_replay.ts";
import { lineGroups, settledLadderFor, settledLinesFor, THEME_TOP, type BoardFetch, type BoardLine } from "./watch_board.ts";
import { historyDays, INDICES, themesSnapshot } from "./watch_themes.ts";

type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<{ envelope: unknown }>;
export interface BackfillDeps { fetch?: Fetch; now?: () => Date }
export interface BackfillResult { date: string; written: number; kept: number; themes: number; limit_ups: number; notes: string[] }

interface Series { code: string; errors: Record<string, string>; minute?: { date: string; prev_close: number | null; points: { time: string; price: number }[] }; fund?: { date: string; points: { time: string; main_net_yuan: number | null }[] } }
interface SealStock { code: string; name: string; boards: number; first_seal: string | null; tags: string[] }

/** 09:25、09:30–11:30、13:00–15:00 每分钟一个 */
export function replayMinutes(): string[] {
  const out = ["09:25"];
  const span = (from: number, to: number) => { for (let m = from; m <= to; m++) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`); };
  span(570, 690); span(780, 900);
  return out;
}
const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
const sealHm = (s: string | null) => (s && /^\d{6}$/.test(s) ? `${s.slice(0, 2)}:${s.slice(2, 4)}` : null);
/** 序列里不晚于 hm 的最后一个点 */
function at<T extends { time: string }>(points: readonly T[], hm: string): T | null {
  let hit: T | null = null;
  for (const p of points) { if (p.time <= hm) hit = p; else break; }
  return hit;
}

export interface BackfillInput {
  day: string; u: Universe; themes: ThemeDef[];
  series: ReadonlyMap<string, Series>; indices: ReadonlyMap<string, Series>; stocks: readonly SealStock[];
  /** 那天的题材线（和盯盘、题材页同一份） */
  lines: readonly BoardLine[];
  persist: ReadonlyMap<string, number>; builtAt: string;
}
/** 纯计算：把分钟序列和首封时间拼成逐分钟的帧 */
export function rebuildFrames(inp: BackfillInput, cfg: Awaited<ReturnType<typeof watchConfig>>): ReplayFrame[] {
  const sealed = inp.stocks.flatMap((s) => { const hm = sealHm(s.first_seal); return hm ? [{ ...s, hm }] : []; });
  const symSet = new Map(inp.themes.map((t) => [t.code, new Set(t.members.map((m) => m.slice(2)))]));
  const approx = ["题材涨跌幅是腾讯板块指数的分时，不是成分股加权", "涨停家数按收盘涨停池的首封时间累计，盘中炸板、收盘没封住的票不在内", "涨跌分布、综合排名、开仓读数没有逐分钟数据"];
  return replayMinutes().map((hm): ReplayFrame => {
    const up = sealed.filter((s) => s.hm <= hm);
    const rows = inp.themes.map((t) => {
      const ser = inp.series.get(t.code);
      const p = ser?.minute ? at(ser.minute.points, hm) : null;
      const prev = ser?.minute?.prev_close ?? null;
      const mine = up.filter((s) => symSet.get(t.code)!.has(s.code));
      const highest = Math.max(0, ...mine.map((s) => s.boards));
      const persist = mine.length >= cfg.grades.persist_min_limit_up ? (inp.persist.get(t.code) ?? 0) + 1 : 0;
      return { def: t, code: t.code, level: t.level as number, priced: t.members.length, mine, highest,
        pct: p && prev && prev > 0 ? roundTo((p.price / prev - 1) * 100, 2) : null, limit_up: mine.length, grade: gradeOf(mine.length, highest, persist, cfg.grades).grade,
        net: ser?.fund ? at(ser.fund.points, hm)?.main_net_yuan ?? null : null };
    });
    const row = (r: (typeof rows)[number]): ReplayThemeRow => ({ code: r.code, name: r.def.name, level: r.def.level, pct: r.pct, limit_up: r.limit_up, limit_down: null, up_ratio: null, grade: r.grade, amount_yuan: null });
    const flows = rows.filter((r) => r.level === 2 && r.net !== null).map((r) => ({ code: r.code, name: r.def.name, net_yuan: r.net! }));
    const shown = rows.filter((r) => !isWideTheme(r.def.name, cfg.grades));
    const main = shown.filter((r) => r.level === 2 && r.limit_up > 0).sort((a, b) => b.grade - a.grade || b.limit_up - a.limit_up || a.code.localeCompare(b.code)).slice(0, 6);
    return {
      t: hm, at: inp.builtAt, rebuilt: true, approx,
      indices: INDICES.map((i) => { const ser = inp.indices.get(i.symbol)?.minute; const p = ser ? at(ser.points, hm) : null; const prev = ser?.prev_close ?? null;
        return { symbol: i.symbol, name: i.name, price: p?.price ?? null, pct: p && prev && prev > 0 ? roundTo((p.price / prev - 1) * 100, 2) : null }; }),
      breadth: null, themes: rows.map(row),
      theme_limits: lineGroups(up, inp.lines).slice(0, THEME_TOP).map((g) => ({ tag: g.tag, limit_up: g.members.length, highest: Math.max(...g.members.map((s) => s.boards)) })),
      ranks: null,
      flow: flows.length ? { net_in: flows.filter((f) => f.net_yuan > 0).sort((a, b) => b.net_yuan - a.net_yuan).slice(0, 10), net_out: flows.filter((f) => f.net_yuan < 0).sort((a, b) => a.net_yuan - b.net_yuan).slice(0, 10) } : null,
      gate: null,
      vane: { strongest: strongestThemes(shown, cfg.vane.strongest_top, STRONG_MIN_LIMIT_UPS).map((x) => row(x.theme)), divergent: [] },
      dragon: main.map((r) => {
        const roles = rolesOf(r.mine.map((s) => ({ code: s.code, pct: null, zt: true, boards: s.boards, first_seal: s.first_seal, recent: 0, amount: null })), cfg.roles.recent_days);
        return { code: r.code, name: r.def.name, limit_up: r.limit_up, leaders: r.mine.flatMap((s) => { const ro = roles.get(s.code)!; return ro.roles.length ? [{ code: s.code, name: s.name, roles: ro.roles, boards: s.boards, pct: null }] : []; }) };
      }),
    };
  });
}

async function seriesFor(ctx: ServiceContext, codes: string[], parts: string[], fetch: Fetch, signal: AbortSignal): Promise<{ by: Map<string, Series>; failed: number }> {
  const by = new Map<string, Series>();
  let bad = 0;
  for (let i = 0; i < codes.length; i += 12) {
    try {
      const r = await fetch(ctx, { endpoint: "tx_board_series", args: { codes: codes.slice(i, i + 12), parts }, signal });
      const res = resultOf<{ boards: Series[] }>(r.envelope);
      if (failed(r.envelope) || !res) { bad++; continue; }
      for (const b of res.boards) by.set(b.code, b);
    } catch (e) { if (signal.aborted) throw e; bad++; }
  }
  return { by, failed: bad };
}

export async function replayBackfill(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: BackfillDeps = {}): Promise<BackfillResult> {
  if (body.action !== "backfill") throw new ServiceError("bad_request", "action 只能是 backfill");
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const cfg = await watchConfig(ctx);
  const notes: string[] = [];
  // 指数分时说了算：它是哪天的，就回填哪天
  const idx = await seriesFor(ctx, INDICES.map((i) => i.symbol).filter((s) => !s.startsWith("bj")), ["minute"], fetch, signal);
  const day = idx.by.get("sh000001")?.minute?.date;
  if (!day) throw new ServiceError("fetch_failed", "指数分时没取到，不知道最近一个交易日是哪天，回填不了");
  if (typeof body.date === "string" && body.date !== day) throw new ServiceError("bad_request", `只能回填最近一个交易日（${day}）：分钟线源站只给这一天的`);
  const u = latestUniverse(ctx.dataRoot, day) ?? latestUniverse(ctx.dataRoot);
  if (!u) throw new ServiceError("bad_request", "还没有题材名单，先打开盯盘页等它取完（两三分钟）");

  // 回填哪些题材：全部一级 + 收盘时最热的二级（手上有当天的聚合就用它，否则用腾讯板块榜的涨跌幅）
  const snap = themesSnapshot(ctx);
  const l2 = u.themes.filter((t) => t.level === 2);
  let hot: string[];
  if (snap && snap.day === day) {
    hot = l2.map((t) => snap.byCode.get(t.code)).flatMap((s) => (s ? [s] : [])).sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99)).slice(0, cfg.replay.themes_top).map((s) => s.code);
  } else {
    const r = await fetch(ctx, { endpoint: "tx_board_rank", args: { board_type: "all" }, signal });
    const rank = resultOf<RankResult>(r.envelope);
    if (failed(r.envelope) || !rank) throw new ServiceError("fetch_failed", failedNote(r.envelope) || "腾讯板块榜没取到");
    const ok = new Set(l2.map((t) => t.code));
    hot = rank.boards.filter((b) => ok.has(b.code) && b.pct !== null).sort((a, b) => b.pct! - a.pct!).slice(0, cfg.replay.themes_top).map((b) => b.code);
    notes.push("手上没有当天的题材聚合，二级题材按腾讯板块榜的涨幅挑");
  }
  const picked = new Set([...u.themes.filter((t) => t.level === 1).map((t) => t.code), ...hot]);
  const themes = u.themes.filter((t) => picked.has(t.code));
  const ser = await seriesFor(ctx, themes.map((t) => t.code), ["minute", "fund"], fetch, signal);
  if (ser.failed) notes.push(`板块序列有 ${ser.failed} 批没取到`);
  const stale = [...ser.by.values()].filter((b) => b.minute && b.minute.date !== day).length;
  if (stale) throw new ServiceError("fetch_failed", `板块分时不是 ${day} 的，回填不了`);

  // 涨停池（首封时间、连板数、涨停原因）
  let stocks: SealStock[] = [];
  try {
    const r = await fetch(ctx, { endpoint: "cn_shortline_board_ladder", args: { date: day }, signal });
    const lad = (resultOf<{ ladder?: { available?: boolean; levels?: { stocks?: SealStock[] }[] } }>(r.envelope))?.ladder;
    if (!failed(r.envelope) && lad?.available) stocks = (lad.levels ?? []).flatMap((lv) => lv.stocks ?? []).map((s) => ({ code: s.code, name: s.name, boards: s.boards, first_seal: s.first_seal ?? null, tags: Array.isArray(s.tags) ? s.tags : [] }));
    else notes.push(`${day} 的涨停池没取到，回填帧里没有涨停家数和龙头`);
  } catch (e) { if (signal.aborted) throw e; notes.push(`${day} 的涨停池没取到，回填帧里没有涨停家数和龙头`); }

  // 题材线要看近几个交易日的名单才并得准:逐日取(取过的不再取)。没取到就不出题材涨停,不拿单个原因凑
  const ladder = stocks.length ? await settledLadderFor(ctx, day, fetch as BoardFetch).catch(() => "") : "";
  const lines = typeof ladder === "string" ? [] : await settledLinesFor(ctx, ladder, fetch as BoardFetch);

  const hist = historyDays(ctx, day, cfg.grades.history_days);
  const persist = new Map<string, number>();
  for (const t of themes) {
    let n = 0;
    for (const d of hist) { let zt = 0; for (const m of t.members) if (d.rows.get(m)?.zt) zt++; n = zt >= cfg.grades.persist_min_limit_up ? n + 1 : 0; }
    persist.set(t.code, n);
  }
  const frames = rebuildFrames({ day, u, themes, series: ser.by, indices: idx.by, stocks, lines, persist, builtAt: (deps.now ?? (() => new Date()))().toISOString() }, cfg);
  const before = framesOf(ctx.dataRoot, day).length;
  let written = 0;
  for (const f of frames) if (appendFrame(ctx.dataRoot, day, f, cfg.replay.keep_days)) written++;
  return { date: day, written, kept: before, themes: themes.length, limit_ups: stocks.length, notes: [...notes, "回填的帧是近似的，每帧的 approx 里写了哪些读数怎么来的；已经有帧的分钟没有覆盖"] };
}

/** 页面拿到的:`pending` = 正在后台回填,过一会儿再要一次就有结果 */
export type BackfillAnswer = { pending: true; note: string } | ({ pending: false } & BackfillResult);
export const BACKFILL_KEEP_MS = 10 * 60_000;
const finished = new Map<string, { at: number; result: BackfillResult }>();

/**
 * 页面点「回填」:要逐批取几百个题材的分钟线,约一分钟,请求不等它 —— 在后台做(排在页面自己的取数后面),马上回「正在回填」;
 * 再来问:做完了回结果(留 10 分钟),没成回原因(一分钟内不重试)。同一天同时只做一份,点几次也是这一份。
 */
export async function replayBackfillAct(ctx: ServiceContext, body: Record<string, unknown>, deps: BackfillDeps = {}): Promise<BackfillAnswer> {
  if (body.action !== "backfill") throw new ServiceError("bad_request", "action 只能是 backfill");
  if (body.date !== undefined && (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date))) throw new ServiceError("bad_request", "date 要写成 YYYY-MM-DD");
  const key = `replay-backfill|${ctx.dataRoot}|${body.date ?? "latest"}`;
  for (const [k, v] of finished) if (Date.now() - v.at >= BACKFILL_KEEP_MS) finished.delete(k);
  const done = finished.get(key);
  if (done) return { pending: false, ...done.result };
  const got = fetchBehind(key, async () => { finished.set(key, { at: Date.now(), result: await replayBackfill(ctx, body, new AbortController().signal, deps) }); });
  if (!got.pending) throw new ServiceError("fetch_failed", got.reason);
  return { pending: true, note: "正在后台回填，大约一分钟，过一会儿再看" };
}
/** 测试用 */
export function resetBackfill(): void { finished.clear(); }
