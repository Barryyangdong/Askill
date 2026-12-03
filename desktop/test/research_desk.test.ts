// 「研究」栏目重做后的界面行为：渲染出来断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

async function page(r: any, path: string, file: string, name: string, routePath?: string) {
  const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const mod = await r.load(file);
  const el = routePath
    ? createElement(Routes, null, createElement(Route, { path: routePath, element: createElement(mod[name]) }))
    : createElement(mod[name]);
  return textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(AiPageProvider, null, el)), {}));
}

test("产业链：板块页左侧列全部板块，右侧是研究步骤；AI 算力下挂着 GPU 租金信号", async () => {
  await withRenderer(async (r) => {
    const steps = await page(r, "/sectors/hbm", "/src/verticals/finance/pages/SectorDetail.tsx", "SectorDetail", "/sectors/:key");
    assert.match(steps, /产业链/);
    assert.match(steps, /人形机器人.*AI 算力.*HBM/, "左侧列出全部板块");
    assert.match(steps, /让 AI 一步步梳理这个板块/);
    assert.match(steps, /发给 Agent|复制/);
    assert.doesNotMatch(steps, /产业信号/, "没有挂信号的板块不显示信号切换");

    const signal = await page(r, "/sectors/ai-computing?view=signal", "/src/verticals/finance/pages/SectorDetail.tsx", "SectorDetail", "/sectors/:key");
    assert.match(signal, /研究步骤/);
    assert.match(signal, /产业信号 · GPU 租金/);
    assert.match(signal, /正在取数据/, "信号视图首屏是读取状态，不是空态");
    assert.doesNotMatch(signal, /让 AI 一步步梳理这个板块/);

    const missing = await page(r, "/sectors/nope", "/src/verticals/finance/pages/SectorDetail.tsx", "SectorDetail", "/sectors/:key");
    assert.match(missing, /没有这个板块/);
  });
});

test("产业信号独立页撤掉：旧地址跳到 AI 算力的信号视图；产业链不再挂子导航", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { Signals } = await r.load("/src/verticals/finance/pages/Signals.tsx");
    // SSR 里 <Navigate> 不会真的跳，直接看它要跳去哪
    assert.equal(Signals().props.to, "/sectors/ai-computing?view=signal");

    const { WorkspaceNavigation } = await r.load("/src/verticals/finance/components/WorkspaceNavigation.tsx");
    const nav = r.html(() => createElement(MemoryRouter, { initialEntries: ["/sectors/hbm"] }, createElement(WorkspaceNavigation)), {});
    assert.equal(textOf(nav), "");
  });
});

test("模式研究：战法、模式和观察三个视图；观察里经典战法和我的规则都在，条件只在条件筛选里写，能存成模式规则", async () => {
  await withRenderer(async (r) => {
    const home = await page(r, "/modes", "/src/verticals/finance/pages/ModeStudio.tsx", "ModeStudio");
    assert.match(home, /模式研究/);
    assert.match(home, /战法 模式 观察/, "分段是「战法 / 模式 / 观察」");
    assert.match(home, /正在读取战法/, "默认落到战法");
    assert.doesNotMatch(home, /正在读取自定义模式与版本|正在读取模式…/, "默认不在观察");

    // 观察：原来的「我的规则」和三条「经典战法」都还在；旧地址 view=patterns / view=rules 落到这里
    for (const path of ["/modes?view=watch", "/modes?view=patterns", "/modes?view=rules"]) {
      const watch = await page(r, path, "/src/verticals/finance/pages/ModeStudio.tsx", "ModeStudio");
      assert.match(watch, /我的规则/, path);
      assert.match(watch, /正在读取自定义模式与版本/, path);
      assert.match(watch, /经典战法/, path);
      assert.match(watch, /正在读取模式…/, `${path}：经典战法的面板在加载`);
      assert.doesNotMatch(watch, /正在读取战法/, path);
      assert.doesNotMatch(watch, /保存规则版本|一句话生成条件草稿/, "模式研究里不再有第二套条件表单");
    }

    const screen = await page(r, "/candidates", "/src/verticals/finance/pages/Candidates.tsx", "Candidates");
    assert.match(screen, /条件筛选/);
    assert.match(screen, /填进条件/);
    assert.match(screen, /存成模式规则/);
    assert.match(screen, /开始核对/);
  });
});

test("规则条件和筛选表单互转不丢字段，条件写成一行人话", async () => {
  const c = await import("../src/verticals/finance/lib/candidates.ts");
  const m = await import("../src/verticals/finance/lib/modeStudio.ts");
  const query = { universe: "hs300", exclude_st: "1", amount_min: "1", volume_ratio_min: "1.5", change_pct_max: "-3" };
  const form = c.modeQueryToForm(query);
  assert.equal(form.universe, "hs300");
  assert.equal(form.ranges.amount.min, "1");
  assert.deepEqual(c.formToModeQuery(form), query);
  assert.equal(c.formToModeQuery({ ...form, excludeSt: false }).exclude_st, "0");
  assert.equal(m.describeModeQuery(query), "沪深300 · 非 ST · 涨跌幅（%） ≤ -3 · 量比 ≥ 1.5 · 成交额（亿元） ≥ 1");
  const rules = [{ id: "a", version: 1 }, { id: "a", version: 2 }, { id: "b", version: 1 }] as any;
  assert.deepEqual(m.latestRules(rules).map((x: any) => `${x.id}${x.version}`), ["a2", "b1"]);
});

test("资料库：研报资料和研究记录挂同一排子导航；研报页首屏是列表读取状态，上传收进顶栏按钮", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { WorkspaceNavigation } = await r.load("/src/verticals/finance/components/WorkspaceNavigation.tsx");
    for (const path of ["/notes", "/my-reports"]) {
      const nav = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(WorkspaceNavigation)), {}));
      assert.match(nav, /研报资料.*研究记录/);
    }
    const modes = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes"] }, createElement(WorkspaceNavigation)), {}));
    assert.match(modes, /模式研究.*条件筛选.*历史验证/);

    const reports = await page(r, "/my-reports", "/src/verticals/finance/pages/MyReports.tsx", "MyReports");
    assert.match(reports, /研报资料/);
    assert.match(reports, /上传研报/);
    assert.match(reports, /材料任务/);
    assert.doesNotMatch(reports, /开始任务/, "没勾选资料时材料任务只占一行");
    assert.match(reports, /正在读取本地资料库/);

    const notes = await page(r, "/notes", "/src/verticals/finance/pages/Notes.tsx", "Notes");
    assert.match(notes, /研究记录/);
    assert.match(notes, /正在同步研究记录/);
  });
});
