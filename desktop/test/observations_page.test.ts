import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const rec = (id: string, status: string, due = "", updated_at = "1") => ({ id, kind: "criterion", created_at: "", updated_at, status, due });

test("观察条件排序：观察中的按复核日（没写日期的最后），其余按更新时间倒序排在后面", async () => {
  await withRenderer(async (r) => {
    const { sortPlans, ObservationStart } = await r.load("/src/verticals/finance/pages/Observations.tsx");
    const rows = [rec("a", "met", "", "5"), rec("b", "pending"), rec("c", "pending", "2026-12-10"), rec("d", "dropped", "", "9"), rec("e", "pending", "2026-11-30")];
    assert.deepEqual(sortPlans(rows).map((x: { id: string }) => x.id), ["e", "c", "b", "d", "a"]);
    const text = textOf(r.html(ObservationStart, { onCreate: () => {} }));
    for (const s of ["写条件", "让程序帮你盯", "到期回来判定", "新建观察条件", "不给买卖建议"]) assert.ok(text.includes(s), s);
  });
});

test("观察条件的写法：涨停 / 跌停不用填数、条件写成人话、快捷复核日按工作日数", async () => {
  const { RULE_TEMPLATES, ruleText, addWeekdays, templateOf } = await import("../src/verticals/finance/lib/observationForm.ts");
  assert.deepEqual(RULE_TEMPLATES.map((t) => t.label), ["只写文字", "涨停了提醒我", "跌停了提醒我", "涨到", "跌到", "涨幅超过", "成交额超过"]);
  assert.equal(templateOf("limit_up").unit, null);
  assert.equal(templateOf("nope").key, "text");
  assert.equal(ruleText({ metric: "limit_up", operator: "gte", value: 0 }), "触及涨停价");
  assert.equal(ruleText({ metric: "limit_down", operator: "lte", value: 0 }), "触及跌停价");
  assert.equal(ruleText({ metric: "price", operator: "lte", value: 12.5 }), "现价跌到 12.5 元");
  assert.equal(ruleText({ metric: "pct", operator: "gte", value: 5 }), "涨跌幅≥ 5%");
  assert.equal(ruleText({ metric: "amount_yuan", operator: "gte", value: 300000000 }), "成交额≥ 3 亿元");
  assert.equal(ruleText(null), null);
  assert.equal(ruleText({ metric: "price", operator: "gte" }), null);
  assert.equal(addWeekdays("2026-12-04", 1), "2026-12-07", "周五的下个工作日是周一");
  assert.equal(addWeekdays("2026-12-05", 5), "2026-12-11");
  for (const t of RULE_TEMPLATES) assert.doesNotMatch(t.hint + t.label, /买入|卖出|目标价/);
});
