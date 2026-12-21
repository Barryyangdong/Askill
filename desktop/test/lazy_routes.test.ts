import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import {matchRoutes} from 'react-router-dom';
import {WORKSPACE_PATHS,workspaceRoute,isWorkspacePath} from '../src/verticals/finance/lib/workspaceRoutes.ts';
import {workspaceReturn} from '../src/verticals/finance/lib/workspaceJourney.ts';

test('actual router retains all routes, aliases, lazy loading and exact safe return matching',()=>{
 const source=readFileSync(new URL('../src/verticals/finance/router.tsx',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 let routes:any;
 const exports:any={};
 const jsx=(type:any,props:any)=>({type,props});
 let params:Record<string,string>={};
 runInNewContext(js,{exports,require:(name:string)=>name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='react-router-dom'?{createBrowserRouter:(tree:any)=>(routes=tree),Navigate:'Navigate',useParams:()=>params}:name==='@/lib/workspaceRoutes'?{workspaceRoute}:new Proxy({},{get:(_t,key)=>key})});
 const children=routes[0].children;
 assert.deepEqual(Array.from(children,(r:any)=>r.path),[...WORKSPACE_PATHS]);
 assert.equal(typeof children.find((r:any)=>r.path==='/player-analysis')?.lazy,'function');
 // /watch/market 改成跳转（市场快照并进盘面），懒加载页面少一个；沉浸式复盘 /shortline/immersive、题材看板 /shortline/themes/immersive、
 // 今日看板 /watch/immersive、历史与统计看板 /shortline/stats/immersive 各多一个
 // 战法回测报告 /modes/report/:runId 多一个（从 /modes 的子路由提成工作台地址）；模式报告 /modes/mode-report/:runId 再多一个
 // 旧 /modes/tactics 使用懒加载的兼容路由，/candidates 仅跳转
 // 2026-12-22：收件箱 /inbox 并进「提醒」，改成跳转，少一个；模式重做，/modes/new、/modes/advanced 各多一个
 assert.equal(children.filter((r:any)=>typeof r.lazy==='function').length,37);
 assert.ok(routes[0].errorElement);assert.ok(routes[0].hydrateFallbackElement);
 const cases=[...WORKSPACE_PATHS.map(p=>p.replace(':tab','history').replace(':key','semiconductor').replace(':symbol','600519').replace(':runId','20261203-190211-a1b2c3')),'/shortline/review'];
 assert.equal(cases.length,50);
 for(const path of cases){assert.ok(matchRoutes(routes,path),path);assert.ok(isWorkspacePath(path),path);assert.ok(workspaceReturn(path),path);}
 for(const path of ['/workbench/unknown','/watch/unknown','/calendar/unknown','/shortline/history/deeper','/unknown']){assert.equal(matchRoutes(routes,path),null);assert.equal(workspaceReturn(path),null);}
 for(const [path,to,tab] of [['/','/watch',undefined],['/daily-review','/shortline',undefined],['/stock-data','/workbench',undefined],['/watchlist','/my-stocks','watch'],['/portfolio','/my-stocks','hold'],['/watch/market','/shortline',undefined],['/s','/workbench',undefined],['/modes/report','/modes/advanced',undefined],['/modes/mode-report','/modes/advanced',undefined],['/inbox','/observations','received']]){
  const route=children.find((r:any)=>r.path===path);assert.equal(route.element.props.to,to);assert.equal(route.element.props.tab,tab);
 }
 assert.equal(workspaceReturn('/watchlist?symbol=600000&tab=hold'),'/my-stocks?symbol=600000&tab=watch');
 assert.equal(workspaceReturn('/stock-data?symbol=600000'),'/workbench?symbol=600000');
 assert.equal(children.find((r:any)=>r.path==='/watch/market').element.props.set,undefined,'旧链接不带 mode：带了会经 TradingDayUrlSync 把全站钉在盘中');
 // /s/:symbol：路由给的参数已经解码过，不能再解一次（%25E4 → 「%E4」再解会抛 URIError 进错误页）
 const alias=children.find((r:any)=>r.path==='/s/:symbol').element.type;
 for(const sym of ['%E4','600519.SH','茅台']){params={symbol:sym};assert.equal(alias().props.set.symbol,sym);}
 assert.equal(workspaceReturn('/watch/market?date=2026-11-20'),'/shortline?date=2026-11-20');
 assert.equal(children.find((r:any)=>r.path==='/modes/mode-report').element.props.set,undefined,'去掉 runId 的模式报告地址回我的模式，不再带 view');
 assert.equal(typeof children.find((r:any)=>r.path==='/modes/tactics')?.lazy,'function','旧战法链接使用兼容路由');
 assert.equal(children.find((r:any)=>r.path==='/candidates').lazy,undefined,'条件筛选页删了，只剩跳转');
 assert.equal(workspaceReturn('/s/600519'),'/s/600519','统一个股页别名');
 // 从回测报告点进个股页再返回，要回得到报告
 assert.equal(workspaceReturn('/modes/report/20261203-190211-a1b2c3'),'/modes/report/20261203-190211-a1b2c3');
 assert.equal(workspaceReturn('/modes/mode-report/20261203-190211-a1b2c3'),'/modes/mode-report/20261203-190211-a1b2c3');
 assert.equal(workspaceReturn('/modes/report/a/b'),null);
});
