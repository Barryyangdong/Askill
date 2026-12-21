import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, Radar } from "lucide-react";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { beijingText } from "../../../../core/lib/beijingTime";
import type { PersonalWatchSummary } from "../../../../../../orchestrator/src/finance/contract/personal_watch";
import { endpoint, personalPath } from "./model";

/** 仅显示已保存计划的末次状态。不在回放、分享截图或 AI 页面上下文里混入今天的读数。 */
export function PersonalStrip({day}:{day?:string}){
  const query=useQuery<PersonalWatchSummary>({
    queryKey:queryKeys.own.any("personal-watch","brief",day??"live"),
    staleTime:25_000,retry:false,refetchInterval:q=>(!day||day===q.state.data?.today)&&q.state.data?.rows.length?60_000:false,
    queryFn:({signal})=>callBackend<PersonalWatchSummary>(endpoint+"?summary=1"+(day?"&date="+encodeURIComponent(day):""),{signal}),
  });
  if(!query.data?.rows.length||(day&&day!==query.data.date))return null;
  const route=personalPath+(day?"?day="+day:"");
  return <section data-capture-skip aria-label="专属盯盘最近记录" className="panel mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-caption text-2">
    <Link className="inline-flex items-center gap-1 font-medium text-1" to={route}><Radar size={14}/>专属盯盘 · {(day??query.data.today).slice(5)}</Link>
    {query.isError?<span>刷新失败，请打开计划查看</span>:query.data.rows.slice(0,3).map(r=>
      <Link className="inline-flex min-w-0 flex-wrap items-center gap-2 hover:text-accent" key={r.id} to={route+(day?"&":"?")+"plan="+encodeURIComponent(r.id)+(day&&r.lost?"&event=lost":"")}>
        <span className="max-w-28 truncate">{r.name}{r.version?" v"+r.version:""}</span>
        {r.first&&<span>{beijingText(r.first,"time")} 满足</span>}
        {r.lost&&<span>{beijingText(r.lost,"time")} 失效</span>}
        {r.at?<><span className="shrink-0 text-3">{r.closed?"收盘":beijingText(r.at,"time")}</span>
          <span className={r.met===true?"shrink-0 text-accent":"shrink-0"}>{r.met===null?"待核":r.met?"同时满足":"未同时满足"}</span></>:<span className="shrink-0">等待采集</span>}
      </Link>)}
    <Link className="ml-auto inline-flex items-center text-accent" to={route}>查看 {query.data.rows.length} {day?"条记录":"个计划"}<ArrowUpRight size={14}/></Link>
  </section>;
}
