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
test('模式研究的返回：去掉 runId 的报告地址回到对应那一栏；栏和选中的战法 / 模式经「返回」不丢',()=>{
 // 去掉 runId：战法报告回「战法」栏，模式报告回「模式」栏（和 router.tsx 的跳转同值）
 assert.equal(workspaceReturn('/modes/report'),'/modes?view=tactics');
 assert.equal(workspaceReturn('/modes/mode-report'),'/modes?view=modes');
 assert.equal(workspaceReturn('/modes/report/'),'/modes?view=tactics');
 assert.equal(workspaceReturn('/modes/mode-report?view=tactics'),'/modes?view=modes','别名自己定栏，地址里夹带的 view 不算');
 // 带 runId 的报告地址原样留着
 assert.equal(workspaceReturn('/modes/report/20261203-190211-a1b2c3'),'/modes/report/20261203-190211-a1b2c3');
 // 栏、选中的战法 / 预设 / 模式都留得住；不认识的栏和夹带的参数去掉
 const tactic='3f0c8a52-7d1e-4b6a-9c0d-2e5f7a8b9c10';
 const back=new URL(workspaceReturn(`/modes?view=tactics&tactic=${tactic}&lib=mine&token=secret`)!,'https://test.invalid');
 assert.equal(back.pathname,'/modes');assert.equal(back.searchParams.get('view'),'tactics');assert.equal(back.searchParams.get('tactic'),tactic);
 assert.equal(back.searchParams.get('lib'),'mine');assert.equal(back.searchParams.has('token'),false);
 assert.equal(workspaceReturn('/modes?view=tactics&preset=first_board_relay'),'/modes?view=tactics&preset=first_board_relay');
 assert.equal(workspaceReturn(`/modes?view=modes&m=${tactic}`),`/modes?view=modes&m=${tactic}`);
 assert.equal(workspaceReturn('/modes?view=hack&lib=other&m=a%20b'),'/modes');
 assert.equal(workspaceReturn('/modes?view=rules&run=r1'),'/modes?run=r1&view=rules','观察的旧地址照旧');
 // 从战法报告点进个股页：返回地址是这份报告；从战法栏点进个股页：返回到战法栏里选中的那条
 const fromReport=new URL(journeyHref('/workbench?symbol=600000','/modes/report/20261203-190211-a1b2c3',''),'https://test.invalid');
 assert.equal(fromReport.searchParams.get('returnTo'),'/modes/report/20261203-190211-a1b2c3');
 const fromTab=new URL(journeyHref('/workbench?symbol=600000','/modes',`?view=modes&m=${tactic}`),'https://test.invalid');
 assert.equal(fromTab.searchParams.get('returnTo'),`/modes?view=modes&m=${tactic}`);
 // 报告页自己带着 returnTo（从模式栏点「报告」进来）：返回回到模式栏选中的那个模式
 assert.equal(workspaceReturn(new URLSearchParams(`returnTo=${encodeURIComponent(`/modes?view=modes&m=${tactic}`)}`).get('returnTo')),`/modes?view=modes&m=${tactic}`);
});
