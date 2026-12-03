import assert from "node:assert/strict";
import test from "node:test";

import { effectiveCalendar, loadTradingCalendar, refreshCalendarIfStale, useTradingDayStore } from "../src/verticals/finance/lib/tradingDay.ts";
import { sessionPhaseNow } from "../src/verticals/finance/lib/tradingCalendar.ts";

const envOf = (dates: string[]) => ({ envelope: { extra: { trading_dates: dates, last_trading_day: dates.at(-1), session_phase: "pre_open" } } });

test("页面开过夜：北京日期变了就重取交易日历，今天不会被当成休市", async () => {
  const calls: string[] = [];
  let dates = ["2026-11-26", "2026-11-27"];
  const fetchCalendar = async () => { calls.push(dates.at(-1)!); return envOf(dates); };
  useTradingDayStore.setState({ calendarState: "idle", calendarDay: null });

  await loadTradingCalendar(false, { today: "2026-11-27", fetchCalendar });
  assert.equal(calls.length, 1);
  assert.equal(useTradingDayStore.getState().calendarDay, "2026-11-27");
  // 同一天不再取
  await loadTradingCalendar(false, { today: "2026-11-27", fetchCalendar });
  assert.equal(refreshCalendarIfStale("2026-11-27", { fetchCalendar }), null);
  assert.equal(calls.length, 1);

  // 过了零点，第二个交易日早上 09:40：没重取前「今天」被判成休市
  const nextMorning = new Date("2026-11-30T09:40:00+08:00");
  assert.equal(sessionPhaseNow(effectiveCalendar(useTradingDayStore.getState()), nextMorning), "non_trading_day");
  dates = [...dates, "2026-11-30"];
  const p = refreshCalendarIfStale("2026-11-30", { fetchCalendar });
  assert.ok(p, "日子变了要发起重取");
  await p;
  assert.equal(calls.length, 2);
  const st = useTradingDayStore.getState();
  assert.equal(st.calendarDay, "2026-11-30");
  assert.equal(st.calendar.latest, "2026-11-30");
  assert.equal(sessionPhaseNow(effectiveCalendar(st), nextMorning), "trading");

  // 直接调 loadTradingCalendar 也一样：ready 但不是今天取的，视同没有缓存
  useTradingDayStore.setState({ calendarDay: "2026-11-27" });
  await loadTradingCalendar(false, { today: "2026-11-30", fetchCalendar });
  assert.equal(calls.length, 3);
});

test("取到的日历窗口接进本机历史：第二天打开时核对范围往前延，没有多发请求", async () => {
  const store = new Map<string, string>();
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true, writable: true });
  try {
    const calls: string[] = [];
    const env = (from: string, dates: string[]) => ({ envelope: { extra: { window: [from, dates.at(-1)], trading_dates: dates, last_trading_day: dates.at(-1) } } });
    let next = env("2026-10-28", ["2026-10-29", "2026-11-27"]);
    const fetchCalendar = async () => { calls.push("fetch"); return next; };
    useTradingDayStore.setState({ calendarState: "idle", calendarDay: null });
    await loadTradingCalendar(false, { today: "2026-11-27", fetchCalendar });
    next = env("2026-10-31", ["2026-11-27", "2026-11-30"]);
    await loadTradingCalendar(false, { today: "2026-11-30", fetchCalendar });
    const cal = useTradingDayStore.getState().calendar;
    assert.equal(calls.length, 2, "每天还是只取一次");
    assert.equal(cal.verifiedFrom, "2026-10-28", "前一天的窗口接上了");
    assert.deepEqual(cal.tradingDates, ["2026-10-29", "2026-11-27", "2026-11-30"]);
    assert.ok(store.has("askill-trade-calendar-history"));
  } finally {
    if (had) Object.defineProperty(globalThis, "localStorage", had); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
