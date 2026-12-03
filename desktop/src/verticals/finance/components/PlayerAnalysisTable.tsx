import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { ratio, reportLabels, type Player } from "../lib/playerAnalysis";
import { watchNameOf } from "../lib/watchlist";

export const tableClass = "pa-table";
export function DataTable({labels,children,compactPlayers=false}:{labels:string[];children:ReactNode;compactPlayers?:boolean}){
  return <div className="overflow-x-auto"><table className={tableClass+(compactPlayers?" max-sm:whitespace-normal max-sm:[&_tr>:nth-child(n+5)]:hidden":"")}><thead><tr>{labels.map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
export function stockTitle(symbol:string){return [watchNameOf(symbol),symbol].filter(Boolean).join(" ");}
/** 股票名 + 等宽代码；没有名字时只显示代码 */
export function StockName({symbol}:{symbol:string}){
  const name=watchNameOf(symbol);
  return name?<>{name}<span className="code">{symbol}</span></>:<span className="font-mono">{symbol}</span>;
}
export function MemberDialog({label,ids,names,close,select}:{label:string;ids:string[];names:Map<string,Player>;close:()=>void;select:(id:string)=>void}){
  const [limit,setLimit]=useState(80);
  const rows=ids.map(id=>({id,p:names.get(id)})).sort((a,b)=>(a.p?.rank??Infinity)-(b.p?.rank??Infinity));
  return <dialog ref={el=>{if(el&&!el.open)el.showModal();}} onCancel={close} onClick={e=>{if(e.target===e.currentTarget)close();}} aria-label={label}
    className="floating m-auto max-h-[75vh] w-[min(34rem,92vw)] overflow-hidden p-0 text-1 backdrop:bg-black/50">
    <div className="flex h-11 items-center gap-2 border-b border-line px-4"><h3 className="text-body font-semibold">{label}</h3><span className="num text-caption text-3">{ids.length} 人</span>
      <button type="button" className="pa-detail-close" onClick={close} aria-label="关闭"><X size={15}/></button></div>
    <div className="max-h-[calc(75vh-2.75rem)] overflow-auto">
      {!ids.length?<p className="p-4 text-body text-3">这一格没有选手。</p>:<table className="pa-table"><thead><tr><th className="r">名次</th><th>选手</th><th>报单</th><th className="r">当日</th><th className="r">仓位</th></tr></thead><tbody>
        {rows.slice(0,limit).map(({id,p})=><tr key={id} data-row="" onClick={()=>{if(p)select(id);}} aria-disabled={!p}>
          <td className="r num muted">{p?.rank??"—"}</td>
          <td><button type="button" disabled={!p} className="text-left text-1 disabled:text-3" onClick={e=>{e.stopPropagation();if(p)select(id);}}>{p?.name??id}</button></td>
          <td className="muted">{reportLabels[p?.state??"unknown"]}</td>
          <td className="r num">{ratio(p?.dayReturn)}</td><td className="r num">{ratio(p?.exposure)}</td></tr>)}
      </tbody></table>}
      {limit<ids.length&&<div className="p-3"><button type="button" className="pa-link" onClick={()=>setLimit(n=>n+80)}>再显示 {Math.min(80,ids.length-limit)} 人</button></div>}
    </div></dialog>;
}
