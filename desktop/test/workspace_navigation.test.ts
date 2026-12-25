import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
test('stock actions preserve the selected stock; mode pages have no sub-navigation',async()=>{
 await withRenderer(async r=>{
  const {WorkspaceNavigation}=await r.load('/src/verticals/finance/components/WorkspaceNavigation.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const render=(route:string)=>r.html(()=>createElement(MemoryRouter,{initialEntries:[route]},createElement(WorkspaceNavigation)),{});
  // 个股页自己有栏目，不再挂这排子导航；从个股跳到公告与新闻时，这排用来回到个股各栏目
  assert.equal(textOf(render('/research?symbol=600825')),'');
  const stock=render('/intel/filings?symbol=600825');
  assert.match(textOf(stock),/行情/);assert.match(stock,/\/debate\?symbol=600825/);
  // 模式那排子导航（模式研究 / 条件筛选 / 历史验证 / 观察条件）2026-12-04 删了：侧栏「模式」一级已经列全
  for(const route of ['/modes','/modes?m=m1&pane=daily&preset=first_board','/modes?new=1','/modes/tactics','/backtest?mode=example&version=2','/observations?symbol=600825'])assert.equal(textOf(render(route)),'',route);
 });
});

test('个股页返回市场保留当前工作区股票',async()=>{
 await withRenderer(async r=>{
  const {WorkspaceNavigation}=await r.load('/src/verticals/finance/components/WorkspaceNavigation.tsx');
  const {WorkspaceContextScope}=await r.load('/src/verticals/finance/components/WorkspaceLink.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const html=r.html(()=>createElement(MemoryRouter,{initialEntries:['/intel/filings?symbol=600825']},createElement(WorkspaceContextScope.Provider,{value:{symbol:'600825'}},createElement(WorkspaceNavigation))),{});
  assert.match(html,/href="\/watch\?symbol=600825&amp;source=[^"]+"[^>]*>市场总览/);
 });
});

test('普通入口不再重复侧栏；个股入口携带股票直达公告', async () => {
 await withRenderer(async r => {
  const {WorkspaceNavigation} = await r.load('/src/verticals/finance/components/WorkspaceNavigation.tsx');
  const {MemoryRouter} = await r.load('react-router-dom');
  const render = (route:string) => r.html(() => createElement(MemoryRouter, {initialEntries:[route]}, createElement(WorkspaceNavigation)), {});
  for (const path of ['/watch','/shortline','/distillation','/intel','/calendar','/sectors/hbm']) assert.equal(textOf(render(path)), '');
  // 研究记录是任务中心里的一个页签，资料库单独一页，两页都不挂这排子导航
  for (const path of ['/notes','/my-reports']) assert.equal(textOf(render(path)), '');
  // 个股页自己有栏目（公告在「财报和事件」里）；从公告页回个股，链接带着股票
  assert.equal(textOf(render('/research?symbol=600825')), '');
  assert.match(render('/intel/filings?symbol=600825'), /href="\/workbench\?symbol=600825/);
 });
});

test("侧栏直接打开模式中的指定战法版本，保留所在分页，不重复旧操作", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { PanelDock } = await r.load("/src/verticals/finance/components/layout/SidebarDock.tsx");
    const { tacticsViewQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const client = r.queryClient();
    client.setQueryData(tacticsViewQuery().queryKey, {
      examples: [{ id: "e1", name: "示例", version: 1 }], modes: [{
        id: "m2", name: "测试模式", version: 2, refs: [
          { index: 0, kind: "preset", id: "first_board", name: "首板", enabled: true },
          { index: 1, kind: "tactic", id: "t1", name: "我的战法", version: 3, enabled: true },
        ],
      }],
    });
    const initialEntries = ["/modes?m=m2&pane=rules&tactic=old&simulate=old&new=1&version=2"];
    const html = r.html(() => createElement(MemoryRouter, { initialEntries },
      createElement(PanelDock, { section: "模式", onPick: () => {} })), {}, { client });
    assert.match(textOf(html), /模式内战法 首板 预设 我的战法 v3/);
    assert.ok(html.includes('href="/modes?m=m2&amp;preset=first_board&amp;pane=rules"'));
    assert.ok(html.includes('href="/modes?m=m2&amp;tactic=t1&amp;version=3&amp;pane=rules"'));
    assert.doesNotMatch(html, /战法库|modes\/tactics|simulate=|new=1|tactic=old/);
    client.clear();
  });
});

test("侧栏「模式」没指名时和页面看同一套：先自己正在记账的，其次自己的第一套，没有自己的才是系统示例", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { PanelDock } = await r.load("/src/verticals/finance/components/layout/SidebarDock.tsx");
    const { tacticsViewQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const mode = (id: string, tactic: string, book: object | null = null) => ({ id, name: id, version: 1, book,
      refs: [{ index: 0, kind: "tactic", id: tactic, name: tactic, version: 1, enabled: true }] });
    const dock = (view: object, path = "/modes") => {
      const client = r.queryClient();
      client.setQueryData(tacticsViewQuery().queryKey, view);
      const html = r.html(() => createElement(MemoryRouter, { initialEntries: [path] },
        createElement(PanelDock, { section: "模式", onPick: () => {} })), {}, { client });
      client.clear();
      return textOf(html);
    };
    const examples = [mode("示例", "示例里的战法", { enabled: true })];
    const idle = mode("闲着的", "闲着的战法"), booked = mode("在记账的", "记账的战法", { enabled: true });
    assert.match(dock({ examples, modes: [idle, booked] }), /模式内战法 记账的战法/);
    assert.match(dock({ examples, modes: [idle] }), /模式内战法 闲着的战法/);
    assert.match(dock({ examples, modes: [] }), /模式内战法 示例里的战法/);
    assert.match(dock({ examples, modes: [idle, booked] }, "/modes?m=示例"), /模式内战法 示例里的战法/, "地址指名的照旧");
  });
});

test("侧栏「快讯」：后台还在取今天第一轮时写正在整理，不说这一天没有快讯；有了就列出来，真没有的照实说", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { PanelDock } = await r.load("/src/verticals/finance/components/layout/SidebarDock.tsx");
    const { newsDeskQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const { watchPollKey } = await r.load("/src/verticals/finance/shortline/useWatchPoll.ts");
    const dock = (desk: object) => {
      const client = r.queryClient();
      client.setQueryData(watchPollKey, { date: "2026-12-25", clock: "21:30:00", phase: "after", phase_label: "收盘后", trading_day: true, poll_ms: 60_000, alerts: [], notes: [] });
      client.setQueryData(newsDeskQuery().queryKey, { day: "2026-12-25", items: [], notes: [], ...desk });
      const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/watch"] },
        createElement(PanelDock, { section: "今日", onPick: () => {} })), {}, { client });
      client.clear();
      return textOf(html);
    };
    const waiting = dock({ notes: ["今天的消息正在整理，整理好就补上"] });
    assert.match(waiting, /快讯 · 12-25.*今天的消息正在整理，整理好就补上/);
    assert.doesNotMatch(waiting, /这一天还没有快讯/);
    assert.match(dock({ notes: ["这天没有存到快讯"] }), /这一天还没有快讯/);
    assert.match(dock({ items: [{ id: "n1", title: "第一条快讯", content: "", time: "2026-12-25 21:00:00", themes: [], stocks: [] }] }), /第一条快讯 21:00/);
  });
});
