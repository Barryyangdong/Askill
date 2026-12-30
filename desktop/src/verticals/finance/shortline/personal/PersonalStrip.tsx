import { useQuery } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { Link } from "react-router-dom";
import { ArrowUpRight, Radar } from "lucide-react";
import { callBackend } from "@/lib/backend";
import { beijingText } from "../../../../core/lib/beijingTime";
import { BAR_TEXT, barOf, briefKey, changeText, endpoint, personalPath, statusText, type Summary } from "./model";

/** 鼠标停上去看全：这条规则要的两个数 */
const titleOf = (r: Summary["rows"][number]) => r.min_sealed && r.min_up
  ? `${r.theme_name ?? "题材"}涨停达到 ${r.min_sealed} 家，同时名单里至少 ${r.min_up}${r.total ? " / " + r.total : ""} 只${BAR_TEXT[barOf(r)]}` : undefined;

/** 盯盘、复盘、今日速览上的一条：自己那几条规则今天怎么样了。不在回放、分享截图或 AI 页面上下文里混入今天的读数。 */
export function PersonalStrip({ day }: { day?: string }) {
  const query = useQuery<Summary>({
    queryKey: briefKey(day),
    staleTime: 25_000, retry: false, refetchInterval: pollEvery<Summary>((q) => !day || day === q.state.data?.today ? 60_000 : false),
    queryFn: ({ signal }) => callBackend<Summary>(endpoint + "?summary=1" + (day ? "&date=" + encodeURIComponent(day) : ""), { signal }),
  });
  if (!query.data?.rows.length || (day && day !== query.data.date)) return null;
  const route = personalPath + (day ? "?day=" + day : "");
  return <section data-capture-skip aria-label="专属盯盘" className="panel mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-caption text-2">
    <Link className="inline-flex items-center gap-1 font-medium text-1" to={route}><Radar size={14} />专属盯盘 · {(day ?? query.data.today).slice(5)}</Link>
    {query.isError ? <span>没刷新成，点开看</span> : query.data.rows.slice(0, 3).map(r =>
      <Link className="inline-flex min-w-0 flex-wrap items-center gap-2 hover:text-accent" key={r.id} title={titleOf(r)} to={route + (day ? "&" : "?") + "plan=" + encodeURIComponent(r.id) + (day && r.lost ? "&event=lost" : "")}>
        <span className="max-w-28 truncate">{r.name}</span>
        {r.at ? <>
          <span className={r.stopped ? "shrink-0 text-3" : r.met === true ? "shrink-0 text-up" : "shrink-0"}>{r.stopped ? "已停止" : statusText(r, r.closed)}</span>
          {r.sealed != null && r.up != null && <span className="shrink-0 text-3">涨停 {r.sealed} 家 · 名单 {r.up}{r.total ? " / " + r.total : ""}</span>}
          {r.first && <span className="shrink-0 text-3">{beijingText(r.first, "time")} 首次满足</span>}
          {r.changed && <span className="shrink-0 text-3">{beijingText(r.changed.at, "time")} {changeText(r.changed.met, r.changed.at === r.lost)}</span>}
        </> : <span className="shrink-0">等交易时段的行情</span>}
      </Link>)}
    <Link className="ml-auto inline-flex items-center text-accent" to={route}>{query.data.rows.length} 条{day ? "记录" : "规则"}<ArrowUpRight size={14} /></Link>
  </section>;
}
