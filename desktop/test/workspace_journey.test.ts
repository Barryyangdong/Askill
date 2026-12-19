import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {journeyHref,workspaceReturn} from '../src/verticals/finance/lib/workspaceJourney.ts';
import {withRenderer,textOf} from './helpers/render.ts';
test('market → stock → review → observation preserves explicit stock, date and source',()=>{
 let current='/watch/intraday?date=2026-11-16&symbol=600000&tab=intraday';
 for(const target of ['/workbench','/shortline','/observations','/research','/notes']){
   const from=new URL(current,'https://test.invalid');
   const next=new URL(journeyHref(target,from.pathname,from.search),'https://test.invalid');
   assert.equal(next.searchParams.get('symbol'),'600000');
   assert.equal(next.searchParams.get('date'),'2026-11-16');
   assert.equal(next.searchParams.get('source'),from.pathname);
   assert.equal(workspaceReturn(next.searchParams.get('returnTo')),workspaceReturn(current));
   current=next.pathname+next.search;
 }
});
test('return rejects external targets and drops credentials; destination wins',()=>{
 for(const raw of ['https://evil.invalid','//evil.invalid','/unknown'])assert.equal(workspaceReturn(raw),null);
 assert.equal(workspaceReturn('/watch?symbol=600000&access=secret&key=secret'),'/watch?symbol=600000');
 const next=new URL(journeyHref('/workbench?symbol=000001','/watch','?symbol=600000&date=2026-02-30'),'https://test.invalid');
 assert.equal(next.searchParams.get('symbol'),'000001');assert.equal(next.searchParams.has('date'),false);
});
test('core choices and safe source return render without backend',async()=>{
 await withRenderer(async r=>{
  const {PageTabs}=await r.load('/src/verticals/finance/components/ui/PageTabs.tsx');
  const html=r.html(PageTabs,{value:'facts',label:'分析',primaryKeys:['facts'],options:[{key:'facts',label:'事实'},{key:'history',label:'历史分析'}],onChange:()=>{}});
  assert.match(textOf(html),/历史分析/);assert.doesNotMatch(html,/<select|<details/);
  const {WorkspaceJourney}=await r.load('/src/verticals/finance/components/WorkspaceJourney.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const render=(route:string)=>r.html(()=>createElement(MemoryRouter,{initialEntries:[route]},createElement(WorkspaceJourney)),{});
  const source='/workbench?symbol=600000&date=2026-11-16&tab=debate&group=2&key=secret';
  const journey=render(`/shortline?symbol=600000&returnTo=${encodeURIComponent(source)}`);
  assert.match(textOf(journey),/返回个股/);
  const links=[...journey.matchAll(/href="([^"]+)"/g)].map(m=>m[1]!.replaceAll('&amp;','&'));
  assert.deepEqual(links,['/workbench?symbol=600000&date=2026-11-16&tab=debate']);
  for(const route of ['/shortline','/shortline?returnTo=https%3A%2F%2Fevil.invalid','/shortline?returnTo=%2Funknown','/shortline?symbol=600000&returnTo=%2Fshortline%3Fsymbol%3D600000']){
   assert.equal(render(route),'');
  }
 });
});
test('模式的返回：去掉 runId 的报告地址回交易模式；选中的战法 / 模式经「返回」不丢；旧参数照认',()=>{
 // 去掉 runId：报告统一回交易模式（和 router.tsx 的跳转同值）
 assert.equal(workspaceReturn('/modes/report'),'/modes');
 assert.equal(workspaceReturn('/modes/mode-report'),'/modes');
 assert.equal(workspaceReturn('/modes/report/'),'/modes');
 // 带 runId 的报告地址原样留着
 assert.equal(workspaceReturn('/modes/report/20261203-190211-a1b2c3'),'/modes/report/20261203-190211-a1b2c3');
 // 战法库选中的战法 / 预设、我的模式选中的模式都留得住；不认识的值和夹带的参数去掉
 const tactic='3f0c8a52-7d1e-4b6a-9c0d-2e5f7a8b9c10';
 const back=new URL(workspaceReturn(`/modes/tactics?tactic=${tactic}&lib=mine&token=secret`)!,'https://test.invalid');
 assert.equal(back.pathname,'/modes/tactics');assert.equal(back.searchParams.get('tactic'),tactic);
 assert.equal(back.searchParams.get('lib'),'mine');assert.equal(back.searchParams.has('token'),false);
 assert.equal(workspaceReturn('/modes/tactics?preset=first_board'),'/modes/tactics?preset=first_board');
 assert.equal(workspaceReturn('/modes/tactics?new=1&m=x'),'/modes/tactics?new=1','战法库不认 m');
 assert.equal(workspaceReturn(`/modes?m=${tactic}`),`/modes?m=${tactic}`);
 assert.equal(workspaceReturn('/modes?view=hack&lib=other&m=a%20b'),'/modes');
 // 2026-12-04 以前的参数照认（旧记录里的来源链接还能打开），打开后由路由落到新地址
 assert.equal(workspaceReturn('/modes?view=rules&run=r1'),'/modes?run=r1&view=rules');
 // 从战法报告点进个股页：返回地址是这份报告；从我的模式点进个股页：返回到选中的那个模式
 const fromReport=new URL(journeyHref('/workbench?symbol=600000','/modes/report/20261203-190211-a1b2c3',''),'https://test.invalid');
 assert.equal(fromReport.searchParams.get('returnTo'),'/modes/report/20261203-190211-a1b2c3');
 const fromTab=new URL(journeyHref('/workbench?symbol=600000','/modes',`?m=${tactic}`),'https://test.invalid');
 assert.equal(fromTab.searchParams.get('returnTo'),`/modes?m=${tactic}`);
 const fromLib=new URL(journeyHref('/workbench?symbol=600000','/modes/tactics',`?preset=first_board&lib=preset`),'https://test.invalid');
 assert.equal(fromLib.searchParams.get('returnTo'),'/modes/tactics?preset=first_board&lib=preset');
});

test('交易模式保留详情和来源报告，过滤无关跳转地址',()=>{
 const report='/modes/report/20261203-190211-a1b2c3';
 const context='?m=m1&pane=rules&sourceRun=20261203-190210-a1b2c3';
 assert.equal(workspaceReturn(report+context+'&returnTo=https://example.org'),report+context);
 assert.equal(workspaceReturn(report+'?sourceRun=invalid&tactic=t1'),report);
 assert.equal(workspaceReturn('/modes?m=m1&pane=daily&version=2&tactic=t1'),'/modes?m=m1&pane=daily&version=2&tactic=t1');
});
