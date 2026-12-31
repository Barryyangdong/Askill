import assert from "node:assert/strict";
import { test } from "node:test";
import { CN_CLOSED, cnTradingDaysBetween, isCnTradingDay, likelyTradingDay, nearTradingDay, nextOpenWord } from "../src/finance/cn_trading_days.ts";

test("周末和长假不算持有天数：周五到下周一是 1 个交易日", () => {
  assert.equal(cnTradingDaysBetween("2026-09-04", "2026-09-04"), 0);
  assert.equal(cnTradingDaysBetween("2026-09-04", "2026-09-07"), 1); // 周五 → 周一
  assert.equal(cnTradingDaysBetween("2026-09-07", "2026-09-10"), 3);
  assert.equal(cnTradingDaysBetween("2026-09-30", "2026-10-08"), 1); // 跨国庆
  assert.equal(cnTradingDaysBetween("2026-12-31", "2027-01-04"), 1); // 跨元旦
  assert.equal(cnTradingDaysBetween("2027-02-04", "2027-02-15"), 1); // 跨春节
  // 填错成周末的日期照样能数：周六记的买入，周一卖出是 1 个交易日
  assert.equal(cnTradingDaysBetween("2026-09-05", "2026-09-07"), 1);
});

test("日历没核到的年份、日期不对、先卖后买都不估", () => {
  assert.equal(cnTradingDaysBetween("2009-12-30", "2010-01-05"), null);
  assert.equal(cnTradingDaysBetween("2027-12-30", "2028-01-04"), null);
  assert.equal(cnTradingDaysBetween("2026-09-07", "2026-09-04"), null);
  assert.equal(cnTradingDaysBetween("2026-02-30", "2026-03-02"), null);
  assert.equal(cnTradingDaysBetween("20260904", "2026-09-07"), null);
  assert.equal(isCnTradingDay("2028-01-04"), null);
});

test("下一个、上一个交易日:跳过节假日;安排没公布的年份按工作日估", () => {
  assert.equal(nearTradingDay("2026-12-31", 1), "2027-01-04", "元旦是周五,工作日也休市");
  assert.equal(nearTradingDay("2027-01-01", 1), "2027-01-04");
  assert.equal(nearTradingDay("2027-01-04", -1), "2026-12-31");
  assert.equal(nearTradingDay("2027-02-04", 1), "2027-02-15", "春节");
  assert.equal(nearTradingDay("2026-12-07", -1), "2026-12-04");
  assert.equal(nearTradingDay("2026-12-04", -1), "2026-12-03");
  assert.equal(nearTradingDay("2027-12-31", 1), "2028-01-03", "2028 年的安排还没公布:下一个工作日");
  assert.deepEqual(["2027-01-01", "2027-01-04", "2028-01-01", "2028-01-03"].map(likelyTradingDay), [false, true, false, true]);
});

test("往后看的那一天怎么说：第二天开市写明天，周末和节前写下周一，下周一也休市的写下个交易日", () => {
  const cases: [string, string][] = [
    ["2026-12-30", "明天"], ["2026-12-31", "下周一"], ["2027-01-01", "下周一"], ["2027-01-03", "明天"], // 元旦是周五
    ["2026-12-25", "下周一"], ["2026-12-26", "下周一"], ["2026-12-27", "明天"], // 平常的周末：周日说的明天就是周一
    ["2027-02-04", "下个交易日"], ["2027-02-14", "明天"], // 春节，下周一也不开市
    ["2027-09-14", "下个交易日"], // 中秋只休周三一天：下一次开市是周四
    ["2028-03-03", "下周一"], ["2028-03-06", "明天"], // 安排没公布的年份按周末算
  ];
  for (const [day, want] of cases) assert.equal(nextOpenWord(day), want, day);
  assert.equal(nextOpenWord(""), "明天");
});

test("每年的交易日数和上证指数日线对得上", () => {
  // 上证指数每年有日线的天数（核于 2026-12-25）
  const bars: Record<string, number> = {
    2010: 242, 2011: 244, 2012: 243, 2013: 238, 2014: 245, 2015: 244, 2016: 244, 2017: 244,
    2018: 243, 2019: 244, 2020: 243, 2021: 243, 2022: 242, 2023: 242, 2024: 242, 2025: 243,
  };
  for (const [year, n] of Object.entries(bars)) {
    // 每年 1 月 1 日都休市，从它数到年底就是全年的交易日数
    assert.equal(cnTradingDaysBetween(`${year}-01-01`, `${year}-12-31`), n, year);
  }
  assert.equal(cnTradingDaysBetween("2026-01-01", "2026-12-24"), 237);
});

test("休市表只列工作日，每一天都是真实日期且从早到晚", () => {
  for (const [year, row] of Object.entries(CN_CLOSED)) {
    const days = row.split(" ");
    assert.deepEqual([...days].sort(), days, year);
    assert.equal(new Set(days).size, days.length, year);
    for (const d of days) {
      const iso = `${year}-${d.slice(0, 2)}-${d.slice(2)}`;
      const at = new Date(`${iso}T00:00:00Z`);
      assert.equal(at.toISOString().slice(0, 10), iso, iso);
      assert.ok(at.getUTCDay() !== 0 && at.getUTCDay() !== 6, `${iso} 是周末，不用列`);
      assert.equal(isCnTradingDay(iso), false);
    }
  }
  assert.equal(isCnTradingDay("2026-12-25"), true);
  assert.equal(isCnTradingDay("2026-12-26"), false);
});
