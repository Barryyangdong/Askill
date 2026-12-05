import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { landingSymbol, landingTab, latestRunOf, readLastStock, tabFromParam } from "../src/verticals/finance/lib/stockPage.ts";

test("个股页进门落到哪只、哪个栏目：地址优先，其次上次看的，再其次最近访问和自选", () => {
  assert.equal(landingSymbol("600519", "000001", [{ kind: "stock", id: "300750" }], ["002594"]), "600519");
  assert.equal(landingSymbol(null, "000001", [{ kind: "stock", id: "300750" }], ["002594"]), "000001");
  assert.equal(landingSymbol(null, "", [{ kind: "theme", id: "固态电池" }, { kind: "stock", id: "300750" }], ["002594"]), "300750");
  assert.equal(landingSymbol(null, "", [], ["002594"]), "002594");
  assert.equal(landingSymbol(null, "", [], []), "", "什么都没有就落到起步页");
  assert.equal(landingTab(null, "workbench", "fundamentals"), "fundamentals", "个股行情入口记住上次的栏目");
  assert.equal(landingTab(null, "research", "chart"), "research");
  assert.equal(landingTab(null, "debate", "chart"), "debate");
  assert.equal(landingTab("debate", "research", "chart"), "debate", "地址里的栏目优先");
  assert.equal(tabFromParam("overview"), "chart", "旧的个股深挖「概览」就是走势");
  assert.equal(tabFromParam("bogus"), null);
  assert.deepEqual(readLastStock('{"symbol":"sh600519","tab":"research"}'), { symbol: "600519", tab: "research" });
  assert.deepEqual(readLastStock("{坏的"), { symbol: "", tab: "chart" });
});

test("指标带里的「深度研究」取这只最近一次正式运行，测试场景不算", () => {
  const run = (id: string, symbol: string, at: string, over = {}) => ({ run_id: id, symbol, market: null, name: null, status: "complete", started_at: at, finished_at: at, stages_done: null, stages_total: null, test_scenario: false, ...over });
  const runs = [run("a", "600519", "2026-11-01"), run("b", "600519", "2026-11-20"), run("c", "600519", "2026-11-25", { test_scenario: true }), run("d", "000001", "2026-11-30")];
  assert.equal(latestRunOf(runs, "600519")?.run_id, "b");
  assert.equal(latestRunOf(runs, "300750"), null);
});

async function renderPage(path: string, route: "workbench" | "research" | "debate") {
  return withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { StockPage } = await r.load("/src/verticals/finance/components/StockPage.tsx");
    return r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(AiPageProvider, null, createElement(StockPage, { route }))), {});
  });
}

test("个股页：一页四个栏目，首屏是指标带，走势栏有图、当日公告、我的观察和自选", async () => {
  const html = await renderPage("/workbench?symbol=600519", "workbench");
  const text = textOf(html);
  for (const tab of ["走势", "财报和事件", "深度研究", "多空辩论"]) assert.match(html, new RegExp(`role="tab"[^>]*>${tab}`), `栏目「${tab}」`);
  assert.match(text, /最新价/);
  assert.match(text, /深度研究.*多空辩论/, "指标带写明研究和辩论的近况");
  assert.match(html, /data-panel="chart"/);
  assert.match(text, /当日公告/);
  assert.match(text, /我的观察/);
  assert.match(text, /加入自选/);
  assert.match(text, /建立观察条件/);
  assert.doesNotMatch(text, /编辑布局|联动组|锁定当前股票/, "自定义面板网格已删");
  assert.doesNotMatch(text, /跑一次研究|开一场辩论/, "研究和辩论栏目第一次点开才挂载");
});

test("个股页：/research 落在深度研究，/debate 落在多空辩论，同一个页头", async () => {
  const research = textOf(await renderPage("/research?symbol=600519", "research"));
  assert.match(research, /跑一次研究/);
  assert.match(research, /研究归档/);
  assert.match(research, /切换股票|最新价/);
  const debate = await renderPage("/debate?symbol=AAPL", "debate");
  assert.match(textOf(debate), /多空辩论目前只支持 A 股/);
  assert.match(debate, /<button[^>]*disabled[^>]*>[\s\S]*?开始辩论<\/button>/, "港美股不给一个点了才报错的按钮");
  assert.match(textOf(debate), /一场辩论怎么走/, "没跑过时给三步说明");
});

test("个股页：没选股票时是起步页，主操作是搜一只", async () => {
  const text = textOf(await renderPage("/workbench", "workbench"));
  assert.match(text, /从一只股票开始/);
  assert.match(text, /搜一只股票/);
  assert.match(text, /⌘K/);
  assert.doesNotMatch(text, /最新价/);
});

test("个股页：回看日不显示最新报价，图表截到那天", async () => {
  const text = textOf(await renderPage("/workbench?symbol=600519&date=2026-11-16", "workbench"));
  assert.match(text, /回看日/);
  assert.match(text, /回到最新/);
  assert.doesNotMatch(text, /最新价/, "回看时不把复盘日之后的报价混进来");
  assert.match(textOf(await renderPage("/workbench?symbol=600519&date=2026-02-30", "workbench")), /回看日无效/);
});

test("辩论数字复核：资料里找不到的数字逐个列出，算式重算不对的单独标", async () => {
  await withRenderer(async r => {
    const { AuditBar } = await r.load("/src/verticals/finance/components/StockDebate.tsx");
    const text = textOf(r.html(AuditBar, { a: { total: 6, bound: 3, derived: 0, loose: 3, unsourced: ["37.8%", "12 亿"], badMath: [{ raw: "10/4=3", stated: 3, recomputed: 2.5, percent: false }] } }));
    assert.match(text, /资料里找不到、也没写算式的数字： ?37\.8%、12 亿 等 3 处/);
    assert.match(text, /1 处算式重算对不上/);
    assert.match(text, /待核对 3/);
    const old = textOf(r.html(AuditBar, { a: { total: 2, bound: 1, derived: 0, loose: 1, badMath: [] } }));
    assert.doesNotMatch(old, /找不到、也没写算式/, "旧后端没有原文列表时只给计数");
  });
});

test("任务中心打开的历史辩论：环节状态说中文，没完成写原因，数字复核照样列出", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { HistoricalDebateResult } = await r.load("/src/verticals/finance/pages/HistoricalDebate.tsx");
    const job = { id: "A", key: "debate:600000", title: "旧轮 A", status: "completed", events: [{ event: { type: "done", state: { stages: [
      { id: "bull", label: "多方立论", text: "多方正文", status: "done", audit: { total: 2, bound: 1, derived: 0, loose: 1, unsourced: ["8.8%"], badMath: [] } },
      { id: "bear", label: "空方立论", text: "", status: "failed", error: "provider_timeout:模型超时" },
    ] } } }] };
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(HistoricalDebateResult, { job })), {}));
    assert.match(text, /多方立论 · 已完成/);
    assert.match(text, /空方立论 · 未完成/);
    assert.doesNotMatch(text, /· (done|failed)/);
    assert.match(text, /没完成的原因：provider_timeout:模型超时/);
    assert.match(text, /找不到、也没写算式的数字： ?8\.8%/);
  });
});
