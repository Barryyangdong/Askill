import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import { chartRequest, ChartCache, currentChart, looksLikeAShare } from "../src/verticals/finance/lib/chartRequest.ts";

function deferred(){ let resolve:any, reject:any; const promise=new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; }
function harness(path:string, dependencies:Record<string,any>) {
  let slots:any[]=[], i=0, effects:any[]=[], pending:any[]=[];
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
  runInNewContext(js,{exports,require:req,AbortController,setTimeout,clearTimeout,Date,document:{hidden:false,addEventListener(){},removeEventListener(){}}});
  return {exports,render(fn:any,...args:any[]){i=0;pending=[];const out=fn(...args);const work=pending;pending=[];work.forEach(f=>f());return out;}};
}
const tick=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};


test('实际 K 线组件：回看切美股周线再回 A 股可操作且请求一致',async()=>{
 const calls:any[]=[];
 const runTool=(_tool:any,body:any,signal:any,policy:any)=>{const d=deferred();calls.push({body,signal,policy,...d});return d.promise;};
 // K 线走统一查询层：这里用一份极简的查询层替身——同一个查询键只取一次，「刷新」按 fresh 重取
 const cache=new Map<string,any>();
 const klineQuery={options:(p:any)=>{const req=chartRequest(p.symbol,p.period,p.adjust);return {queryKey:['kline',req.key],queryFn:({refresh}:any={})=>runTool('kline',req.body,undefined,refresh?'fresh':'prefer')};}};
 const fetchInto=(o:any,refresh:boolean)=>{const k=JSON.stringify(o.queryKey);const e=cache.get(k)??{data:undefined};e.fetching=true;cache.set(k,e);return o.queryFn({refresh}).then((d:any)=>{e.data=d;e.fetching=false;});};
 const h=harness('../src/verticals/finance/components/KlineCard.tsx',{
  '@tanstack/react-query':{useQueryClient:()=>({}),useQuery:(o:any)=>{if(o.enabled===false)return {data:undefined,isFetching:false,isError:false};const k=JSON.stringify(o.queryKey);if(!cache.has(k))void fetchInto(o,false);const e=cache.get(k);return {data:e.data,isFetching:e.fetching,isError:false};}},
  '@/lib/stockQueries':{klineQuery,filingsQuery:{options:()=>({queryKey:['filings']})}},
  '@/lib/query/cached':{forceFetch:(_c:any,o:any)=>fetchInto(o,true)},
  '../lib/chartRequest':{chartRequest,ChartCache,currentChart,looksLikeAShare},
  '@/lib/klineView':{parseKline:()=>({ok:false,error:'合成失败'}),klineOption:()=>({})},
  '@/components/ui/chartPalette':{usePalette:()=>({})},
  '../hooks/useLocalPreference':{useLocalPreference:()=>({value:{lines:[],template:'ma'},ready:true})},
  '../hooks/usePrivacyMode':{usePrivacyMode:()=>({on:false})},
  '../lib/chartEvents':{chartEvents:()=>[]},
  '../lib/chartAnnotations':{visibleChartLines:()=>[],parseChartSettings:()=>({})},
 });
 const C=h.exports.KlineCard;
 const nodes=(root:any):any[]=>{if(!root||typeof root!=='object')return [];if(Array.isArray(root))return root.flatMap(nodes);return [root,...nodes(root.props?.children)];};
 const render=(symbol:string)=>h.render(C,{symbol});
 let tree=render('600519'); assert.equal(calls[0].policy,'prefer'); calls[0].resolve({}); await tick(); tree=render('600519');
 nodes(tree).find(n=>n.type==='button'&&n.props['aria-label']==='刷新 K 线').props.onClick();
 tree=render('600519'); assert.equal(calls.at(-1).policy,'fresh'); calls.at(-1).resolve({}); await tick(); tree=render('600519');
 const replay=nodes(tree).find(n=>n.type==='button'&&n.props.children==='逐日回看'); assert.ok(replay); replay.props.onClick();
 tree=render('600519'); assert.ok(nodes(tree).some(n=>n.type==='button'&&n.props.children==='退出回看'));
 tree=render('AAPL'); assert.equal(calls.at(-1).body.period,'day');
 const toggle=nodes(tree).find(n=>n.props?.label==='周期'); toggle.props.onChange('week');
 tree=render('AAPL'); assert.equal(calls.at(-1).body.period,'week');
 tree=render('600519'); const period=nodes(tree).find(n=>n.props?.label==='周期');
 assert.equal(period.props.value,'week'); assert.equal(period.props.disabled,false); assert.equal(calls.at(-1).body.period,'week');
 assert.ok(nodes(tree).some(n=>n.type==='button'&&n.props.children==='逐日回看'));
 calls.at(-1).resolve({}); await tick();
});
