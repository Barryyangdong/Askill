import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {createElement} from 'react';
import {withRenderer, textOf} from './helpers/render.ts';
import {navTitle} from '../src/verticals/finance/lib/nav.ts';
import {reviewNavigation} from '../src/verticals/finance/lib/reviewNavigation.ts';

test('已收盘与历史盘面共用目录顺序，天梯和明日验证各有一个入口', async () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/shortline-2026-10-09.json', import.meta.url), 'utf8'));
  const panels = Object.fromEntries(['emotion', 'facts', 'themes', 'firstboard', 'cycle', 'ladder']
    .map(key => [key, { state: 'done', result: fixture[key] }]));
  await withRenderer(async r => {
    const { ReviewBoard } = await r.load('/src/verticals/finance/shortline/ReviewBoard.tsx');
    const { AiPageProvider } = await r.load('/src/core/ai/pageContext.tsx');
    const { MemoryRouter } = await r.load('react-router-dom');
    const ids = ['market', 'emotion', 'relay', 'themes', 'risk', 'background'];
    for (const recentDay of [fixture.date, '2026-10-16']) {
      const html = r.html(() => createElement(MemoryRouter, {}, createElement(AiPageProvider, {}, createElement(ReviewBoard, {
        date: fixture.date, day: fixture.date, recentDay, panels, onThemes() {}, onVerify() {},
      }))), {});
      // 目录 = 吸顶条里的章节导航（页头指标带里「最高连板」那格另有一个跳天梯的链接，不算目录）
      assert.deepEqual(Array.from(html.matchAll(/<a[^>]+href="#review-([^"]+)"[^>]+data-nav="[^"]+"[^>]*>/g), m => m[1]), ids);
      assert.deepEqual(Array.from(html.matchAll(/<section[^>]+id="review-([^"]+)"[^>]+aria-labelledby="review-heading-/g), m => m[1]), ids);
      const chapters = html.split(/<section[^>]+aria-labelledby="review-heading-[^"]+"[^>]*>/);
      assert.match(chapters[3], /id="review-ladder"/);
      assert.match(chapters[5], /写明日验证/);
      assert.equal(html.match(/id="review-ladder"/g)?.length, 1);
    }
  });
});
function harness(path:string, dependencies:Record<string,any>) {
  let interval:any; let slots:any[]=[], i=0, effects:any[]=[], pending:any[]=[];
  const react = {
    useState(initial:any){const n=i++; if(!(n in slots))slots[n]=typeof initial==='function'?initial():initial; return [slots[n],(v:any)=>{slots[n]=typeof v==='function'?v(slots[n]):v;}];},
    useRef(value:any){const n=i++; return slots[n]??=( {current:value} );},
    useMemo(fn:any,deps:any[]){const n=i++;const prev=slots[n];if(!prev||deps.some((x,j)=>!Object.is(x,prev.deps[j])))slots[n]={deps,value:fn()};return slots[n].value;},
    useCallback(fn:any,deps:any[]){const n=i++;const prev=slots[n];if(!prev||deps.some((x,j)=>!Object.is(x,prev.deps[j])))slots[n]={deps,value:fn};return slots[n].value;},
    useEffect(fn:any,deps:any[]){const n=i++;const prev=effects[n];if(!prev||!deps||deps.some((x,j)=>!Object.is(x,prev.deps[j]))){pending.push(()=>{prev?.cleanup?.();effects[n]={deps,cleanup:fn()};});}},
  };
  const jsx={jsx:(type:any,props:any)=>({type,props:props??{}}),jsxs:(type:any,props:any)=>({type,props:props??{}}),Fragment:'fragment'};
  const text=readFileSync(new URL(path,import.meta.url),'utf8');
  const js=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports:any={};
  const req=(name:string)=> name==='react'?react:name==='react/jsx-runtime'?jsx:dependencies[name]??new Proxy({}, {get:(_t,k)=>k==='__esModule'?true:()=>null});
  runInNewContext(js,{exports,require:req,AbortController,URLSearchParams,setTimeout:(fn:any,ms:number)=>{const timer={fn,ms,cleared:false};dependencies.__timers?.push(timer);return timer;},clearTimeout:(timer:any)=>{if(timer)timer.cleared=true;},setInterval:(fn:any)=>{interval=fn;return 1;},clearInterval(){},Event:class {},window:{dispatchEvent(){},addEventListener(){},removeEventListener(){}},Date,document:dependencies.__document??{getElementById(){return null;},hidden:false,addEventListener(){},removeEventListener(){}}});
  return {exports,remount(){slots=[];effects=[];},poll(){interval?.();},dispose(){effects.forEach(e=>e?.cleanup?.());},render(fn:any,...args:any[]){i=0;pending=[];const out=fn(...args);const work=pending;pending=[];work.forEach(f=>f());return out;}};
}
const tick=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};

function nodes(x:any):any[]{if(!x)return [];if(Array.isArray(x))return x.flatMap(nodes);if(typeof x!=='object')return [];return [x,...nodes(x.props?.children),...nodes(x.props?.actions)];}
function words(x:any):string{if(x==null)return '';if(Array.isArray(x))return x.map(words).join(' ');if(typeof x==='object')return words(x.props?.children);return String(x);}

// 页面从全局交易日读日期（lib/tradingDay.ts usePageTradingDay，地址 ?date= 优先）；这里按地址模拟
const pageTradingDay=(params:URLSearchParams)=>({'@/lib/tradingDay':{usePageTradingDay:()=>{const d=params.get('date');return {date:d??'2026-11-16',pinned:!!d,isLatest:!d,mode:'close',latest:'2026-11-16',goLatest(){}};}}});
test('复盘页头只保留日期，页内统计和报告切换仍保留来源上下文',async()=>{
 let params=new URLSearchParams('symbol=600001&returnTo=%2Fworkbench%3Fsymbol%3D600001');
 let destination:any; let tab='history';
 const h=harness('../src/verticals/finance/pages/Shortline.tsx',{
  'react-router-dom':{useLocation:()=>({state:null}),useNavigate:()=>(to:any)=>{destination=to;},useParams:()=>({tab}),useSearchParams:()=>[params,(update:any)=>{params=update(params);}]},
  '@/shortline/useReviewDay':{
   useReviewDay:()=>({head:{day:'2026-11-16',context:{review_date:'2026-11-16',review_reason:'盘中查看上一交易日'}},defaultDay:'2026-11-16',day:'2026-11-16',
    panels:{emotion:{state:'done',result:null}},headBusy:false,bad:null,noDay:null,blocked:null}),
  },
  '@/lib/nav':{navTitle}, '@/lib/reviewNavigation':{reviewNavigation},
  '@/shortline/customize/FeedStudio':{useFeedStudio:()=>({button:null,dialog:null})},
  '../review/useFold':{useFold:(_key:string,initial:unknown)=>[initial,()=>{}]},
 ...pageTradingDay(params),
 });
 const Workspace=nodes(h.render(h.exports.Shortline)).find(n=>typeof n.type==='function')!.type;
 h.render(Workspace);await tick();const tree=h.render(Workspace);
 const header=nodes(tree).find(n=>n.props?.title==='历史与统计');assert.ok(header);assert.equal(header.props.subtitle,'盘中查看上一交易日');assert.equal(header.props.description,undefined);
 // 2026-11：日期框由顶栏交易日条接管，页头只留刷新
 const inputs=nodes(tree).filter(n=>n.type==='input'&&n.props.type==='date');assert.equal(inputs.length,0);
 assert.ok(!nodes(tree).some(n=>n.props?.label==='复盘工作区'));
 // 历史与统计是一条信息流（StatsFeed）：地址里的分页 = 打开时滚到的那一章，点目录换章写回地址（替换当前记录），来源上下文照带
 assert.ok(!nodes(tree).some(n=>n.props?.label==='统计视图'));
 const stats=nodes(tree).find(n=>n.props?.chapter==='history'&&typeof n.props?.onChapter==='function')!;
 assert.ok(stats);
 stats.props.onChapter('samples');assert.equal(destination.pathname,'/shortline/samples');assert.match(destination.search,/symbol=600001/);
 tab='weekreview';
 const ai=nodes(h.render(Workspace)).find(n=>n.props?.label==='报告类型')!;
 assert.equal(ai.props.value,'weekreview');
 assert.deepEqual(Array.from(ai.props.options,(t:any)=>t.key),['review','weekreview','verify']);
 tab='verify';
 assert.equal(nodes(h.render(Workspace)).find(n=>n.props?.label==='报告类型')!.props.value,'verify','明日验证页上切换条还在，标着自己在哪');tab='weekreview';
 ai.props.onChange('review');assert.equal(destination.pathname,'/shortline/review');assert.match(destination.search,/symbol=600001/);
 assert.ok(nodes(tree).some(n=>n.props?.date==='2026-11-16'));
 // 「同日盘中」链接删掉：顶栏交易日条的 盘中｜收盘 接管
 assert.ok(!nodes(tree).some(n=>n.props?.to==='/watch/intraday?date=2026-11-16'));
 assert.doesNotMatch(words(tree),/查看事实 →|默认看|复盘日 2026-11-16/);
 assert.equal(params.get('symbol'),'600001');assert.equal(params.get('returnTo'),'/workbench?symbol=600001');h.dispose();
});
test('默认盘面在首屏即挂载，直接打开历史链接时先校验所选日期', async () => {
  await withRenderer(async r => {
    const { Shortline } = await r.load('/src/verticals/finance/pages/Shortline.tsx');
    const { AiPageProvider } = await r.load('/src/core/ai/pageContext.tsx');
    const { MemoryRouter, Routes, Route } = await r.load('react-router-dom');
    const firstPaint = (url: string) => textOf(r.html(() =>
      createElement(MemoryRouter, { initialEntries: [url] },
        createElement(AiPageProvider, {}, createElement(Routes, {},
          createElement(Route, { path: '/shortline/:tab?', element: createElement(Shortline) })))), {}));
    assert.match(firstPaint('/shortline'), /主要指数/);
    assert.doesNotMatch(firstPaint('/shortline?date=2026-11-12'), /主要指数/);
  });
});

// 游资板块 2026-12 重构：原来的「盘面研判 / 人物档案」两级栏目换成大厅 + 每人一间房，
// 页面的落点和各栏目内容在 mentor_world.test.ts、mentor_hall.test.ts、mentor_journal.test.ts 里按渲染结果断言。
test('游资旧链接带着日期和人物落到新栏目，不会落空', async () => {
  await withRenderer(async r => {
  const { hallLocation } = await r.load('/src/verticals/finance/lib/mentorHall.ts');
  const at = (query: string) => hallLocation(new URLSearchParams(query));
  assert.deepEqual(at('mentor=sample&date=2026-11-16'), {tab:'today'});
  assert.deepEqual(at('mentor=sample&date=2026-11-16&frame=old-frame&version=old-version'), {tab:'today'});
  assert.deepEqual(at('mentor=sample&view=insight&date=2026-11-16'), {tab:'today'});
  assert.deepEqual(at('mentor=sample&view=study&tab=历史盲练'), {tab:'drill'});
  assert.deepEqual(at('mentor=sample&view=study&tab=人物原话'), {tab:'sources',seg:'quotes'});
  assert.deepEqual(at('mentor=sample&view=materials'), {tab:'sources',seg:'materials'});
  });
});
