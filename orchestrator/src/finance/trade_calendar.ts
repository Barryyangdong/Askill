/**
 * 交易日历:每天取一次、存成一份(shortline/calendar_cache.ts),页面和接口只读它。
 *
 * - 后台服务 `finance-trade-calendar`:后台和接口不在一个进程时,由它取(过了零点马上取新的一天;没取到隔几分钟再试)。
 * - 视图 `trade_calendar`:页面要的日历窗口。
 * - 谁经取数层要 `fetch_trade_calendar`(`POST /fetch`、对话里取数),回的也是这一份,不另起取数进程。
 */
import { registerBackgroundService } from "../background_services.ts";
import { fetchEndpoint, registerPublishedEndpoint, ServiceError, type FetchResult, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { cachedCalendar, calendarWindow, markCalendarPublisher, publishCalendar, type CachedCalendar } from "./shortline/calendar_cache.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";

/** 页面拿到的日历 */
export interface TradeCalendarBody {
  /** 这份是哪一天的(北京时间) */
  day: string;
  fetched_at: string;
  /** 核对过的范围 [从, 到]:中间每一天是不是交易日都确定 */
  window: [string, string] | null;
  /** 范围内的全部交易日(升序) */
  trading_dates: string[];
  last_trading_day: string;
  previous_trading_day: string;
  is_today_trading_day: boolean;
  /** 此刻的交易时段(现算) */
  session_phase: string;
}

/** 今天这份日历;还没有时:后台在别的进程里就直接说没有,同一个进程里带着取一次 */
async function today(ctx: ServiceContext, signal: AbortSignal): Promise<CachedCalendar> {
  const root = ctx.dataRoot, { day, hm } = clockOf(new Date());
  if (!cachedCalendar(root, day, hm)) await fetchTodayCalendar(ctx, day, fetchEndpoint, signal);
  const c = cachedCalendar(root, day, hm);
  if (!c) throw new ServiceError("no_snapshot", "交易日历暂未核对。");
  return c;
}

export async function tradeCalendarView(ctx: ServiceContext, signal: AbortSignal): Promise<TradeCalendarBody> {
  const c = await today(ctx, signal);
  return { day: c.day, fetched_at: new Date(c.fetchedAt).toISOString(), window: calendarWindow(c), trading_dates: c.tradingDates, ...c.facts };
}
registerView({ id: "trade_calendar", label: "交易日历", run: (ctx, _query, signal) => tradeCalendarView(ctx, signal) });

/** 取数器的原样返回,把「按此刻算」的两项换成此刻的(存的是取的那一刻的) */
export function calendarResult(c: CachedCalendar): FetchResult | null {
  if (!c.result) return null;
  const phase = c.facts.session_phase;
  const now: Record<string, string> = { session_phase: phase, reference_quote_day: phase === "pre_open" ? c.facts.previous_trading_day : c.facts.last_trading_day };
  const envelope = c.result.envelope as { evidence?: { field?: string }[]; extra?: Record<string, unknown> };
  return {
    ...c.result, cached: true, fetched_at: new Date(c.fetchedAt).toISOString(),
    envelope: {
      ...envelope,
      evidence: (envelope.evidence ?? []).map((e) => (e.field && Object.hasOwn(now, e.field) ? { ...e, value: now[e.field] } : e)),
      ...(envelope.extra ? { extra: { ...envelope.extra, ...now } } : {}),
    },
  };
}
registerPublishedEndpoint("fetch_trade_calendar", async (ctx, signal) => {
  const r = calendarResult(await today(ctx, signal));
  if (!r) throw new ServiceError("no_snapshot", "交易日历暂未核对。");
  return r;
});

/** 后台每隔这么久看一眼今天那份在不在(在的话只比一下日期) */
const SERVICE_EVERY_MS = 5_000;
export function startTradeCalendar(ctx: ServiceContext, everyMs = SERVICE_EVERY_MS): () => void {
  const root = ctx.dataRoot;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 哪一天的已经确认存成文件了 */
  let saved = "";
  markCalendarPublisher(root, true);
  const loop = async () => {
    const { day } = clockOf(new Date());
    if (saved !== day) {
      const facts = await fetchTodayCalendar(ctx, day, fetchEndpoint, controller.signal).catch(() => null);
      if (facts && publishCalendar(root)) saved = day;
    }
    if (!controller.signal.aborted) { timer = setTimeout(() => void loop(), everyMs); timer.unref(); }
  };
  void loop();
  return () => { controller.abort(); clearTimeout(timer); markCalendarPublisher(root, false); };
}
registerBackgroundService("finance-trade-calendar", (ctx) => startTradeCalendar(ctx), { workerOnly: true });
