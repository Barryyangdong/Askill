import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { promotionText, trendAxes, trendLabelShown } from "../src/verticals/finance/lib/boardMetricsView.ts";

const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

test("打板指标：板位晋级率是百分数（32 = 32%），界面写「晋级 32%」，不再多带两位小数", () => {
  assert.equal(promotionText(32), "32%");
  assert.equal(promotionText(42.8571), "43%");
  assert.equal(promotionText(66.6667), "67%");
  assert.equal(promotionText(100), "100%");
  assert.equal(promotionText(0), "0%", "昨天有人、今天一个没晋级是 0%，不是缺数");
  assert.equal(promotionText(null), "—", "昨天这一层没人：没有晋级率");
  assert.equal(promotionText(undefined), "—");
  assert.equal(promotionText(Number.NaN), "—");
  // 口径两头对齐：后端 _ratio 已经乘过 100，前端不再乘、也不当成 0~1 的比例
  const backend = read("../../.agents/skills/data-access/scripts/sources/review_board_metrics.py");
  assert.match(backend, /def _ratio\(numerator, denominator\):\s+return round\(numerator \/ denominator \* 100, 4\)/);
  assert.match(backend, /"promotion": None if not candidates else\s+_ratio\(/);
  assert.match(backend, /"failure_rate": None if failed is None else _ratio\(/);
  const ui = read("../src/verticals/finance/components/ReviewBoardMetrics.tsx");
  assert.match(ui, /晋级 \{promotionText\(row\.promotion\)\}/, "信息流和沉浸式用的是同一个组件、同一处格式化");
  assert.doesNotMatch(ui, /promotion\s*\*\s*100/);
});

test("打板指标近 15 日图：百分比轴在左、连板高度轴在右，两根轴不叠在一起；横轴日期不连成一串", () => {
  const [pct, boards] = trendAxes({ text: "#888", grid: "#222" });
  assert.equal(pct!.position, "left");
  assert.equal(boards!.position, "right");
  assert.notEqual(pct!.position, boards!.position, "全局主题默认把数值轴放右边，两根都不写就会重叠");
  assert.equal(pct!.axisLabel.formatter, "{value}%");
  const fmt = boards!.axisLabel.formatter as (v: number) => string;
  assert.deepEqual([fmt(0), fmt(4), fmt(2.5)], ["0 板", "4 板", ""], "连板高度只标整数");
  assert.equal(boards!.alignTicks, true, "右轴跟左轴对齐刻度");
  assert.equal(boards!.splitLine.show, false, "只画一套横线");
  assert.ok(pct!.axisLabel.hideOverlap && boards!.axisLabel.hideOverlap);
  // 15 天标 5 个日期，最后一天一定标；不到 5 天全标
  const shown = Array.from({ length: 15 }, (_, i) => i).filter(i => trendLabelShown(i, 15));
  assert.deepEqual(shown, [2, 5, 8, 11, 14]);
  assert.deepEqual(Array.from({ length: 4 }, (_, i) => trendLabelShown(i, 4)), [true, true, true, true]);
  assert.ok(trendLabelShown(6, 7) && trendLabelShown(0, 1));
  const ui = read("../src/verticals/finance/components/ReviewBoardMetrics.tsx");
  assert.match(ui, /yAxis: trendAxes\(palette\)/);
  assert.match(ui, /legend: \{ show: true/, "四条线有图例");
});
