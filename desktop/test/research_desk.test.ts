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
    assert.match(steps, /研究步骤.*读研报.*技术代际.*周期温度计/);
    assert.equal(steps.match(/查看完整提示词/g)?.length, 1, "只有当前步骤展开提示词");
    assert.equal(steps.match(/复制/g)?.length, 1, "所有步骤共享一组操作");
    assert.doesNotMatch(steps, /产业信号/, "没有挂信号的板块不显示信号切换");

    const signal = await page(r, "/sectors/ai-computing?view=signal", "/src/verticals/finance/pages/SectorDetail.tsx", "SectorDetail", "/sectors/:key");
    assert.match(signal, /研究步骤/);
    assert.match(signal, /产业信号 · GPU 租金/);
    assert.match(signal, /正在取数据/, "信号视图首屏是读取状态，不是空态");
    assert.doesNotMatch(signal, /查看完整提示词/);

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

test("模式一级：我的模式和战法库是两页，模式标明模拟账户；没有三段切换，也没有观察、经典战法和条件筛选", async () => {
  await withRenderer(async (r) => {
    const mine = await page(r, "/modes", "/src/verticals/finance/tactics/ModesRoute.tsx", "ModesRoute");
    assert.match(mine, /我的模式/);
    assert.match(mine, /模拟账户 · 规则回测与记账/);
    assert.match(mine, /正在读取模式…/);
    assert.doesNotMatch(mine, /新建模式/, "等读取成功后再显示新建按钮");
    assert.doesNotMatch(mine, /战法 模式 观察|我的规则|观察快照|经典战法|盘中自动留存/);

    const lib = await page(r, "/modes/tactics", "/src/verticals/finance/tactics/ModesRoute.tsx", "TacticsRoute");
    assert.match(lib, /战法库/);
    assert.doesNotMatch(lib, /战法是一条买卖规则/, "说明收进帮助");
    assert.match(lib, /正在读取战法…/);
    assert.match(lib, /新增战法/, "页头工具栏");
    assert.match(lib, /AI 回测/);
    assert.doesNotMatch(lib, /战法 模式 观察|经典战法|条件筛选/);

    const { MemoryRouter } = await r.load("react-router-dom");
    const { TacticsRoute } = await r.load("/src/verticals/finance/tactics/ModesRoute.tsx");
    const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes/tactics"] }, createElement(TacticsRoute)), {});
    assert.match(html, /href="\/backtest"/, "页脚链到 AI 回测");
  });
});

test("资料库：研报资料和研究记录挂同一排子导航；研报页首屏是列表读取状态，上传收进顶栏按钮", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { WorkspaceNavigation } = await r.load("/src/verticals/finance/components/WorkspaceNavigation.tsx");
    for (const path of ["/notes", "/my-reports"]) {
      const nav = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(WorkspaceNavigation)), {}));
      assert.match(nav, /研报资料.*研究记录/);
    }
    for (const path of ["/modes", "/modes/tactics", "/backtest", "/observations"]) {
      const none = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(WorkspaceNavigation)), {}));
      assert.equal(none, "", `${path}：模式那排子导航删了，侧栏「模式」一级已经列全`);
    }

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
