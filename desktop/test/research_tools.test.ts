import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { visibleStock, stockTaskHref, backtestSymbol, watchHref } from "../src/verticals/finance/lib/researchTools.ts";
import { backtestSourceKey } from "../src/verticals/finance/lib/backtestLocation.ts";

const here = (path: string) => new URL(path, "https://workspace.invalid");
const drawer = { symbol: "600241", meta: {name: "示例", date: "2026-10-09"} };

test("抽屉里的标的优先，其他页面、回放、持仓都不自动选股", () => {
  const loc = here("/workbench?symbol=600825");
  assert.equal(visibleStock(loc, drawer, false)?.symbol, "600241");
  assert.equal(visibleStock(loc, null, false)?.symbol, "600825");
  assert.equal(visibleStock(loc, drawer, true), null);
  assert.equal(visibleStock(here("/s/600519"), null, false)?.symbol, "600519");
  for (const p of ["/watch", "/shortline", "/journal", "/my-stocks", "/observations"]) {
    assert.equal(visibleStock(here(p + "?symbol=600825"), null, false), null);
  }
});

test("从复盘研究个股保留历史日期和安全回程，同一交易日的实时内容不误判为回看", () => {
  const source = here("/shortline?token=secret&returnTo=https://example.invalid");
  for (const task of ["research","debate"] as const) {
    const href = here(stockTaskHref(task, drawer, source, "2026-10-12"));
    assert.equal(href.pathname, "/workbench");
    assert.equal(href.searchParams.get("tab"), task);
    assert.equal(href.searchParams.get("symbol"), "600241");
    assert.equal(href.searchParams.get("date"), "2026-10-09");
    assert.equal(href.searchParams.get("returnTo"), "/shortline?date=2026-10-09");
    assert.doesNotMatch(href.href, /token|secret|example|prompt|execute/);
    assert.equal(here(stockTaskHref(task, drawer, source, "2026-10-09")).searchParams.has("date"), false);
  }
  assert.equal(watchHref("600241"), "/my-stocks?tab=watch&symbol=600241");
});

test("选股后的回测与通用对话、其他标的的草稿和未完成请求相互独立", () => {
  const params = (symbol: string) => new URLSearchParams({symbol});
  assert.notEqual(backtestSourceKey(params("600241")), backtestSourceKey(params("600825")));
  assert.notEqual(backtestSourceKey(params("600241")), backtestSourceKey(new URLSearchParams()));
  assert.equal(backtestSourceKey(new URLSearchParams()), JSON.stringify(["", "", ""]));
  assert.equal(backtestSymbol(params("600241")), "600241");
  assert.equal(backtestSymbol(params("1234&submit=1")), null);
  assert.equal(backtestSymbol(params("AAPL")), null);
});

test("AI 工具同时说明两类回测，区分当前页面和选中个股，保留查找进度和记录的入口", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { default: Toolbox } = await r.load("/src/verticals/finance/components/Toolbox.tsx");
    const render = (path: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [path] },
      createElement(AiPageProvider, null, createElement(Toolbox, {source: "header", close: () => {}}))), {});
    const html = render("/workbench?symbol=600241");
    const t = textOf(html);
    for (const word of ["多空辩论", "深度研究", "换一只", "战法回测", "程序计算", "AI 回测", "带入 600241", "问问游资", "AI 复盘", "任务中心", "研究记录"]) {
      assert.ok(t.includes(word), word);
    }
    assert.match(html, /aria-labelledby="tb-title"/);
    const noStock = render("/watch?symbol=600241");
    assert.match(noStock, /aria-label="选择研究股票"/);
    assert.doesNotMatch(noStock, /600241/);
  });
});
