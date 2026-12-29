import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { landingSymbol, landingTab, latestRunOf, quoteSessionDay, readLastStock, tabFromParam } from "../src/verticals/finance/lib/stockPage.ts";
import { fallbackCalendar } from "../src/verticals/finance/lib/tradingDay.ts";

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
  const aShare = textOf(await renderPage("/debate?symbol=600519", "debate"));
  assert.match(aShare, /600519/);
  assert.match(aShare, /开始辩论/);
  const historic = textOf(await renderPage("/debate?symbol=600519&date=2026-11-16", "debate"));
  assert.match(historic, /无法还原 2026-11-16 当时的完整证据/);
  assert.doesNotMatch(historic, /开始辩论/);
  const debate = await renderPage("/debate?symbol=AAPL", "debate");
  assert.match(textOf(debate), /多空辩论目前只支持 A 股/);
  assert.match(debate, /<button[^>]*disabled[^>]*>[\s\S]*?开始辩论<\/button>/, "港美股不给一个点了才报错的按钮");
  assert.match(textOf(debate), /各自立论[\s\S]*互相质询[\s\S]*给出倾向/, "没跑过时给流程说明");
});

test("个股页：没选股票时是起步页，主操作是搜一只", async () => {
  const html = await renderPage("/workbench", "workbench");
  const text = textOf(html);
  assert.match(text, /从一只股票开始/);
  assert.match(html, /aria-label="选择个股"/);
  assert.match(text, /正在读取涨停池/);
  assert.doesNotMatch(text, /先看走势和公告|要深挖再开研究/);
  assert.doesNotMatch(text, /最新价/);
});

test("个股页：回看日不显示最新报价，图表截到那天", async () => {
  const text = textOf(await renderPage("/workbench?symbol=600519&date=2026-11-16", "workbench"));
  assert.match(text, /回看日/);
  assert.match(text, /形态读数/);
  assert.doesNotMatch(text, /周线|前复权|公告标记/, "回看指定的一天：固定是不复权日线，用不上的按钮不摆出来");
  assert.match(text, /回到最新/);
  assert.doesNotMatch(text, /最新价/, "回看时不把复盘日之后的报价混进来");
  assert.match(textOf(await renderPage("/workbench?symbol=600519&date=2026-02-30", "workbench")), /回看日无效/);
});

test("个股页：回看日的读数是那天的收盘、涨跌和涨停，不是只剩一个日期", async () => {
  const day = (date: string, extra: object = {}) => ({ date, limit_up: false, boards: null, label: null, first_seal: null, last_seal: null, broken_times: null, seal_fund: null, reason: null, tags: [], missing: null, ...extra });
  const text = await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { StockPage } = await r.load("/src/verticals/finance/components/StockPage.tsx");
    const { dossierQuery, klineQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
    const client = r.queryClient();
    const none = [null, null, null];
    client.setQueryData(klineQuery.key({ symbol: "002017", period: "day", adjust: "none" }), { ok: true, view: {
      symbol: "002017", market: "CN", marketLabel: "A 股", period: "day", periodLabel: "日线", adjust: "none", adjustLabel: "不复权", source: "腾讯", fetchedAt: null, volumeUnit: "股", bars: 3,
      first: "2026-11-12", last: "2026-11-16", notes: [], series: { dates: ["2026-11-12", "2026-11-13", "2026-11-16"], open: [17, 18, 20], high: [18, 19, 21], low: [16, 17, 19], close: [17.26, 18.98, 20.88], volume: [1, 1, 1], change: none, ma: {} } } });
    client.setQueryData(dossierQuery.key({ symbol: "002017", date: "2026-11-16" }), {
      symbol: "002017", name: "东信和平", date: "2026-11-16", window: ["2026-11-13", "2026-11-16"], days: [day("2026-11-13", { limit_up: true, boards: 1, label: "1板" }), day("2026-11-16", { limit_up: true, boards: 2, label: "12天6板", first_seal: "09:58:00", broken_times: 3 })],
      limit_up_count: 2, last_limit_up: null, streak: 2, theme_date: null, themes: [], dragon: [], alerts: [], sentence: "", gaps: [], generated_at: "" });
    const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/workbench?symbol=002017&date=2026-11-16"] }, createElement(AiPageProvider, null, createElement(StockPage, { route: "workbench" }))), {}, { client });
    client.clear(); // 放进去的数据带着过期计时器，不清掉这个文件要等它到点才退出
    return textOf(html);
  });
  assert.match(text, /11-16 收盘 20\.88 \+10\.01% \+1\.90/);
  assert.match(text, /涨停 2板 12天6板， ?首封 09:58 ，开板 3 次/);
  assert.match(text, /回看日 (2026-)?11-16 回到最新/, "今年的日子只写月日，手机上不折行");
  assert.doesNotMatch(text, /最新价/);
});

test("个股页：地址带的就是此刻这个交易日（⌘ 点盯盘、当天题材里的股票名）不进回看，照常有现价、能做研究和辩论", async () => {
  const today = quoteSessionDay(fallbackCalendar());
  const text = textOf(await renderPage(`/workbench?symbol=600519&date=${today}`, "workbench"));
  assert.match(text, /最新价/);
  // K 线工具条上的「逐日回看」不算（收盘后默认就是 K 线）
  assert.doesNotMatch(text, /回看日|回到最新/);
  assert.match(textOf(await renderPage(`/research?symbol=600519&date=${today}`, "research")), /跑一次研究/);
});

test("辩论数字复核：资料里找不到的数字逐个列出，算式重算不对的单独标", async () => {
  await withRenderer(async r => {
    const { buildDebateView } = await r.load("/src/verticals/finance/lib/debateModel.ts");
    const { Credibility } = await r.load("/src/verticals/finance/components/debate/DebateResult.tsx");
    const stage = (audit: object) => ({ id: "bull", label: "多方立论", text: "正文", status: "done", audit });
    const view = buildDebateView({ symbol: "600000", gaps: [], outcome: "completed", stages: [stage({ total: 6, bound: 3, derived: 0, loose: 3, unsourced: ["37.8%", "12 亿"], badMath: [{ raw: "10/4=3", stated: 3, recomputed: 2.5, percent: false }] })] });
    const text = textOf(r.html(Credibility, { view }));
    assert.match(text, /6 个数字里 3 个和资料对得上，3 个没找到出处 · 1 处算式重算对不上/);
    assert.match(text, /37\.8% · 出现在「多方立论」/);
    assert.match(text, /「10\/4=3」重算应为 2\.50/);
    const old = textOf(r.html(Credibility, { view: buildDebateView({ symbol: "600000", gaps: [], outcome: "completed", stages: [stage({ total: 2, bound: 1, derived: 0, loose: 1, badMath: [] })] }) }));
    assert.match(old, /2 个数字里 1 个和资料对得上，1 个没找到出处/, "旧后端没有原文列表时只给计数");
    assert.doesNotMatch(old, /出现在「/);
  });
});

test("任务中心打开的历史辩论：用结果页的样子，没完成写原因，数字复核照样列出", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { HistoricalDebateResult } = await r.load("/src/verticals/finance/pages/HistoricalDebate.tsx");
    const job = { id: "A", key: "debate:600000", title: "旧轮 A", status: "completed", events: [{ event: { type: "done", state: { stages: [
      { id: "bull", label: "多方立论", text: "多方正文", status: "done", audit: { total: 2, bound: 1, derived: 0, loose: 1, unsourced: ["8.8%"], badMath: [] } },
      { id: "bear", label: "空方立论", text: "", status: "failed", error: "provider_timeout:模型超时" },
    ] } } }] };
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(HistoricalDebateResult, { job })), {}));
    assert.match(text, /多方正文/);
    assert.match(text, /空方立论\s*没完成/);
    assert.doesNotMatch(text, /· (done|failed)|provider_timeout/);
    assert.match(text, /没完成的原因：模型那边超时了/);
    assert.match(text, /8\.8% · 出现在「多方立论」/);
  });
});

test("个股页头：名称、代码、报价状态在左，搜索和操作收成一条工具栏；公告来源说明收进 ⓘ", async () => {
  const html = await renderPage("/workbench?symbol=600519", "workbench");
  assert.match(html, /role="toolbar" aria-label="个股工具"/);
  assert.match(html, /aria-label="加入自选"/);
  for (const name of ["深度研究", "多空辩论"]) {
    assert.match(html, new RegExp(`role="tab"[^>]*>${name}`));
    assert.doesNotMatch(html, new RegExp(`aria-label="${name}"`), "已在栏目中的操作不再重复到工具栏");
  }
  assert.match(html, /aria-label="当日公告的来源"/);
  assert.doesNotMatch(textOf(html), /未保留当时快照/, "来源说明点开 ⓘ 才显示，不常驻");
  assert.match(html, /class="[^"]*metric-cards[^"]*"/, "报价区是指标卡");
});

test("个股页当日公告：还在取、没取到、这一天没有，三种说法分开；取到了列标题", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { StockPage } = await r.load("/src/verticals/finance/components/StockPage.tsx");
    const { dayNoticesQuery } = await r.load("/src/verticals/finance/lib/dayNotices.ts");
    const day = "2026-12-24";
    const panel = (notices: object) => {
      const client = r.queryClient();
      client.setQueryData(dayNoticesQuery.key({ day, codes: ["600519"] }), { day, items: {}, pending: [], missing: [], ...notices });
      const page = createElement(MemoryRouter, { initialEntries: [`/workbench?symbol=600519&date=${day}`] }, createElement(AiPageProvider, null, createElement(StockPage, { route: "workbench" })));
      try { return textOf(/<section data-panel="events"[\s\S]*?<\/section>/.exec(r.html(() => page, {}, { client }))![0]); } finally { client.clear(); }
    };
    assert.match(panel({ pending: ["600519"], stale: true }), /正在取公告，取到就补上…/);
    assert.match(panel({ missing: ["600519"] }), /公告没取到。 重试/);
    assert.match(panel({ items: { "600519": [] }, archive_final: true }), /这一天没有公告。/);
    assert.match(panel({ items: { "600519": [{ title: "分红公告", url: "https://static.cninfo.com.cn/a.PDF" }] } }), /2026-12-24 ?分红公告/);
  });
});

test("首访涨停池按连板高度、首封时间排列，保留缺失值和真实零", async () => {
  await withRenderer(async r => {
    const { StockPool } = await r.load("/src/verticals/finance/components/StockPage.tsx");
    const rows = [
      { name: "样本甲", code: "000001", boards: 1, first_seal: "", broken_times: null },
      { name: "样本乙", code: "000002", boards: 3, first_seal: "100305", broken_times: 0 },
      { name: "样本丙", code: "000003", boards: 3, first_seal: "09:31:12", broken_times: 2 },
    ];
    const text = textOf(r.html(StockPool, {rows, onPick(){}}));
    assert.match(text, /连板股 2 .*样本丙 .*09:31 2 .*样本乙 .*10:03 0 .*首板股 1 .*样本甲 .*— —/);
  });
});
