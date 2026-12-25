import assert from "node:assert/strict";
import test from "node:test";
import { breadthLabelOf, conclusionParts, conclusionText, trendOf } from "../src/verticals/finance/review/conclusion.ts";
import { funnelText, promotionFunnel } from "../src/verticals/finance/review/funnel.ts";
import { columnLeaders, heatAlpha, heatInk, heatLevel } from "../src/verticals/finance/shortline/rotationHeat.ts";

test("结论行：按规则拼，箭头只在变化超过阈值时出现，炸板率变低算转热", () => {
  const input = {
    breadthLabel: "普涨", limitUp: 146, limitUpPrev: 28, highest: 5,
    promotion12: 0.32, promotion12Prev: 0.21, brokenRate: 0.14, brokenRatePrev: 0.31,
  };
  assert.equal(conclusionText(input), "普涨 · 涨停 146 ↑ · 最高 5 板 · 1进2 32% ↑ · 炸板率 14.0% ↓");
  const parts = conclusionParts(input);
  assert.deepEqual(parts.map(p => p.hotter), [null, true, null, true, true], "炸板率下降 = 转热");
  // 变化不到阈值：不标箭头
  assert.equal(conclusionText({ ...input, limitUpPrev: 140, promotion12Prev: 0.3, brokenRatePrev: 0.16 }),
    "普涨 · 涨停 146 · 最高 5 板 · 1进2 32% · 炸板率 14.0%");
  // 炸板率上升 = 转冷
  const worse = conclusionParts({ brokenRate: 0.4, brokenRatePrev: 0.2 });
  assert.deepEqual(worse.map(p => [p.trend, p.hotter]), [["up", false]]);
  assert.equal(conclusionText({ brokenRate: 0.271 }), "炸板率 27.1%", "一位小数，和指标带同一个写法");
});

test("结论行：缺数整段省略，不用 0 顶上；没有标签时按上涨占比现算", () => {
  assert.deepEqual(conclusionParts({}), []);
  assert.equal(conclusionText({ upShare: 0.5, limitUp: null, highest: 3 }), "中性 · 最高 3 板");
  assert.equal(conclusionText({ upShare: 0.25, promotion12: 0.1 }), "冰点 · 1进2 10%", "前一日缺数不标箭头");
  assert.deepEqual([0.29, 0.3, 0.45, 0.55, 0.7, null].map(breadthLabelOf), ["冰点", "偏弱", "中性", "偏强", "普涨", null]);
  assert.equal(trendOf(0.3, null, 0.05), null);
  assert.equal(trendOf(0.35, 0.3, 0.05), "up", "正好到阈值算变化");
  assert.equal(trendOf(Number.NaN, 0.3, 0.05), null);
});

test("晋级漏斗：首板没有晋级率，各级用后端的 promoted / base，中间断层补 0，昨天没取到写 null", () => {
  const steps = promotionFunnel([
    { boards: 5, stocks: [1], base: 2, promoted: 1, rate: 0.5 },
    { boards: 1, stocks: Array(120).fill(0) },
    { boards: 2, stocks: Array(24).fill(0), base: 100, promoted: 20, rate: 0.2 },
    { boards: 4, stocks: [1, 2], base: 4, promoted: 2, rate: null },
  ]);
  assert.deepEqual(steps.map(s => [s.label, s.count, s.rate]), [
    ["首板", 120, null], ["2板", 24, 0.2], ["3板", 0, null], ["4板", 2, 0.5], ["5板", 1, 0.5],
  ]);
  assert.equal(steps[0]!.width, 1);
  assert.equal(steps[2]!.width, 0, "今天没有的层不画条");
  assert.ok(steps[4]!.width > 0.04 && steps[4]!.width < 0.2, "开方压缩：1 只也看得见");
  assert.equal(funnelText(steps.slice(0, 2)), "首板 120 → 2板 24（1进2 20%）");
  const noPrev = promotionFunnel([{ boards: 1, stocks: [1] }, { boards: 2, stocks: [1], base: null, promoted: null, rate: null }]);
  assert.equal(noPrev[1]!.rate, null, "昨天池子没取到：不写 0");
  assert.deepEqual(promotionFunnel(null), []);
});

test("晋级漏斗：高位层数超过上限时合并成「N板+」", () => {
  const levels = [1, 2, 3, 4, 5, 6, 7, 9].map(boards => ({ boards, stocks: [1], base: 2, promoted: 1, rate: 0.5 }));
  const steps = promotionFunnel(levels, 6);
  assert.equal(steps.length, 6);
  assert.equal(steps.at(-1)!.label, "6板+");
  assert.equal(steps.at(-1)!.count, 3, "6、7、9 板各 1 只，8 板补 0");
});

test("矩阵色阶：按开方分 5 档；0 和缺数不上色；深两档白字", () => {
  assert.deepEqual([null, undefined, 0, -1, Number.NaN].map(v => heatLevel(v as number, 39)), [0, 0, 0, 0, 0]);
  assert.deepEqual([1, 2, 5, 8, 15, 24, 39].map(v => heatLevel(v, 39)), [1, 2, 2, 3, 4, 4, 5]);
  assert.equal(heatLevel(3, 3), 5, "窗口最大值就是最深一档");
  assert.equal(heatLevel(50, 39), 5, "超过最大值按最深");
  assert.equal(heatLevel(1, 0), 5, "最大值缺失时按 1 算");
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(heatAlpha), [0, 0.16, 0.3, 0.46, 0.64, 0.88]);
  assert.deepEqual([1, 3, 4, 5].map(heatInk), ["body", "body", "light", "light"]);
});

test("矩阵当日最高格：并列都描边，全 0 时没有", () => {
  const rows = [{ tag: "甲", values: [1, 39] }, { tag: "乙", values: [1, 8] }, { tag: "丙", values: [null, 39] }];
  assert.deepEqual([...columnLeaders(rows, 1)], ["甲", "丙"]);
  assert.deepEqual([...columnLeaders(rows, 0)], ["甲", "乙"]);
  assert.equal(columnLeaders([{ tag: "甲", values: [0] }], 0).size, 0);
});

test("后端原始异常收成一句原因摘要，原文另放详情", async () => {
  const { errorSummary, needsDetail } = await import("../src/verticals/finance/shortline/errorSummary.ts");
  const raw = "HTTPSConnectionPool(host='www.szse.cn', port=443): Max retries exceeded with url: /api/report (Caused by ProxyError('Unable to connect to proxy', OSError))";
  assert.equal(errorSummary(raw), "连不上数据源 www.szse.cn");
  assert.equal(needsDetail(raw, errorSummary(raw)), true);
  assert.equal(errorSummary("ReadTimeout: 同花顺 timeout after 10s"), "数据源响应超时");
  assert.equal(errorSummary("DataNotAvailable: 2026-10-04 不是交易日"), "2026-10-04 不是交易日");
  assert.equal(errorSummary(""), "原因不明");
  assert.equal(needsDetail("同花顺超时", errorSummary("同花顺超时")), true, "超时类原文和摘要不同");
  assert.equal(needsDetail("涨停原因没取到", errorSummary("涨停原因没取到")), false);
});
