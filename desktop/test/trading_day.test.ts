import assert from "node:assert/strict";
import test from "node:test";

import {
  calendarFromEnvelope, calendarNote, dayLabel, dayStatus, mergeCalendarHistory, HISTORY_MAX_DAYS, defaultMode, monthGrid, sessionPhaseNow, snapToTradingDay, stepTradingDay, type CalendarFacts,
} from "../src/verticals/finance/lib/tradingCalendar.ts";
import { parseDayQuery } from "../src/verticals/finance/lib/commandItems.ts";

// 2026-11：11-26（周四）假设休市，窗口从 11-02 开始
const dates = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13",
  "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27"];
const cal: CalendarFacts = { tradingDates: dates, latest: "2026-11-27", phase: "post_close" };

test("交易日步进：跳过周末和休市日，晚于最近交易日走不动", () => {
  assert.equal(stepTradingDay("2026-11-24", -1, cal), "2026-11-23");
  assert.equal(stepTradingDay("2026-11-23", -1, cal), "2026-11-20", "周一往前跳过周末");
  assert.equal(stepTradingDay("2026-11-25", 1, cal), "2026-11-27", "跳过休市的 11-26");
  assert.equal(stepTradingDay("2026-11-27", 1, cal), null, "最近交易日之后没有了");
  assert.equal(stepTradingDay("2026-11-21", 1, cal), "2026-11-23", "从周六往后落到周一");
});

test("窗口之前按工作日估计（没核对），不硬编码节假日", () => {
  assert.equal(dayStatus("2026-10-30", cal), "assumed");
  assert.equal(dayStatus("2026-11-01", cal), "weekend");
  assert.equal(dayStatus("2026-11-26", cal), "closed");
  assert.equal(dayStatus("2026-11-30", cal), "future");
  assert.equal(stepTradingDay("2026-11-02", -1, cal), "2026-10-30", "窗口外往前：跳过周末，落到周五");
});

test("选到休市日 / 周末 / 未来：落到不晚于它的最近交易日", () => {
  assert.equal(snapToTradingDay("2026-11-26", cal), "2026-11-25");
  assert.equal(snapToTradingDay("2026-11-22", cal), "2026-11-20");
  assert.equal(snapToTradingDay("2026-12-03", cal), "2026-11-27");
  assert.equal(snapToTradingDay("2026-11-24", cal), "2026-11-24");
});

test("月历：周一开头 6×7，休市灰、未来灰", () => {
  const g = monthGrid(2026, 11, cal);
  assert.equal(g.length, 42);
  assert.equal(g[0]!.day, "2026-10-26", "11-01 是周日，前面补到周一 10-26");
  assert.equal(g.find((c) => c.day === "2026-11-26")!.status, "closed");
  assert.equal(g.find((c) => c.day === "2026-11-30")!.status, "future");
  assert.equal(g.filter((c) => c.inMonth).length, 30);
  assert.equal(dayLabel("2026-11-24"), "11-24 周二");
});

test("默认时态：交易时段里看最新那天是盘中，其余收盘；时段按北京时间现算", () => {
  const today: CalendarFacts = { tradingDates: [...dates.slice(0, -1), "2026-11-30"], latest: "2026-11-30", phase: "pre_open" };
  const at = (hm: string) => new Date(`2026-11-30T${hm}:00+08:00`);
  assert.equal(sessionPhaseNow(today, at("09:00")), "pre_open");
  assert.equal(sessionPhaseNow(today, at("10:30")), "trading");
  assert.equal(sessionPhaseNow(today, at("15:30")), "post_close");
  assert.equal(defaultMode("2026-11-30", today, at("10:30")), "intraday");
  assert.equal(defaultMode("2026-11-27", today, at("10:30")), "close", "看前一天就是收盘");
  assert.equal(defaultMode("2026-11-30", today, at("16:00")), "close");
  assert.equal(sessionPhaseNow(cal, at("10:30")), "non_trading_day", "日历说今天不是最新交易日");
});

test("从取数信封读日历；读不出返回 null", () => {
  const facts = calendarFromEnvelope({ extra: { trading_dates: ["2026-11-27", "bad", "2026-11-25"], last_trading_day: "2026-11-27", session_phase: "post_close" } });
  assert.deepEqual(facts, { tradingDates: ["2026-11-25", "2026-11-27"], latest: "2026-11-27", phase: "post_close", verifiedFrom: null });
  // 写了窗口：窗口起点起每一天都核对过（起点是周末、休市日也算）
  const windowed = calendarFromEnvelope({ extra: { window: ["2026-10-28", "2026-11-27"], trading_dates: ["2026-11-25", "2026-11-27"], last_trading_day: "2026-11-27" } });
  assert.equal(windowed?.verifiedFrom, "2026-10-28");
  assert.equal(dayStatus("2026-10-30", windowed!), "closed", "窗口里没列出的工作日是休市，不再是估计");
  assert.equal(calendarFromEnvelope({ extra: { window: ["bad"], trading_dates: ["2026-11-27"] } })?.verifiedFrom, null);
  assert.equal(calendarFromEnvelope({ extra: {} }), null);
  assert.equal(calendarFromEnvelope(null), null);
});

test("命令面板里敲日期直接跳：1120 / 11-20 / 2026-11-20；跨年取不晚于今天的那年", () => {
  assert.equal(parseDayQuery("1120", "2026-11-30"), "2026-11-20");
  assert.equal(parseDayQuery("11-20", "2026-11-30"), "2026-11-20");
  assert.equal(parseDayQuery("2026-11-20", "2026-11-30"), "2026-11-20");
  assert.equal(parseDayQuery("1231", "2026-11-30"), "2025-12-31");
  assert.equal(parseDayQuery("6005", "2026-11-30"), null, "代码前缀不是日期");
  assert.equal(parseDayQuery("0230", "2026-11-30"), null, "2 月没有 30 号");
  assert.equal(parseDayQuery("20261201", "2026-11-30"), null, "未来不行");
});

test("交易日条改日子：地址只动 date / mode，换日子就退出提醒上下文", async () => {
  // tradingDay.ts 依赖 react-router / zustand：只取纯函数
  const { paramsForTradingDay, tradingDayPath } = await import("../src/verticals/finance/lib/tradingDay.ts");
  const prev = new URLSearchParams("date=2026-11-16&reminder=close&reminderDay=2026-11-17&sampleDate=2026-11-10&keep=1");
  const next = paramsForTradingDay(prev, "2026-11-13", null, true);
  assert.equal(next.get("date"), "2026-11-13");
  assert.equal(next.get("reminder"), null);
  assert.equal(next.get("reminderDay"), null);
  assert.equal(next.get("sampleDate"), null);
  assert.equal(next.get("keep"), "1");
  const latest = paramsForTradingDay(prev, null, "intraday", false);
  assert.equal(latest.get("date"), null, "回到最新：地址里不写日子");
  assert.equal(latest.get("mode"), "intraday");
  assert.equal(latest.get("reminder"), "close", "只换时态不动提醒上下文");
  for (const p of ["/shortline", "/shortline/themes", "/watch", "/watch/intraday"]) assert.ok(tradingDayPath(p), p);
  for (const p of ["/player-analysis", "/backtest", "/distillation", "/settings"]) assert.ok(!tradingDayPath(p), `${p} 的 date / mode 是别的意思`);
});

test("统一口径：盘中的最新是今天，收盘默认看最近一个已收盘的交易日", async () => {
  const { latestClosedDay, latestForMode, calendarForMode } = await import("../src/verticals/finance/lib/tradingCalendar.ts");
  const today: CalendarFacts = { tradingDates: [...dates.slice(0, -1), "2026-11-27", "2026-11-30"], latest: "2026-11-30", phase: "trading" };
  const at = (hm: string, d = "2026-11-30") => new Date(`${d}T${hm}:00+08:00`);
  // 交易日盘前 / 盘中：收盘口径是上一交易日（跳过周末）
  assert.equal(latestClosedDay(today, at("09:00")), "2026-11-27");
  assert.equal(latestClosedDay(today, at("14:59")), "2026-11-27");
  assert.equal(latestForMode("intraday", today, at("10:30")), "2026-11-30");
  assert.equal(latestForMode("close", today, at("10:30")), "2026-11-27");
  // 15:00 之后今天就收盘了
  assert.equal(latestClosedDay(today, at("15:00")), "2026-11-30");
  assert.equal(latestForMode("close", today, at("16:00")), "2026-11-30");
  // 休市日（周末）：两个口径都是最近交易日
  const weekend: CalendarFacts = { ...today, latest: "2026-11-27", tradingDates: today.tradingDates.slice(0, -1) };
  assert.equal(latestForMode("intraday", weekend, at("10:30", "2026-11-29")), "2026-11-27");
  assert.equal(latestForMode("close", weekend, at("10:30", "2026-11-29")), "2026-11-27");
  // 收盘时态下，没收盘的今天在日历上算「还没到」
  assert.equal(dayStatus("2026-11-30", calendarForMode("close", today, at("10:30"))), "future");
  assert.equal(calendarForMode("intraday", today, at("10:30")), today);
  // 盘前也算盘中：今天还没有收盘数据
  assert.equal(defaultMode("2026-11-30", today, at("09:10")), "intraday");
});

test("全局交易日：时态、最新和钉住的日子按口径算", async () => {
  const { computeTradingDay } = await import("../src/verticals/finance/lib/tradingDay.ts");
  const calendar: CalendarFacts = { tradingDates: [...dates, "2026-11-30"], latest: "2026-11-30", phase: "trading" };
  const base = { picked: null, pickedMode: null, calendar, calendarState: "ready" as const };
  const at = (hm: string) => new Date(`2026-11-30T${hm}:00+08:00`);
  // 盘中时段、什么都没选：盘中 · 今天
  let s = computeTradingDay(base, at("10:30"));
  assert.deepEqual([s.mode, s.date, s.latest, s.isLatest, s.pinned], ["intraday", "2026-11-30", "2026-11-30", true, false]);
  // 盘中时段切到收盘：最近已收盘的 11-27，往后走不到今天
  s = computeTradingDay({ ...base, pickedMode: "close" }, at("10:30"));
  assert.deepEqual([s.mode, s.date, s.isLatest], ["close", "2026-11-27", true]);
  assert.equal(stepTradingDay(s.date, 1, s.navCalendar), null);
  // 收盘时态钉了今天（盘中时段）：落到最近已收盘那天
  s = computeTradingDay({ ...base, picked: "2026-11-30", pickedMode: "close" }, at("10:30"));
  assert.equal(s.date, "2026-11-27");
  // 收盘后：默认就是收盘 · 今天
  s = computeTradingDay(base, at("16:00"));
  assert.deepEqual([s.mode, s.date, s.isLatest], ["close", "2026-11-30", true]);
  // 钉了更早的一天（旧链接 ?date=）：收盘时态，没钉时态时还能一路走回今天
  s = computeTradingDay({ ...base, picked: "2026-11-20" }, at("10:30"));
  assert.deepEqual([s.mode, s.date, s.pinned], ["close", "2026-11-20", true]);
  assert.equal(stepTradingDay("2026-11-27", 1, s.navCalendar), "2026-11-30");
  // 日历没取到：兜底按工作日估计（不报错）
  s = computeTradingDay({ ...base, calendar: { tradingDates: [], latest: null, phase: null }, calendarState: "failed" }, at("10:30"));
  assert.equal(s.verified, false);
  assert.match(s.date, /^\d{4}-\d{2}-\d{2}$/);
});

test("今日页按全局交易日决定看实时台还是回看时点快照", async () => {
  const { watchView } = await import("../src/verticals/finance/lib/tradingDay.ts");
  const calendar: CalendarFacts = { tradingDates: [...dates, "2026-11-30"], latest: "2026-11-30", phase: "trading" };
  const at = (hm: string) => new Date(`2026-11-30T${hm}:00+08:00`);
  assert.deepEqual(watchView({ date: "2026-11-30", mode: "intraday", pinned: false, calendar }, at("10:30")), { date: null, stage: undefined });
  assert.deepEqual(watchView({ date: "2026-11-27", mode: "close", pinned: false, calendar }, at("10:30")), { date: "2026-11-27" }, "盘中时段切收盘：回看上一交易日");
  assert.deepEqual(watchView({ date: "2026-11-30", mode: "close", pinned: false, calendar }, at("16:00")), { date: null, stage: "closed" });
  assert.deepEqual(watchView({ date: "2026-11-30", mode: "intraday", pinned: false, calendar }, at("16:00")), { date: null, stage: "live" }, "收盘后明确切到盘中");
  assert.deepEqual(watchView({ date: "2026-11-20", mode: "close", pinned: true, calendar }, at("10:30")), { date: "2026-11-20" });
  const weekend: CalendarFacts = { tradingDates: dates, latest: "2026-11-27", phase: "non_trading_day" };
  assert.deepEqual(watchView({ date: "2026-11-27", mode: "close", pinned: false, calendar: weekend }, new Date("2026-11-29T10:00:00+08:00")), { date: null, stage: "closed" }, "休市日跟着最新：看实时台的收盘后视图");
});

test("每天的 30 天窗口在本机接成一段已核对历史：相接就延长，断开不补，重叠以新取到的为准", () => {
  const win = (from: string, latest: string, tradingDates: string[]): CalendarFacts => ({ tradingDates, latest, phase: null, verifiedFrom: from });
  // 第一次：只有这次的窗口
  const first = mergeCalendarHistory(win("2026-10-01", "2026-10-30", ["2026-10-09", "2026-10-30"]), null);
  assert.deepEqual(first.history, { from: "2026-10-01", to: "2026-10-30", dates: ["2026-10-09", "2026-10-30"] });
  // 隔一个月再取（窗口 11-01 起，和上次相接）：接成 10-01 起的一段
  const second = mergeCalendarHistory(win("2026-10-31", "2026-11-30", ["2026-11-02", "2026-11-30"]), first.history);
  assert.equal(second.facts.verifiedFrom, "2026-10-01");
  assert.deepEqual(second.facts.tradingDates, ["2026-10-09", "2026-10-30", "2026-11-02", "2026-11-30"]);
  assert.equal(dayStatus("2026-10-08", second.facts), "closed", "接上的老窗口里没列出的工作日 = 休市");
  assert.equal(dayStatus("2026-09-30", second.facts), "assumed", "核对范围之前照旧按工作日估计");
  // 重叠：以新取到的为准（老历史里 11-27 是交易日，新窗口说休市）
  const stale = { from: "2026-11-01", to: "2026-11-27", dates: ["2026-11-26", "2026-11-27"] };
  const fresh = mergeCalendarHistory(win("2026-11-10", "2026-12-03", ["2026-11-26", "2026-12-03"]), stale);
  assert.deepEqual([fresh.facts.verifiedFrom, fresh.facts.tradingDates], ["2026-11-01", ["2026-11-26", "2026-12-03"]]);
  // 断开（中间有一个多月没打开）：断口没核对过，只留这次的窗口
  const gap = mergeCalendarHistory(win("2027-01-05", "2027-02-04", ["2027-02-04"]), first.history);
  assert.deepEqual([gap.facts.verifiedFrom, gap.history?.from], ["2027-01-05", "2027-01-05"]);
  // 返回没写窗口起点：不合并、不改历史
  const legacy = mergeCalendarHistory({ tradingDates: ["2026-12-03"], latest: "2026-12-03", phase: null }, first.history);
  assert.equal(legacy.history, first.history);
  assert.equal(legacy.facts.verifiedFrom, undefined);
  // 最多留三年
  const old = { from: "2020-01-01", to: "2026-11-30", dates: ["2020-01-02", "2026-11-30"] };
  const capped = mergeCalendarHistory(win("2026-11-03", "2026-12-03", ["2026-12-03"]), old);
  assert.ok(capped.facts.verifiedFrom! > "2023-11-01" && !capped.facts.tradingDates.includes("2020-01-02"));
  assert.ok(HISTORY_MAX_DAYS >= 365 * 3);
});

test("交易日条如实说核对范围：没取到全部估计；取到了写明从哪天起核对过", () => {
  assert.match(calendarNote(false, cal).title, /全部按工作日估计/);
  const note = calendarNote(true, { ...cal, verifiedFrom: "2026-10-28" });
  assert.match(note.title, /2026-10-28 起已核对，之前按工作日估计/);
  assert.match(note.footer, /2026-10-28 之前未核对/);
  assert.match(calendarNote(true, cal).footer, /2026-11-02 之前未核对/, "老返回没写窗口：按第一个交易日算");
});

test("复盘和盯盘各记各的日子：复盘选的那天不带进盯盘，回到复盘接着看那天", async () => {
  const { switchScope, tradingDayScope } = await import("../src/verticals/finance/lib/tradingDay.ts");
  assert.equal(tradingDayScope("/watch"), "watch");
  assert.equal(tradingDayScope("/shortline/themes"), "review");
  assert.equal(tradingDayScope("/settings"), null);
  const reviewPick = { picked: "2026-12-08", pickedMode: "close" as const };
  // 复盘看 12-08 → 进盯盘:看今天
  const toWatch = switchScope("review", "watch", reviewPick, {});
  assert.deepEqual(toWatch.pick, { picked: null, pickedMode: null });
  // 盯盘里回放了 12-01,再回复盘:还是复盘里选的 12-08
  const back = switchScope("watch", "review", { picked: "2026-12-01", pickedMode: null }, toWatch.memory);
  assert.deepEqual(back.pick, reviewPick);
  // 下次再进盯盘:又是今天,不是上次回放的那天
  assert.deepEqual(switchScope("review", "watch", back.pick, back.memory).pick, { picked: null, pickedMode: null });
  // 同一范围里翻页不动
  assert.deepEqual(switchScope("review", "review", reviewPick, {}).pick, reviewPick);
  // 第一次打开就是复盘:没记过,跟着最新
  assert.deepEqual(switchScope(null, "review", { picked: null, pickedMode: null }, {}).pick, { picked: null, pickedMode: null });
});
