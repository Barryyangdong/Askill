import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

const rec = (id: string, status: string, due = "", updated_at = "1") => ({ id, kind: "criterion", created_at: "", updated_at, status, due });

test("观察条件排序：观察中的按复核日（没写日期的最后），其余按更新时间倒序排在后面", async () => {
  await withRenderer(async (r) => {
    const { sortPlans, ObservationStart } = await r.load("/src/verticals/finance/pages/Observations.tsx");
    const rows = [rec("a", "met", "", "5"), rec("b", "pending"), rec("c", "pending", "2026-12-10"), rec("d", "dropped", "", "9"), rec("e", "pending", "2026-11-30")];
    assert.deepEqual(sortPlans(rows).map((x: { id: string }) => x.id), ["e", "c", "b", "d", "a"]);
    const text = textOf(r.html(ObservationStart, { onCreate: () => {} }));
    for (const s of ["还没有观察条件", "开启盯盘后", "到期提醒复核", "新建观察条件"]) assert.ok(text.includes(s), s);
  });
});

test("列表里写股票名和代码；名单还没到时先只写代码", async () => {
  await withRenderer(async (r) => {
    const { PlanCard } = await r.load("/src/verticals/finance/pages/Observations.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const card = (more: Record<string, unknown>) => textOf(r.html(() => createElement(MemoryRouter, null, createElement(PlanCard, { ...props, ...more })), {}));
    const props = { r: { ...rec("a", "pending"), symbol: "000001", statement: "跌破平台就不看了", type: "decision_point" }, today: "2026-12-28", hide: false, disabled: false, onSaved: () => {}, onConflict: async () => {}, onStop: async () => {} };
    assert.match(card({ name: "平安银行" }), /^\s*平安银行\s*000001/);
    assert.match(card({}), /^\s*000001/);
  });
});

test("观察条件的写法：涨停 / 跌停不用填数、条件写成人话、含等号的阈值与结果一致", async () => {
  const { RULE_TEMPLATES, ruleText, addWeekdays, templateOf } = await import("../src/verticals/finance/lib/observationForm.ts");
  assert.deepEqual(RULE_TEMPLATES.map((t) => t.label), ["只写文字", "涨停了提醒我", "跌停了提醒我", "涨到", "跌到", "涨幅达到（≥）", "成交额达到（≥）"]);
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

test("复核日按所选市场公告跳过长假，缺失年份不按工作日猜", async () => {
  const { observationDueDay } = await import("../src/verticals/finance/lib/observationCalendar.ts");
  assert.equal(observationDueDay("2026-09-30", "CN", 1), "2026-10-08");
  assert.equal(observationDueDay("2026-10-03", "CN", 1), "2026-10-08");
  assert.equal(observationDueDay("2026-10-09", "CN", 1), "2026-10-12");
  assert.equal(observationDueDay("2026-02-13", "CN", 5), "2026-03-02");
  assert.equal(observationDueDay("2026-09-30", "HK", 1), "2026-10-02");
  assert.equal(observationDueDay("2026-12-23", "HK", 1), "2026-12-24", "半日市仍能复核");
  assert.equal(observationDueDay("2026-12-31", "US", 1), "2027-01-04");
  // 跨年:2027 年的安排上交所 2026-12-23 已公布,「5 / 20 个交易日后」在年底照样能点
  assert.equal(observationDueDay("2026-12-25", "CN", 5), "2027-01-04");
  assert.equal(observationDueDay("2026-12-25", "CN", 20), "2027-01-25");
  assert.equal(observationDueDay("2027-02-04", "CN", 1), "2027-02-15", "跳过春节");
  assert.equal(observationDueDay("2027-12-31", "CN", 1), null);
  assert.equal(observationDueDay("2026-12-01", null, 1), null);
  assert.equal(observationDueDay("2026-02-30", "CN", 1), null);
});

test("跨页恢复整份观察草稿，入口、账号、关联论点、阈值和旧版核对状态彼此隔离", async t => {
  const draft = await import("../src/verticals/finance/lib/observationDraft.ts");
  const store = await import("../src/core/lib/draftStore.ts");
  t.after(() => store.resetDraftsForTest());
  let owner = "a";
  store.configureDrafts({ scope: () => owner });
  const slot = draft.observationSlot(new URLSearchParams({symbol:"600825", returnTo:"/workbench?symbol=600825"}));
  const other = draft.observationSlot(new URLSearchParams({symbol:"600241"}));
  const linked = draft.observationSlot(new URLSearchParams({symbol:"600825",thesis:"opinion"}));
  const plain = draft.observationSlot(new URLSearchParams({symbol:"600825"}));
  const form = { ...slot.empty, symbol:"600241", template:"pct_up", threshold:"3", mode:"close" as const, due:"2026-10-13", statement:"核对读数" };
  draft.writeObservationDraft(slot, form);
  assert.deepEqual(draft.readObservationDraft(plain), form);
  assert.equal(draft.readObservationDraft(other), null);
  assert.equal(draft.readObservationDraft(linked), null);
  assert.equal(draft.changeObservation({ ...form, thesisId:"opinion" }, {symbol:"600000"}).thesisId, "");
  assert.equal(draft.changeObservation(form, { template:"amount_up" }).threshold, "");
  owner = "b";
  assert.equal(draft.readObservationDraft(slot), null);
  draft.writeObservationDraft(slot, { ...slot.empty, statement:"另一账号" });
  owner = "a";
  assert.deepEqual(draft.readObservationDraft(slot), form);
  store.writeDraft(other.legacy, "旧版文字 600825");
  assert.deepEqual(draft.readObservationDraft(other), { ...other.empty, statement:"旧版文字 600825", needsReview:true });
  store.writeDraft(linked.key, JSON.stringify({ version:1, statement:"缺失规则", source:"https://example.invalid" }));
  const incomplete = draft.readObservationDraft(linked)!;
  assert.equal(incomplete.needsReview, true);
  assert.equal(incomplete.statement, "缺失规则");
  assert.equal(incomplete.source, null);
  draft.writeObservationDraft(linked, { ...incomplete, threshold:"1" });
  assert.equal(draft.readObservationDraft(linked)?.needsReview, true);
  draft.writeObservationDraft(slot, null);
  assert.equal(draft.readObservationDraft(slot), null);
  assert.equal(draft.readObservationDraft(other)?.needsReview, true);
  owner = "b";
  assert.equal(draft.readObservationDraft(slot)?.statement, "另一账号");
});
