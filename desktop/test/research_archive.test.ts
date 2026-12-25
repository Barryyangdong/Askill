import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf, withRenderer } from "./helpers/render.ts";

test("归档保留公司与代码并补充状态、真实时间，缺失值不猜", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom" });
  try {
    const { ResearchRunItem, ResearchFailureNotice } = await server.ssrLoadModule("/src/verticals/finance/components/ResearchRunItem.tsx");
    const render = (status: string | null, started_at: string | null) => renderToStaticMarkup(createElement(ResearchRunItem, {
      run: { run_id: "distinct-run", name: "中际旭创", symbol: "300308", status, started_at }, onOpen: () => {},
    }));
    const html = render("complete", "2026-09-06T09:00:00+08:00");
    for (const text of ["中际旭创", "300308", "完成", "开始", "2026-09-06T09:00:00+08:00", 'type="button"']) assert.ok(html.includes(text), text);
    assert.match(render("failed", null), /失败/);
    assert.match(render("unvalidated", null), /未通过校验/);
    assert.doesNotMatch(render("unvalidated", null), /完成/);
    assert.match(render(null, "bad"), /状态未知/);
    assert.match(render(null, "bad"), /时间未记录/);
    assert.doesNotMatch(render("failed", null), /Invalid Date|1970/);
    const notice = renderToStaticMarkup(createElement(ResearchFailureNotice, { failure: {
      code: "quota", message: "模型额度耗尽", action: "等待恢复后重新发起", retryable: false,
    } }));
    assert.match(notice, /模型额度耗尽/); assert.match(notice, /已落盘资料保留/);
    assert.match(notice, /href="\/settings"/); assert.match(notice, /重新发起/);
  } finally { await server.close(); }
});

test("研究报告的标题写哪只票、几点开始，不把运行编号当标题", async () => {
  await withRenderer(async (r) => {
    const { researchTitle } = await r.load("/src/verticals/finance/components/ResearchRunItem.tsx");
    const started_at = "2026-12-20T07:01:02.000+08:00";
    assert.equal(researchTitle({ name: "南京熊猫", symbol: "600775", started_at }), "南京熊猫（600775） 2026-12-20 07:01");
    assert.equal(researchTitle({ name: null, symbol: "600775", started_at }), "600775 2026-12-20 07:01");
    assert.equal(researchTitle({ name: null, symbol: "600775", started_at: null }), "600775");
    assert.equal(researchTitle(null), "", "归档里没有这一条：只写「研究报告」，不编名字和时间");
  });
});

test("研究没做完：没有分类的（服务重启、产物没过核对）也说为什么停、接下来怎么办，不往接入设置指", async () => {
  await withRenderer(async (r) => {
    const { ResearchFailureNotice } = await r.load("/src/verticals/finance/components/ResearchRunItem.tsx");
    const show = (failure: unknown) => r.html(ResearchFailureNotice, { failure });
    assert.match(textOf(show(null)), /这次研究中途停了，没有写出报告。 可以重新发起研究。/);
    assert.doesNotMatch(show(null), /\/settings/, "不是 AI 那边的原因，不往接入设置指");
    assert.match(show({ code: "timeout", message: "模型响应超时，本次研究已停止。", action: "稍后重新发起研究。", retryable: true }), /模型响应超时.*稍后重新发起研究.*\/settings/s);
  });
});
