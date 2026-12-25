import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf, withRenderer } from "./helpers/render.ts";

test("研究报告区区分未校验、缺失与资料不完整，不渲染未放行正文", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom" });
  try {
    const { ResearchReport } = await server.ssrLoadModule("/src/verticals/finance/components/ResearchReport.tsx");
    const render = (availability: string | undefined, report: string | null, run_status = "running") => renderToStaticMarkup(createElement(ResearchReport, {
      result: { run_id: "test", report, appendix: null, availability, run_status },
    }));
    for (const state of ["unvalidated", undefined]) {
      const html = render(state, "DRAFT_CANARY");
      assert.match(html, /尚未通过最终校验/); assert.doesNotMatch(html, /DRAFT_CANARY/);
    }
    assert.match(render("missing", null), /尚无报告文件/);
    assert.match(render("ready", "<script>正文</script>", "complete"), /&lt;script&gt;正文/);
    const withAppendix = (availability: string) => renderToStaticMarkup(createElement(ResearchReport, {
      result: { run_id: "test", availability, run_status: "complete",
        report: "## 研究结论\n\n**证据优先** [ev-test]\n\n![remote](https://example.com/tracker.png)\n\n[unsafe](javascript:alert(1))",
        appendix: "## 引用明细\n\n| 证据 | 资料期 |\n| --- | --- |\n| ev-test | 2026-06 |\n\nAPPENDIX_CANARY" },
    }));
    const ready = withAppendix("ready");
    const heading = /<h2 id="([^"]+)">研究结论<\/h2>/.exec(ready);
    assert.ok(heading, "已放行正文渲染为可定位标题");
    assert.equal((ready.match(new RegExp(`id="${heading[1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "g")) ?? []).length, 1, "标题 ID 在正文和附录中唯一");
    assert.match(ready, /<strong>证据优先<\/strong>/);
    assert.match(ready, /<table>/); assert.match(ready, /APPENDIX_CANARY/);
    assert.match(ready, /证据附录/);
    assert.doesNotMatch(ready, /<img|tracker\.png|href="javascript:/);
    assert.doesNotMatch(withAppendix("unvalidated"), /APPENDIX_CANARY|研究结论/);
    assert.match(ready, /href="#reference-[^"]+ev-test"/);
    assert.match(ready, /<tr id="reference-[^"]+ev-test" tabindex="-1">/);
    const citations = renderToStaticMarkup(createElement(ResearchReport, { result: {
      run_id: "second-run", availability: "ready", run_status: "complete",
      report: "同段 [ev-a / ev-b]，计算 (calc-a)。未收录 [ev-missing]。\n\n`ev-a`\n\n[原始链接](https://example.com/ev-a)",
      appendix: "| id | 来源 |\n| --- | --- |\n| ev-a | A |\n| ev-b | B |\n| calc-a | ev-a |",
    } }));
    for (const id of ["ev-a", "ev-b", "calc-a"]) {
      assert.match(citations, new RegExp(`href="#reference-[^"]+second-run-${id}"`));
      assert.equal((citations.match(new RegExp(` id="reference-[^"]+second-run-${id}"`, "g")) ?? []).length, 1);
    }
    assert.doesNotMatch(citations, /href="#[^"]+ev-missing"/);
    assert.match(citations, /<code>ev-a<\/code>/);
    assert.match(citations, /href="https:\/\/example.com\/ev-a"/);
    const footnote = render("ready", "正文[^1]\n\n[^1]: 来源说明", "complete");
    assert.match(footnote, /id="user-content-fnref-1"/);
    assert.match(footnote, /aria-describedby="footnote-label"/);
    assert.match(footnote, /aria-label="Back to reference 1"/);
    const invalid = renderToStaticMarkup(createElement(ResearchReport, { result: {
      run_id: "boundary", availability: "ready", run_status: "complete",
      report: "other-ev-a ev-a- _ev-a ev-a_more",
      appendix: "| id | 来源 |\n| --- | --- |\n| ev-a | A |",
    } }));
    assert.doesNotMatch(invalid.split("</article>")[0], /<a /);
    const page = fs.readFileSync(`${root}/src/verticals/finance/components/StockResearch.tsx`, "utf8");
    assert.match(page, /<ResearchReport result=\{report\} \/>/);
    assert.match(page, /report\.run_id === activeRun\.run_id/);
  } finally { await server.close(); }
});

test("资料不完整的报告：上面按原因写清缺了哪几项，算不了的不说成没取到", async () => {
  await withRenderer(async (r) => {
    const { ResearchReport } = await r.load("/src/verticals/finance/components/ResearchReport.tsx");
    const { researchGapsQuery } = await r.load("/src/verticals/finance/components/ResearchGaps.tsx");
    const show = (runId: string, client?: ReturnType<typeof r.queryClient>, run_status = "incomplete") => textOf(r.html(ResearchReport, {
      result: { run_id: runId, report: "VALIDATED_REPORT", appendix: null, availability: "ready", run_status },
    }, { client }));
    const client = r.queryClient();
    // 一次真实研究（000066，最近一个季度扣非亏损）记下的缺口
    client.setQueryData(researchGapsQuery("loss").queryKey, [
      { operation: "fetch_trade_calendar", kind: "source_failed", label: "交易日历", count: 1 },
      { operation: "peg", kind: "upstream_not_meaningful", label: "PEG", count: 1 },
      { operation: "pe_digestion_scenarios", kind: "upstream_not_meaningful", label: "估值消化年数", count: 1 },
      { operation: "em_reports", kind: "optional_skipped", label: "个股研报列表", count: 1 },
      { operation: "cninfo_irm", kind: "optional_skipped", label: "互动易问答", count: 1 },
    ]);
    const loss = show("loss", client);
    assert.match(loss, /这份报告标了「资料不完整」，缺的是这几项： 没取到 交易日历 数据源当时没有给。 算不了 PEG、估值消化年数 利润或拿来比的基数是负数，按规则不算，不是没取到数。/);
    assert.match(loss, /另有 2 项扩展数据这次没取，不影响这个标记。/);
    assert.doesNotMatch(loss, /个股研报列表/, "没取的扩展数据不影响这个标记，只给个数");
    assert.match(loss, /VALIDATED_REPORT/);
    // 缺口还没读到（或读不到）：照样说明去哪看，正文不受影响
    assert.match(show("unknown"), /这份报告标了「资料不完整」，缺了什么见报告里的「数据缺口」。 .*VALIDATED_REPORT/);
    assert.doesNotMatch(show("loss", client, "complete"), /资料不完整/);
  });
});
