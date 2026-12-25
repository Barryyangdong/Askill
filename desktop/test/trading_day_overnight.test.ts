import assert from "node:assert/strict";
import test from "node:test";

import { calendarRetryDelay, effectiveCalendar, loadTradingCalendar, refreshCalendarIfStale, resetCalendarGate, useTradingDayStore } from "../src/verticals/finance/lib/tradingDay.ts";
import { accessRegained } from "../src/verticals/finance/lib/accessGate.ts";
import { beijingToday, sessionPhaseNow } from "../src/verticals/finance/lib/tradingCalendar.ts";

const viewOf = (dates: string[]) => ({ day: dates.at(-1), trading_dates: dates, last_trading_day: dates.at(-1), session_phase: "pre_open" });

test("页面开过夜：北京日期变了就重取交易日历，今天不会被当成休市", async () => {
  const calls: string[] = [];
  let dates = ["2026-11-26", "2026-11-27"];
  const fetchCalendar = async () => { calls.push(dates.at(-1)!); return viewOf(dates); };
  useTradingDayStore.setState({ calendarState: "idle", calendarDay: null });

  await loadTradingCalendar({ today: "2026-11-27", fetchCalendar });
  assert.equal(calls.length, 1);
  assert.equal(useTradingDayStore.getState().calendarDay, "2026-11-27");
  // 同一天不再取
  await loadTradingCalendar({ today: "2026-11-27", fetchCalendar });
  assert.equal(refreshCalendarIfStale({ today: "2026-11-27", fetchCalendar }), null);
  assert.equal(calls.length, 1);

  // 过了零点，第二个交易日早上 09:40：没重取前「今天」被判成休市
  const nextMorning = new Date("2026-11-30T09:40:00+08:00");
  assert.equal(sessionPhaseNow(effectiveCalendar(useTradingDayStore.getState()), nextMorning), "non_trading_day");
  dates = [...dates, "2026-11-30"];
  const p = refreshCalendarIfStale({ today: "2026-11-30", fetchCalendar });
  assert.ok(p, "日子变了要发起重取");
  await p;
  assert.equal(calls.length, 2);
  const st = useTradingDayStore.getState();
  assert.equal(st.calendarDay, "2026-11-30");
  assert.equal(st.calendar.latest, "2026-11-30");
  assert.equal(sessionPhaseNow(effectiveCalendar(st), nextMorning), "trading");

  // 直接调 loadTradingCalendar 也一样：ready 但不是今天取的，视同没有缓存
  useTradingDayStore.setState({ calendarDay: "2026-11-27" });
  await loadTradingCalendar({ today: "2026-11-30", fetchCalendar });
  assert.equal(calls.length, 3);
});

test("取到的日历窗口接进本机历史：第二天打开时核对范围往前延，没有多发请求", async () => {
  const store = new Map<string, string>();
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true, writable: true });
  try {
    const calls: string[] = [];
    const env = (from: string, dates: string[]) => ({ window: [from, dates.at(-1)], trading_dates: dates, last_trading_day: dates.at(-1) });
    let next = env("2026-10-28", ["2026-10-29", "2026-11-27"]);
    const fetchCalendar = async () => { calls.push("fetch"); return next; };
    useTradingDayStore.setState({ calendarState: "idle", calendarDay: null });
    await loadTradingCalendar({ today: "2026-11-27", fetchCalendar });
    next = env("2026-10-31", ["2026-11-27", "2026-11-30"]);
    await loadTradingCalendar({ today: "2026-11-30", fetchCalendar });
    const cal = useTradingDayStore.getState().calendar;
    assert.equal(calls.length, 2, "每天还是只取一次");
    assert.equal(cal.verifiedFrom, "2026-10-28", "前一天的窗口接上了");
    assert.deepEqual(cal.tradingDates, ["2026-10-29", "2026-11-27", "2026-11-30"]);
    assert.ok(store.has("askill-trade-calendar-history"));
  } finally {
    if (had) Object.defineProperty(globalThis, "localStorage", had); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

const DAY = "2026-12-24", T0 = Date.parse("2026-12-24T10:00:00+08:00");
/** 当作刚打开页面，什么都没取过 */
function fresh() { resetCalendarGate(); useTradingDayStore.setState({ calendarState: "idle", calendarDay: null, calendarError: null }); }

test("第一次就没取到：隔一阵自己再试、越隔越久；没到时候时定时器和各处挂载都不发", async () => {
  fresh();
  let calls = 0, up = false;
  const fetchCalendar = async () => { calls += 1; if (!up) throw new Error("连接断开"); return viewOf([DAY]); };
  const at = (ms: number) => ({ today: DAY, now: T0 + ms, hidden: false, fetchCalendar });
  await loadTradingCalendar(at(0));
  assert.equal(useTradingDayStore.getState().calendarState, "failed");
  assert.equal(refreshCalendarIfStale(at(29_000)), null);
  await loadTradingCalendar(at(29_000));
  assert.equal(calls, 1, "还没到重试的时候：别处挂上来要也不发");
  await refreshCalendarIfStale(at(30_000));
  assert.equal(calls, 2);
  assert.equal(refreshCalendarIfStale(at(60_000)), null, "第二次隔得更久");
  up = true;
  await refreshCalendarIfStale(at(90_000));
  assert.equal(calls, 3);
  assert.equal(useTradingDayStore.getState().calendarState, "ready");
  assert.deepEqual([1, 2, 3, 6, 40].map(calendarRetryDelay), [30_000, 60_000, 120_000, 900_000, 900_000]);
});

test("标签页藏着：定时器不发，露出来再取", async () => {
  fresh();
  let calls = 0;
  const fetchCalendar = async () => { calls += 1; return viewOf([DAY]); };
  assert.equal(refreshCalendarIfStale({ today: DAY, now: T0, hidden: true, fetchCalendar }), null);
  assert.equal(calls, 0);
  await refreshCalendarIfStale({ today: DAY, now: T0, hidden: false, fetchCalendar });
  assert.equal(calls, 1);
});

test("被拒了（403、401）就停：过多久都不再问，权限回来再取一次", async () => {
  for (const status of [403, 401]) {
    fresh();
    let calls = 0, denied = true;
    const fetchCalendar = async () => { calls += 1; if (denied) throw Object.assign(new Error("访问口令已经换了"), { status }); return viewOf([beijingToday()]); };
    await loadTradingCalendar({ today: DAY, now: T0, fetchCalendar });
    for (const h of [1, 24, 72]) assert.equal(refreshCalendarIfStale({ today: DAY, now: T0 + h * 3_600_000, hidden: false, fetchCalendar }), null);
    await loadTradingCalendar({ today: DAY, now: T0 + 72 * 3_600_000, fetchCalendar });
    assert.equal(calls, 1);
    denied = false;
    accessRegained();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(calls, 2);
    assert.equal(useTradingDayStore.getState().calendarState, "ready");
  }
  fresh();
});

test("本机的钟快几秒先过零点：拿到的还是昨天那份，不当成今天的，过一会儿再取", async () => {
  fresh();
  let calls = 0, dates = ["2026-12-23"];
  const fetchCalendar = async () => { calls += 1; return viewOf(dates); };
  await loadTradingCalendar({ today: DAY, now: T0, fetchCalendar });
  assert.equal(useTradingDayStore.getState().calendarDay, "2026-12-23");
  assert.equal(refreshCalendarIfStale({ today: DAY, now: T0 + 5_000, hidden: false, fetchCalendar }), null);
  dates = ["2026-12-23", DAY];
  await refreshCalendarIfStale({ today: DAY, now: T0 + 30_000, hidden: false, fetchCalendar });
  assert.equal(calls, 2);
  assert.equal(useTradingDayStore.getState().calendarDay, DAY);
  fresh();
});
