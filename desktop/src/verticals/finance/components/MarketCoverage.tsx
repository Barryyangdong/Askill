import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import { pollEvery } from '@/lib/query/pollRules';
import {queryKeys} from '@/lib/query/keys';
import {Link} from 'react-router-dom';
import {MarketHealth} from './MarketHealth';
import {backend} from '@/lib/backend';
import type {MarketScanView} from '../lib/marketPatterns';
import { beijingText } from '../../../core/lib/beijingTime.ts';
/** 全市场行情覆盖（公开读数）：统一查询层、只在内存里；每 5 秒重读一次（页面在后台时不读），打开状态灯时直接摆上一次读到的 */
export const marketScanKey=(q:string)=>queryKeys.market.panel('market-scan',q);
export function MarketCoverage(){
 const client=useQueryClient();
 const [busy,setBusy]=useState(false),[q,setQ]=useState(''),[refreshError,setRefreshError]=useState('');
 const read=useQuery({queryKey:marketScanKey(q),queryFn:()=>backend.marketScan(q),refetchInterval:pollEvery(5000),staleTime:4000,placeholderData:prev=>prev});
 const data:MarketScanView|null=read.data??null;
 const error=refreshError||(read.isError?'覆盖状态读取失败，已有数据可能过期':'');
 const refresh=async()=>{setBusy(true);setRefreshError('');try{client.setQueryData(marketScanKey(q),await backend.marketScanRefresh());}catch{setRefreshError('补采未完成，请查看覆盖状态');}finally{setBusy(false);}};
 return <section className="mb-4 panel p-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">全市场行情覆盖</h2><button disabled={busy||data?.running} onClick={()=>void refresh()} className="h-7 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer disabled:opacity-50">{busy||data?.running?'正在分批采集…':'立即补采'}</button></div>
 {error&&<p role="alert" className="mt-2 text-xs text-warn">{error}</p>}{!data?<p role="status" className="mt-3 text-xs">正在读取覆盖状态…</p>:<><div className="my-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">{[['源名单',`${data.coverage.listed} / ${data.coverage.expected??'待确认'}`],['60秒内报价',data.coverage.fresh],['较早报价',data.coverage.stale],['缺价 / 时间未知',`${data.coverage.missing} / ${data.coverage.unknown}`]].map(([label,value])=><div key={label} className="rounded bg-layer p-3"><span className="text-muted-foreground">{label}</span><strong className="mt-1 block text-lg tabular-nums">{value}</strong></div>)}</div>
 <p className="text-caption text-3">{data.completed_at?`最近完成 ${beijingText(data.completed_at, 'time-sec')} · ${Math.round((data.duration_ms??0)/1000)}秒 · 补回${data.repaired}只`:'尚未完成全市场扫描'} · {data.coverage.inventory_complete?'名单总数已核对':'名单覆盖尚未确认'}</p>{data.coverage.markets&&<p className="mt-2 text-caption text-3">沪 {data.coverage.markets.sh} · 深 {data.coverage.markets.sz} · 京 {data.coverage.markets.bj} · 名单为源端当前在市范围</p>}{data.error&&<p className="mt-2 text-xs text-warn">{data.error}</p>}
 {data.health&&<MarketHealth data={data.health}/>}
 {!!data.alerts?.length&&<details className="mt-3 text-xs"><summary>全市场异动 · {data.alerts.length}条</summary><p className="my-2 text-muted-foreground">来自已采集报价；重启或跨午休重新积累基线，轮询间隔内的短暂触板可能遗漏。</p><div className="max-h-60 overflow-auto">{data.alerts.map((a,i)=><p key={i} className="border-t border-line py-2">{a.ts} · <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/workbench?symbol=${a.code}`}>{a.name}</Link> · {a.kind} · {a.msg}</p>)}</div></details>}
 <details className="mt-3 text-xs"><summary className="cursor-pointer">查看行情与覆盖口径</summary><p className="my-2 text-muted-foreground">{data.source}。{data.scope_note} 后台监测开启后，开盘竞价、连续竞价及收盘竞价时每轮目标间隔{Math.round(data.cadence_ms/1000)}秒；服务需保持运行。</p><input aria-label="全市场代码或名称" placeholder="代码 / 名称" className="my-2 rounded border border-line-strong bg-selected p-2" value={q} onChange={e=>setQ(e.target.value)}/><p className="mb-2 text-muted-foreground">按成交额显示前200只 · 匹配{data.matched}只</p><div className="max-h-80 overflow-auto"><table className="w-full text-left tabular-nums"><thead><tr><th>股票</th><th>现价</th><th>涨跌幅</th><th>行情时间</th></tr></thead><tbody>{data.rows.map(r=><tr key={r.symbol} className="border-t border-line"><td className="py-2"><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/workbench?symbol=${r.symbol.slice(2)}`}>{r.name} {r.symbol.slice(2)}</Link></td><td>{r.price??'—'}</td><td>{r.pct===null?'—':`${r.pct.toFixed(2)}%`}</td><td className={r.age_ms===null||r.age_ms>60000?'text-warn':''}>{r.quote_time||'未知'}</td></tr>)}</tbody></table></div></details></>}
 </section>;
}
