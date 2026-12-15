import test from "node:test";
import assert from "node:assert/strict";
import { textOf, withRenderer } from "./helpers/render.ts";

const base = "/src/verticals/finance/";

test("分布在跨年窗口保留首尾、已选日期、缺失来源和分类说明", async () => {
  await withRenderer(async r => {
    const { CalendarBand } = await r.load(base + "pages/CalendarBand.tsx");
    const html = r.html(CalendarBand, {
      window: { from: "2026-12-29", to: "2027-01-05", days: 7 },
      groups: ["company", "catalyst", "macro", "ledger", "other"], gaps: 1,
      days: [{ date: "2027-01-05", items: [{kind:"criterion"}, {kind:"macro", major:true}] }],
      selected: "2027-01-05", onSelect() {},
    });
    assert.equal(html.match(/<button[^>]+aria-pressed/g)?.length, 8);
    assert.match(html, /aria-pressed="true"[^>]+1月5日/);
    assert.match(textOf(html), /2 条.*恢复全部日期/);
    assert.match(textOf(html), /1 处资料缺失/);
    assert.match(html, /data-event="ledger"/);
    assert.match(html, /data-event="macro"/);
  });
});

test("观察条件用核对快照计算双向距离，隐私、缺失与判定状态不误报距离", async () => {
  await withRenderer(async r => {
    const { ObservationTrail } = await r.load(base + "pages/ObservationTrail.tsx");
    const render = (metric: string, operator: string, value: number, extra: Record<string, unknown> = {}, hide = false, status = "pending") => {
      return textOf(r.html(ObservationTrail, {
        today: "2026-12-14", hide,
        record: { status, due: "2026-12-15", created_at: "2026-12-09T12:32:00Z", rule: { metric, operator, value } },
        check: { status: "waiting", checked_at: "2026-12-11T07:20:00Z", quote_time: "20261211145607", value: 12.34, ...extra },
      }));
    };
    assert.match(render("price", "lte", 11), /2026-12-11 14:56:07.*1\.34 元.*1 天后复核.*建立观察/);
    assert.match(render("pct", "gte", 14), /1\.66 个百分点/);
    assert.match(render("limit_up", "gte", 0, { limit:13 }), /0\.66 元/);
    assert.doesNotMatch(render("limit_down", "lte", 0), /距阈值/);
    assert.doesNotMatch(render("price", "lte", 11, { status:"unknown" }), /距阈值|12\.34/);
    assert.doesNotMatch(render("price", "lte", 11.7, { reason:"仅内部核对" }, true), /12\.34|11\.7|距阈值|仅内部核对/);
    assert.doesNotMatch(render("price", "lte", 11, {}, false, "dropped"), /距阈值/);
  });
});

test("报告分节去重并仅统计能定位到本次附录的正文引用", async () => {
  await withRenderer(async r => {
    const { ResearchReport } = await r.load(base + "components/ResearchReport.tsx");
    const html = r.html(ResearchReport, {result: {
      run_id: "sample", run_status:"complete", availability:"ready",
      report:"## 画像\n\n[ev-a] [ev-b] [ev-a] [calc-z] [ev-missing]\n\n### 风险\n\n`ev-b` [ev-a](https://example.com)\n\n## 估值\n\ncalc-z",
      appendix:"| id | 来源 |\n| --- | --- |\n| ev-a | A |\n| ev-b | B |\n| calc-z | ev-a |",
    }});
    assert.equal(html.match(/本节引用/g)?.length, 2);
    assert.match(textOf(html), /本节引用\s*证据 2\s*计算 1/);
    assert.match(textOf(html), /本节引用\s*证据 0\s*计算 1/);
    assert.doesNotMatch(html, /button[^>]*>ev-missing/);
  });
});
