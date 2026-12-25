// 「研究」栏目重做后的界面行为：渲染出来断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

async function pageHtml(r: any, path: string, file: string, name: string, routePath?: string) {
  const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const mod = await r.load(file);
  const el = routePath
    ? createElement(Routes, null, createElement(Route, { path: routePath, element: createElement(mod[name]) }))
    : createElement(mod[name]);
  return r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(AiPageProvider, null, el)), {});
}
const page = async (...a: Parameters<typeof pageHtml>) => textOf(await pageHtml(...a));

test("产业链：板块页左侧列全部板块，右侧默认是盘面；研究提示词是第三个页签；旧的信号链接写明 GPU 租金已撤", async () => {
  await withRenderer(async (r) => {
    const file = "/src/verticals/finance/pages/SectorDetail.tsx";
    const board = await page(r, "/sectors/hbm", file, "SectorDetail", "/sectors/:key");
    assert.match(board, /产业链/);
    assert.match(board, /人形机器人.*AI 算力.*HBM/, "左侧列出全部板块");
    assert.match(board, /盘面 海外产业线索 研究提示词/, "三个页签，盘面在最前");
    assert.match(board, /正在读取HBM的盘面/, "读数没到先说在读，不摆 0");
    assert.doesNotMatch(board, /查看完整提示词/, "默认不是提示词");
    assert.doesNotMatch(board, /热门|已核实环节|产业信号/, "写死的热门、重复的环节行、撤掉的信号都不常驻");

    const steps = await page(r, "/sectors/hbm?view=steps", file, "SectorDetail", "/sectors/:key");
    // 每条链都是真链接（能新窗口打开）；换一条链时留在当前页签
    assert.match(await pageHtml(r, "/sectors/hbm", file, "SectorDetail", "/sectors/:key"), /href="\/sectors\/pcb"/);
    assert.match(await pageHtml(r, "/sectors/hbm?view=steps", file, "SectorDetail", "/sectors/:key"), /href="\/sectors\/pcb\?view=steps"/);
    assert.match(steps, /读研报.*技术代际.*周期温度计/);
    assert.equal(steps.match(/查看完整提示词/g)?.length, 1, "只有当前步骤展开提示词");
    assert.equal(steps.match(/复制/g)?.length, 1, "所有步骤共享一组操作");
    assert.doesNotMatch(steps, /正在读取HBM的盘面/);

    // 旧链接 ?view=signal 落到盘面，并写明 GPU 租金为什么撤掉；平时不提
    const signal = await page(r, "/sectors/ai-computing?view=signal", file, "SectorDetail", "/sectors/:key");
    assert.match(signal, /正在读取AI 算力的盘面/);
    assert.match(signal, /「产业信号 · GPU 租金」已撤.*500\.farm.*Kalshi/);
    assert.doesNotMatch(await page(r, "/sectors/ai-computing", file, "SectorDetail", "/sectors/:key"), /产业信号/);

    const missing = await page(r, "/sectors/nope", file, "SectorDetail", "/sectors/:key");
    assert.match(missing, /没有这个板块/);
  });
});

test("产业信号独立页撤掉：旧地址跳到 AI 算力板块；产业链不再挂子导航", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { Signals } = await r.load("/src/verticals/finance/pages/Signals.tsx");
    // SSR 里 <Navigate> 不会真的跳，直接看它要跳去哪
    assert.equal(Signals().props.to, "/sectors/ai-computing");

    const { WorkspaceNavigation } = await r.load("/src/verticals/finance/components/WorkspaceNavigation.tsx");
    const nav = r.html(() => createElement(MemoryRouter, { initialEntries: ["/sectors/hbm"] }, createElement(WorkspaceNavigation)), {});
    assert.equal(textOf(nav), "");
  });
});

test("模式一级：交易模式与战法共用一页，页头一句话说明；没有三段切换，也没有观察、经典战法和条件筛选", async () => {
  await withRenderer(async (r) => {
    const mine = await page(r, "/modes", "/src/verticals/finance/tactics/ModesRoute.tsx", "ModesRoute");
    assert.match(mine, /交易模式/);
    assert.match(mine, /模式 = 战法 \+ 资金分配 \+ 模拟账户/);
    assert.match(mine, /正在读取模式…/);
    assert.doesNotMatch(mine, /战法 模式 观察|我的规则|观察快照|经典战法|盘中自动留存/);

    const lib = await page(r, "/modes/tactics", "/src/verticals/finance/tactics/ModesRoute.tsx", "TacticsRoute");
    assert.equal(lib, "", "旧地址仅重定向，不再渲染独立的战法库");
    assert.doesNotMatch(mine, /完整战法库|回战法库|战法库 · 进阶/);
  });
});

test("资料库：研报页首屏是列表读取状态，上传收进顶栏按钮；研究记录是任务中心里的一个页签", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { WorkspaceNavigation } = await r.load("/src/verticals/finance/components/WorkspaceNavigation.tsx");
    for (const path of ["/notes", "/my-reports", "/modes", "/modes/tactics", "/backtest", "/observations"]) {
      const none = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(WorkspaceNavigation)), {}));
      assert.equal(none, "", `${path} 不挂子导航`);
    }

    const reports = await page(r, "/my-reports", "/src/verticals/finance/pages/MyReports.tsx", "MyReports");
    assert.match(reports, /^资料库/);
    assert.match(reports, /上传研报/);
    assert.match(reports, /材料任务/);
    assert.doesNotMatch(reports, /开始任务/, "没勾选资料时材料任务只占一行");
    assert.match(reports, /正在读取本地资料库/);

    const notes = await page(r, "/notes", "/src/verticals/finance/pages/Notes.tsx", "Notes");
    assert.match(notes, /^任务中心 .*任务 研究记录/, "和任务共用一个页头");
    assert.match(notes, /正在同步研究记录/);
  });
});
