import test from "node:test";
import assert from "node:assert/strict";
import type { PageBlockResult } from "../src/service.ts";
import { amountBehind, closedReviewBlock } from "../src/finance/review_business_day.ts";
import { FINANCE_PAGE_QUERIES } from "../src/finance/page_queries.ts";

const day = "2026-11-19";
const next = "2026-11-20";
const ctx = { review_date: day, live: false, session_phase: "pre_open", realtime_matches_review_day: false };
function block(id: string, evidence: unknown[], extra = {}): PageBlockResult {
  return { id, title: id, status: "ok", fetched_at: next + "T06:30:00+08:00", envelope: { status: "ok", evidence, extra } };
}

test("收盘后的采集时间和 mapper 的默认日期不能充当实时榜单业务日", () => {
  for (const id of ["turnover", "board_flow"]) {
    const row = [{ field: "rank", period: day }];
    const before = closedReviewBlock(block(id, row), ctx);
    assert.equal(before.status, "missing");
    assert.equal(before.envelope, undefined);
    assert.equal(closedReviewBlock(block(id, row, { source_close_date: next }), ctx).business_date, undefined);
    assert.equal(closedReviewBlock(block(id, row, { source_close_date: day }), ctx).business_date, day);
  }
  const incomplete = { ...block("sentiment", [{ period: day }]), fetched_at: day + "T13:00:00+08:00" };
  assert.equal(closedReviewBlock(incomplete, ctx).business_date, undefined);
  assert.ok(!FINANCE_PAGE_QUERIES.market_snapshot?.verifyBusinessDate);
  assert.deepEqual(FINANCE_PAGE_QUERIES.review?.modes, []);
});

test("广度独立核对分布与三所来源日，剔除不符数据后保留 partial", () => {
  const rows = [{ period: day, record_key: "dist|0" }, { period: day, record_key: "exchange|SH" }];
  const reviewed = closedReviewBlock(block("breadth", rows, { distribution_date: next, exchange_close_dates: { SH: day } }), ctx);
  assert.equal(reviewed.status, "partial");
  assert.equal(reviewed.business_date, day);
  assert.deepEqual(reviewed.envelope?.evidence, [rows[1]]);
  assert.equal(closedReviewBlock(block("breadth", rows, { date: day }), ctx).status, "missing");
});

test("趋势只保留当日指数和此前成交额，滚动指标保留已发布数据的日期", () => {
  const rows = [{ period: day, field: "index_close" }, { period: "2026-11-18", field: "index_close" },
    { period: "2026-11-18", field: "market_amount_total", record_key: "amount|2026-11-18" }, { period: next, field: "index_close" }];
  const reviewed = closedReviewBlock(block("trend", rows), ctx);
  assert.deepEqual(reviewed.envelope?.evidence, [rows[0], rows[2]]);
  assert.equal(reviewed.status, "partial");
  const volume = { period: day, field: "market_amount_total", record_key: `amount|${day}` };
  assert.deepEqual(closedReviewBlock(block("trend", [...rows, volume]), ctx).envelope?.evidence, [rows[0], rows[2], volume]);
  for (const id of ["margin", "valuation", "bond"]) {
    const observation = { period: "2026-11-18" };
    const lagged = closedReviewBlock(block(id, [observation]), ctx);
    assert.equal(lagged.status, "partial");
    assert.equal(lagged.business_date, observation.period);
    assert.deepEqual(lagged.envelope?.evidence, [observation]);
  }
  assert.equal(closedReviewBlock(block("margin", [{ period: day }, { period: next }]), ctx).status, "missing");
});

test("指数是当天的、两市成交额停在前一天:指数照给,这一块不算齐并写明截到哪天", () => {
  const amount = (d: string) => ({ period: d, field: "market_amount_total", record_key: `amount|${d}` });
  const index = { period: day, field: "index_close" }, ma = { period: "2026-11-18", field: "market_amount_ma20" };
  const late = closedReviewBlock(block("trend", [index, amount("2026-11-18"), ma]), ctx);
  assert.equal(late.status, "partial");
  assert.equal(late.business_date, day);
  assert.equal(late.error, `${day} 的两市成交额还没取到，成交额截到 2026-11-18；指数是当天收盘的。`);
  assert.deepEqual(late.envelope?.evidence, [index, amount("2026-11-18"), ma]);
  assert.match(closedReviewBlock(block("trend", [index]), ctx).error ?? "", /成交额还没取到；指数/);
  const good = closedReviewBlock(block("trend", [index, amount("2026-11-18"), amount(day)]), ctx);
  assert.equal(good.status, "ok");
  assert.equal(amountBehind({ blocks: [good] }, day), false);
  assert.equal(amountBehind({ blocks: [block("trend", [index, amount("2026-11-18")])] }, day), true, "以前存成 ok 的");
});

test("两融回看:逐日序列截到那天就是那天公布的数;那天的没有就不拿后面的顶", () => {
  const row = (d: string) => ({ period: d, field: "margin_balance", record_key: `margin|${d}` });
  const latest = { period: next, field: "margin_financing", record_key: "margin|latest" };
  const got = closedReviewBlock(block("margin", [row("2026-11-18"), row(day), row(next), latest]), ctx);
  assert.equal(got.status, "ok");
  assert.equal(got.business_date, day);
  assert.deepEqual(got.envelope?.evidence, [row("2026-11-18"), row(day)]);
  assert.equal(((got.envelope?.missing ?? []) as unknown[]).length, 1, "只有最新一天才给的几项写明没有");
  assert.equal(closedReviewBlock(block("margin", [row("2026-11-18"), row(next)]), ctx).status, "missing");
});
