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
  // 资料库（研报资料 + 研究记录）在侧栏只占一个入口，两页之间靠这排子导航切换
  assert.match(textOf(render('/notes')), /研报资料.*研究记录/);
  // 个股页自己有栏目（公告在「财报和事件」里）；从公告页回个股，链接带着股票
  assert.equal(textOf(render('/research?symbol=600825')), '');
  assert.match(render('/intel/filings?symbol=600825'), /href="\/workbench\?symbol=600825/);
 });
});

test("侧栏的模式：我的模式和内置模式各一行，写计划对哪天生效和一句话；当前看的那个标出来；不放金额、名单和战法", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { PanelDock } = await r.load("/src/verticals/finance/components/layout/SidebarDock.tsx");
    const { modesHomeQuery } = await r.load("/src/verticals/finance/modes/api.ts");
    const client = r.queryClient();
    const entry = (id: string, kind: string, name: string, today: object | null, today_note: string | null = null) => ({ id, kind, name, version: 1, description: null, today, today_note, record: null });
    client.setQueryData(modesHomeQuery().queryKey, {
      locked: false, open_day: null, room: 2, guest: false, statement: "",
      mine: [entry("m2", "mine", "测试模式", { day: "2026-12-19", for_day: "2026-12-22", action: "trade", text: "可以出手，2 只符合", preview: false })],
      showcase: [entry("s1", "showcase", "情绪轮动模式", { day: "2026-12-19", for_day: null, action: "rest", text: "休息（行情中性）", preview: false }), entry("intraday", "intraday", "乌江望月 · 盘中版", null)],
    });
    const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes?m=m2"] },
      createElement(PanelDock, { section: "模式", onPick: () => {} })), {}, { client });
    assert.match(textOf(html), /我的模式 全部 测试模式 12-22：可以出手，2 只符合 内置模式 情绪轮动模式 12-19 收盘后记下：休息（行情中性） 乌江望月 · 盘中版 盘中按分钟出手/);
    assert.match(html, /aria-current="page" href="\/modes\?m=m2"/);
    assert.doesNotMatch(textOf(html), /战法|分时模拟|次日候选|元/);
    client.clear();
  });
});
