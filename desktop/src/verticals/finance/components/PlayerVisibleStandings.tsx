import { useEffect, useMemo, useState } from "react";
import { backend } from "../lib/backend";
import { ChevronDown } from "lucide-react";
import { PlayerDistribution } from "./PlayerDistribution";
import { playerControl, ratio } from "../lib/playerAnalysis";
import { visibleDistributions, visibleHoldings, visiblePlayerList, type VisiblePlayer } from "../lib/playerVisibleStandings";

export interface VisibleDay { matchId: string; day: string; players: number }
const sortLabels = {rank:"官网总排名", dayReturn:"当日收益从高到低", totalReturn:"累计收益从高到低", exposure:"仓位从高到低"};

export function VisibleStandings({day, initiallyOpen=false}: {day: VisibleDay; initiallyOpen?:boolean}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [rows, setRows] = useState<VisiblePlayer[] | null>(null);
  const [search, setSearch] = useState(""), [sort, setSort] = useState<keyof typeof sortLabels>("rank");
  const [page, setPage] = useState(0), [retry, setRetry] = useState(0), [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setError(""); setRows(null);
    const url = "https://www.tgb.cn/spmatch/matchAll?tid=" + encodeURIComponent(day.matchId);
    backend.playerSync<{players: VisiblePlayer[]}>({action:"visibleResult", url, day:day.day}, ctl.signal)
      .then(data => { if (!ctl.signal.aborted) setRows(data.players); })
      .catch(e => { if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "读取榜单失败"); });
    return () => ctl.abort();
  }, [open, retry, day.matchId, day.day, day.players]);
  const distributions = useMemo(() => visibleDistributions(rows ?? []), [rows]);
  const list = useMemo(() => visiblePlayerList(rows ?? [], search, sort), [rows, search, sort]);
  const pages = Math.max(1, Math.ceil(list.length / 50)), current = Math.min(page, pages - 1);
  return <details open={open} className="group/standings border-t border-border text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 py-3 [&::-webkit-details-marker]:hidden">
      <span className="text-base font-semibold">官网可见榜单</span>
      <time dateTime={day.day} className="tabular-nums text-muted-foreground">{day.day}</time>
      <span className="text-xs text-muted-foreground">赛事 {day.matchId}</span>
      <span className="ml-auto whitespace-nowrap tabular-nums">{day.players.toLocaleString("zh-CN")} 名选手</span>
      <ChevronDown size={15} aria-hidden="true" className="text-muted-foreground group-open/standings:rotate-180"/>
    </summary>
    {error && <p role="alert">{error} <button className={playerControl} onClick={() => setRetry(n => n + 1)}>重试</button></p>}
    {open && !rows && !error && <p role="status">正在读取榜单…</p>}
    {rows && <div className="space-y-4 pt-2">
      <div className="player-distributions"><div className="distribution-pair">{distributions.map(({title,labels,counts}) =>
        <PlayerDistribution key={title} title={title} population={rows.length} rows={labels.map((label,i)=>({label,count:counts[i]!}))}/>
      )}</div><p className="mt-3 text-xs text-muted-foreground">统计包含官网沿用值。</p></div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4"><h3 className="mr-auto text-base font-semibold">选手名单</h3><input aria-label="搜索公开榜选手" placeholder="搜索选手名称或 ID" className={playerControl} value={search} onChange={e => {setSearch(e.target.value);setPage(0);}}/>
        <select aria-label="公开榜排序" className={playerControl} value={sort} onChange={e => {setSort(e.target.value as keyof typeof sortLabels);setPage(0);}}>
          {Object.entries(sortLabels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></div>
      {list.length ? <div className="overflow-x-auto"><table aria-label="官网选手名单" className="w-full whitespace-nowrap text-left text-sm tabular-nums [&_th]:px-2 [&_td]:px-2 [&_td]:py-2 [&_th]:font-medium [&_th]:text-muted-foreground [&_thead]:text-xs [&_tr>:nth-child(3)]:text-right [&_tr>:nth-child(4)]:text-right [&_tr>:nth-child(5)]:text-right"><thead><tr>{["总排名","选手","累计收益","当日收益","仓位","可见持仓"].map(h => <th scope="col" key={h} className="py-2">{h}</th>)}</tr></thead><tbody>
        {list.slice(current*50,(current+1)*50).map(p => <tr key={p.id} className="border-t border-border"><td className="p-2">{p.rank ?? "—"}</td><td>{p.name}</td><td>{ratio(p.totalReturn)}</td><td>{ratio(p.dayReturn)}</td><td>{ratio(p.exposure)}</td><td>{visibleHoldings(p)}</td></tr>)}
      </tbody></table></div> : <p role="status">没有匹配的选手。</p>}
      <div className="flex items-center justify-end gap-2 text-xs">{list.length} 条{pages>1 && <><button className={playerControl} disabled={!current} onClick={() => setPage(current-1)}>上一页</button>{current+1} / {pages}<button className={playerControl} disabled={current+1>=pages} onClick={() => setPage(current+1)}>下一页</button></>}</div>
    </div>}
  </details>;
}
