import assert from "node:assert/strict";
import test from "node:test";

import {
  calendarFromEnvelope, dayLabel, dayStatus, defaultMode, monthGrid, sessionPhaseNow, snapToTradingDay, stepTradingDay, type CalendarFacts,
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
  assert.deepEqual(facts, { tradingDates: ["2026-11-25", "2026-11-27"], latest: "2026-11-27", phase: "post_close" });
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
