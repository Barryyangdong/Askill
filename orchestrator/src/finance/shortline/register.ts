/**
 * 短线(Vibe AStock)的界面视图登记。和 VR 原有的视图分开放,VR 合并上游时这边不打架。
 * 由 `../register_tasks.ts` 导入一次(提供 API 的入口才需要视图)。
 */
import type { ServiceContext } from "../../service.ts";
import { registerView } from "../../views.ts";
import { boardSeriesComplete, reviewBoardMetrics } from "./board_review.ts";
import { retentionFloor, shortlineHistory, shortlineLimitTrend } from "./history.ts";
import { archived, forDay, noGaps, seriesFilledSince } from "../review_archive.ts";
import { reviewDragon, reviewDragonTrend } from "./dragon_review.ts";
import { reviewSentimentRhythm } from "./sentiment_rhythm.ts";
import { shortlineIntraday, shortlineIntradayAct } from "./intraday.ts";
import { shortlineReview, shortlineReviewAct } from "./review.ts";
import { shortlineSamples } from "./samples.ts";
import { VERIFY_MARKET_ID, shortlineVerify, shortlineVerifyAct, verifyMarketSeries } from "./verification.ts";
import { shortlineWatchAct, shortlineWatchAlerts } from "./watch.ts";
import { liveQuotes } from "./live_quotes.ts";
import { shortlineWatchBoard, shortlineWatchBoardAct } from "./watch_board.ts";
import { watchConfig, watchConfigAct, watchConfigView, type WatchConfig } from "./watch_config.ts";
import { replayBackfillAct } from "./replay_backfill.ts";
import { shortlineWatchPositions, shortlineWatchPositionsAct } from "./watch_positions.ts";
import { watchTrace } from "./watch_trace.ts";
import { watchReplay } from "./watch_replay.ts";
import { marketDrivenElsewhere } from "./monitor_state.ts";
import { preparedBoard, preparedThemes, readsOnly, servedBoard, servedLookup, servedThemes, warmSnapshotName, warmStamp } from "./watch_warm.ts";
import { wantThemeCharts } from "./theme_detail_warm.ts";
import { watchLayout, watchLayouts, watchLayoutsAct, watchLock, watchLockAct, watchPicks, watchPicksAct } from "./watch_store.ts";
import { shortlineWatchThemes, shortlineWatchThemesAct, themesQueryOpts, THEMES_PARTS, type FlowSource, type ThemesLookup, type ThemesPart } from "./watch_themes.ts";

const isThemesPart = (x: unknown): x is ThemesPart => typeof x === "string" && (THEMES_PARTS as readonly string[]).includes(x);
import { stockThemes } from "./stock_themes.ts";
import { dayNoticesView } from "./day_notices.ts";
import { themeBarsView } from "./theme_bars.ts";
import { stockDaily, stockMinute, stockShortline } from "./stock_dossier.ts";
import { minuteStamp, watchMinute } from "./minute_push.ts";
import { shortlineWeekly } from "./weekly.ts";
import { STRUCTURE_ARCHIVE_ID, structureMarket, withRegime, type StructureMarket } from "./structure.ts";
import { shortlineWeeklyReview, shortlineWeeklyReviewAct } from "./weekly_review.ts";

// 情绪历史、涨停样本、结构变化的窗口(默认 30 天)比东财的保留期长:保留期以外、本机开始用之前没存过的日子永远补不回来,
// 所以「齐了」看 complete(能补的都补齐了),不看 gaps 是否为空 —— 否则这三块永远进不了仓、每次打开都现算几十天
const settledComplete = (r: unknown, q: Record<string, string>) => forDay(r, q) && (r as { complete?: unknown }).complete === true;
registerView({ id: "shortline_history", label: "情绪历史", run: archived("shortline_history", shortlineHistory, { ok: settledComplete }) });
registerView({ id: "review_board_metrics", label: "打板指标", run: archived("review_board_metrics", reviewBoardMetrics, {
  ok: (r) => noGaps(r) && seriesFilledSince(r, ["values"], retentionFloor(new Date())) && boardSeriesComplete(r, retentionFloor(new Date())),
}) });
registerView({ id: "shortline_limit_trend", label: "收盘涨跌停趋势", run: archived("shortline_limit_trend", (c, q, s) => shortlineLimitTrend(c, q, s), { ok: (r, q) => forDay(r, q) && seriesFilledSince(r, ["up", "down"], retentionFloor(new Date())) }) });
registerView({ id: "review_dragon", label: "龙虎榜收盘详榜", run: archived("review_dragon", reviewDragon, { ok: (r, q) => forDay(r, q) && noGaps(r) && ((r as { rows?: unknown[] }).rows?.length ?? 0) > 0 }) });
registerView({ id: "review_dragon_trend", label: "龙虎榜收盘趋势", run: archived("review_dragon_trend", reviewDragonTrend, { ok: (r, q) => forDay(r, q) && noGaps(r) }) });
registerView({ id: "review_sentiment_rhythm", label: "收盘情绪节奏", run: archived("review_sentiment_rhythm", reviewSentimentRhythm, { ok: (r, q) => forDay(r, q) && seriesFilledSince(r, ["score"], retentionFloor(new Date())) }) });
registerView({ id: "shortline_verify", label: "明日验证", run: shortlineVerify, act: shortlineVerifyAct });
// 明日验证的全市场那一半(60 天序列,不读任何人的台账):定稿的日子进复盘数据仓,后台补数也能拿它备仓
registerView({ id: VERIFY_MARKET_ID, label: "明日验证(全市场部分)", run: (ctx, query, signal) => verifyMarketSeries(ctx, query.date ?? "", query.refresh === "1", signal) });
registerView({ id: "shortline_samples", label: "涨停样本统计", run: archived("shortline_samples", (c, q, s) => shortlineSamples(c, q, s), { ok: settledComplete }) });
// 结构变化:只有全市场那部分进仓(仓名换成 _market,旧仓文件里混着某个用户登记的制度事件,不再读),制度事件每次按当前用户现读
const structureArchived = archived(STRUCTURE_ARCHIVE_ID, (c, q, s) => structureMarket(c, q, s), { ok: settledComplete });
registerView({ id: "shortline_structure", label: "结构变化", run: async (ctx, query, signal) => withRegime(ctx, await structureArchived(ctx, query, signal) as StructureMarket) });
// 只有全市场那部分(不读任何人的台账):后台补数用它备仓
registerView({ id: STRUCTURE_ARCHIVE_ID, label: "结构变化(全市场部分)", run: structureArchived });
registerView({ id: "shortline_review", label: "AI 复盘", run: shortlineReview, act: shortlineReviewAct });
registerView({ id: "shortline_weekly", label: "近 5 天热度与龙头谱系", run: archived("shortline_weekly", (c, q, s) => shortlineWeekly(c, q, s), { ok: (r, q) => forDay(r, q) && noGaps(r) }) });
registerView({ id: "stock_shortline", label: "个股短线档案", run: (ctx, query, signal) => stockShortline(ctx, query, signal) });
registerView({ id: "stock_themes", label: "个股所属题材", run: async (ctx, query) => stockThemes(ctx, ctx.dataRoot, query) });
// 盘中抽屉开着时订阅这只的分时,后台一轮轮取、取到就推(minute_push.ts)
registerView({ id: "stock_minute", label: "个股分时", run: stockMinute, stampFor: (ctx, s) => minuteStamp(ctx, s), watch: (ctx, s) => watchMinute(ctx, s) });
// 题材走势、成分股涨跌用的日线:一批一起给,只读存好的,缺的后台取(theme_bars.ts)
registerView({ id: "theme_bars", label: "题材成分股日线", run: (ctx, query) => themeBarsView(ctx, query) });
// 某一天的公告(题材成分股、个股页):同样一批一起给,只读存好的(day_notices.ts)
registerView({ id: "day_notices", label: "某日的个股公告", run: (ctx, query) => dayNoticesView(ctx, query) });
registerView({ id: "stock_daily", label: "个股日 K", run: stockDaily });
// 页面上逐只行情的轮询(自选股页、侧栏、个股页):双进程形态下读后台那一轮取好的,不再另取一遍(live_quotes.ts)
registerView({ id: "live_quotes", label: "逐只行情", run: async () => ({ status: "ok", evidence: [], from_background: 0, fetched: 0 }), act: (ctx, body, signal) => liveQuotes(ctx, body, signal) });
registerView({ id: "shortline_weekly_review", label: "AI 周报", run: shortlineWeeklyReview, act: shortlineWeeklyReviewAct });
registerView({ id: "shortline_intraday", label: "竞价与盘中路径", run: shortlineIntraday, act: (ctx, body, signal) => shortlineIntradayAct(ctx, body, signal) });
// 盯盘轮询顺带推一轮题材读数（不等它）：开仓定格、事件流、回放帧都靠这一轮，题材面板没开着也要有。持续监测在别的进程里跑时由那边推
registerView({ id: "shortline_watch", label: "盯盘 · 实时动态", run: shortlineWatchAlerts, act: async (ctx, body, signal) => {
  const view = await shortlineWatchAct(ctx, body, signal);
  if (!marketDrivenElsewhere(ctx.dataRoot)) void shortlineWatchThemes(ctx, true, { parts: ["flow"] }, new AbortController().signal).catch(() => {});
  return view;
} });
// 盘中面板、题材面板:后台进程常备着读数时直接回它发布的快照(watch_warm.ts),不在本进程现取现算;
// 变更通知跟着快照的变更事件走,GET 带快照指纹当 ETag(题材面板按查询串 parts、themes_limit 裁)
registerView({ id: "shortline_watch_board", label: "盯盘 · 盘中面板", stamp: (ctx) => warmStamp(ctx, "board"), snapshot: { scope: (ctx) => ctx.dataRoot, name: warmSnapshotName("board") },
  prepared: (ctx) => preparedBoard(ctx),
  run: async (ctx, _query, signal) => (await servedBoard(ctx)) ?? shortlineWatchBoard(ctx, false, signal), act: async (ctx, body, signal) => {
  if (body.action === "poll") { const hit = await servedBoard(ctx); if (hit) return hit; }
  return shortlineWatchBoardAct(ctx, body, signal);
} });
/**
 * 只读快照的进程(双进程形态的本机 API):点开题材 / 个股、自选股面板、持仓管理要查的个股和题材成分,
 * 从后台发布的共用快照里拼(watch_warm.ts 的 servedLookup);本进程从不算全市场,计算内存是空的。单进程形态用本进程算好的。
 */
const lookupDeps = async (ctx: ServiceContext, cfg: WatchConfig): Promise<{ lookup?: ThemesLookup | null }> =>
  (readsOnly(ctx.dataRoot) ? { lookup: await servedLookup(ctx, cfg) } : {});
// 盯盘规则每个请求只读一次,交给后面的读文件和现算
registerView({ id: "shortline_watch_themes", label: "盯盘 · 题材面板", stamp: (ctx) => warmStamp(ctx, "themes"), snapshot: { scope: (ctx) => ctx.dataRoot, name: warmSnapshotName("themes") },
  prepared: async (ctx, query) => preparedThemes(ctx, themesQueryOpts(query), await watchConfig(ctx)),
  run: async (ctx, query, signal) => {
  const cfg = await watchConfig(ctx), opts = themesQueryOpts(query);
  return (await servedThemes(ctx, opts, cfg)) ?? shortlineWatchThemes(ctx, false, opts, signal, { cfg });
}, act: async (ctx, body, signal) => {
  const cfg = await watchConfig(ctx);
  if (body.action === "poll" && (body.parts === undefined || (Array.isArray(body.parts) && body.parts.every(isThemesPart)))) {
    const hit = await servedThemes(ctx, { ...(Array.isArray(body.parts) ? { parts: body.parts as ThemesPart[] } : {}),
      ...(body.flow_source !== undefined ? { flow_source: body.flow_source as FlowSource } : {}), ...(body.themes_limit !== undefined ? { themes_limit: body.themes_limit as number } : {}) }, cfg);
    if (hit) return hit;
  }
  const detail = body.action === "detail" || body.action === "details";
  const look = body.action === "stocks" || detail ? await lookupDeps(ctx, cfg) : {};
  const root = ctx.dataRoot;
  return shortlineWatchThemesAct(ctx, body, signal, { cfg, ...look, ...(detail && readsOnly(root) ? { kept: (codes) => { void wantThemeCharts(root, codes); } } : {}) });
} });
// 🔴 持仓管理只给页面本人看：不登记成任何 AI 工具，不进 MCP、不进聊天上下文（见 watch_positions.ts 文件头）
registerView({ id: "shortline_watch_positions", label: "盯盘 · 持仓管理（仅本机）", run: async (ctx) => { const cfg = await watchConfig(ctx); return shortlineWatchPositions(ctx, { cfg, ...(await lookupDeps(ctx, cfg)) }); },
  act: async (ctx, body, signal) => { const cfg = await watchConfig(ctx); return shortlineWatchPositionsAct(ctx, body, signal, { cfg, ...(await lookupDeps(ctx, cfg)) }); } });
registerView({ id: "shortline_watch_trace", label: "盯盘 · 现场天梯变化", run: watchTrace });
registerView({ id: "shortline_watch_replay", label: "盯盘 · 回放帧", run: (ctx, query) => watchReplay(ctx, query), act: (ctx, body) => replayBackfillAct(ctx, body) });
registerView({ id: "shortline_watch_lock", label: "盯盘 · 封盘", run: (ctx, query, signal) => watchLock(ctx, query, signal), act: (ctx, body, signal) => watchLockAct(ctx, body, signal) });
registerView({ id: "shortline_watch_layouts", label: "盯盘 · 模版", maxActionBytes: 512 * 1024, run: (ctx, query) => (query.id === undefined ? watchLayouts(ctx) : watchLayout(ctx, query.id)), act: (ctx, body) => watchLayoutsAct(ctx, body) });
registerView({ id: "shortline_watch_picks", label: "盯盘 · 自选题材", run: (ctx) => watchPicks(ctx), act: (ctx, body) => watchPicksAct(ctx, body) });
registerView({ id: "shortline_watch_config", label: "盯盘 · 规则与阈值", run: (ctx) => watchConfigView(ctx), act: (ctx, body) => watchConfigAct(ctx, body) });
