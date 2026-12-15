import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CachedQuery } from "@/lib/query/cached";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { Envelope, PageResult } from "@/lib/backend";
import { blockEnv, blockOf, parseBoardFlow, parseTurnover, yiText, type ReviewBlockId } from "@/lib/marketReview";
import { historicalFlow, historicalTurnover } from "@/lib/historicalFunds";
import { DataState } from "@/components/ui/DataState";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { cn } from "@/lib/utils";
import { BlockHead, Pending, fmt, pctColor, pctText, signedYi } from "./common";
import { StockLink } from "@/components/StockLink";

type Flow = ReturnType<typeof parseBoardFlow>;
type Turnover = ReturnType<typeof parseTurnover>;

/** 行业资金流向 + 个股成交额前 20 */
export type FundsPart = "flow" | "turnover";

/** only：只画其中一榜（看板格里两榜各占一格）；不给 = 两榜都画 */
export function FundsCards({ flow: F, turnover: TV, page, flowDone, turnoverDone, flowError, turnoverError, only }: {
  flow: Flow; turnover: Turnover; page: PageResult | null;
  flowDone: boolean; turnoverDone: boolean; flowError?: string; turnoverError?: string; only?: FundsPart;
}) {
  const flowIn = F ? F.rows.filter((x) => x.net !== null && x.net > 0).slice(0, 8) : [];
  const flowOut = F ? F.rows.filter((x) => x.net !== null && x.net < 0).sort((a, b) => a.net! - b.net!).slice(0, 8) : [];
  const peak = Math.max(1,...[...flowIn,...flowOut].map(x=>Math.abs(x.net ?? 0)));
  const turnoverPeak = Math.max(1,...(TV?.rows ?? []).map(x=>x.amount ?? 0));
  const hasIndustry = !!TV?.rows.some((r) => r.industry);
  const hasMcap = !!TV?.rows.some((r) => r.mcap !== null);
  return <>
    {only !== "turnover" && <Panel className="mb-2">
      <BlockHead title={`行业资金流向${F ? `(${F.source}口径)` : ""}`} page={page} id="board_flow" date={F?.date ?? null} />
      {flowError ? <DataState error={flowError} errorTitle="行业资金没取到" />
        : !F || F.rows.length === 0 ? <Pending page={page} id="board_flow" done={flowDone} skeleton="table" /> : (
        <div className="rv-flow">
          {[
            { title: "净流入居前", icon: TrendingUp, rows: flowIn },
            { title: "净流出居前", icon: TrendingDown, rows: flowOut },
          ].map((col) => (
            <div key={col.title}>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-caption font-medium text-2"><col.icon className="h-3.5 w-3.5 text-3" /> {col.title}</h4>
              {col.rows.length === 0 ? <p className="text-caption text-3">所列样本中暂无{col.title.slice(0, 3)}行业</p> : (
                <ul>
                  {col.rows.map((s, i) => (
                    <li key={s.name} className="rv-flow-line">
                      <span className="num w-5 text-caption text-3">{i + 1}</span>
                      <span className="flex-1 truncate text-1" title={s.leader ? `领涨 ${s.leader}` : undefined}>{s.name}</span>
                      <span className={cn("num text-caption", pctColor(s.pct))}>{pctText(s.pct)}</span>
                      <span className={cn("num text-caption", pctColor(s.net))}>
                        <i aria-hidden style={{width:100*Math.abs(s.net ?? 0)/peak+"%"}}/>{signedYi(s.net)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      {F && <p className="mt-2 text-micro text-3">{F.source === "新浪" ? "新浪按其行业分类统计，净额为流入减流出。" : F.source === "东财" ? "东财主力净额按超大单和大单统计。" : "大波浪按申万一级行业汇总，该榜只展示净额两端的行业。"}
        {F.source === "大波浪·申万一级" && F.date && <a className="ml-2 text-2 underline-offset-2 hover:text-1 hover:underline" href={`https://www.yyqyx.com/moneyflow/${encodeURIComponent(F.date)}`} target="_blank" rel="noreferrer">当日来源</a>}
      </p>}
    </Panel>}

    {only !== "flow" && <Panel className="mb-2">
      <BlockHead title="个股成交额前 20" page={page} id="turnover" date={TV?.date ?? null} />
      {turnoverError ? <DataState error={turnoverError} errorTitle="成交额榜没取到" />
        : !TV || TV.rows.length === 0 ? <Pending page={page} id="turnover" done={turnoverDone} skeleton="table" /> : (
        <div className="rv-rank-table overflow-x-auto">
          <table className="data-table w-full text-body">
            <thead>
              <tr className="border-b border-line text-left text-caption text-3">
                {["#", "名称", "价格", "涨跌", "成交额", ...(hasMcap ? ["总市值"] : []), ...(hasIndustry ? ["行业"] : [])].map((h) => <th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {TV.rows.map((s, i) => (
                <tr key={s.code} className="border-b border-line">
                  <td className="px-2 py-1.5 num text-caption text-3">{i + 1}</td>
                  <td className="whitespace-nowrap px-2 py-1.5"><StockLink code={s.code} name={s.name || s.code} /> <span className="font-mono text-micro text-3">{s.code}</span></td>
                  <td className="px-2 py-1.5 num">{fmt(s.price)}</td>
                  <td className="px-2 py-1.5"><Num value={s.pct} unit="%" signed colorBy="sign" /></td>
                  <td className="rv-scale whitespace-nowrap px-2 py-1.5 num text-right">
                    {s.amount != null && s.amount > 0 && <i aria-hidden style={{width:100*s.amount/turnoverPeak+"%"}}/>}
                    {yiText(s.amount)}
                  </td>
                  {hasMcap && <td className="whitespace-nowrap px-2 py-1.5 num text-2">{yiText(s.mcap)}</td>}
                  {hasIndustry && <td className="whitespace-nowrap px-2 py-1.5 text-caption text-2">{s.industry}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>}
  </>;
}

/** 历史日的一张排名：当日归档里有就直接用（不再取），否则按日取 */
function useHistoricalRanking<T extends {date: string | null; rows: unknown[]}>(
  loader: {query: CachedQuery<{ data: T; complete: boolean }, string>},
  day: string, archived?: T | null,
) {
  const hasArchive = archived?.date === day && archived.rows.length > 0;
  const query = useQuery({ ...loader.query.options(day), enabled: !hasArchive });
  const data = query.data?.data;
  const error = query.isError ? (query.error instanceof Error ? query.error.message : String(query.error)) : "";
  return {data: data?.date === day ? data : archived?.date === day ? archived : null, error};
}

/** 只认这一天核验过的收盘块（盘中快照、别的日子的都不算） */
export function verifiedEnvelope(page: PageResult | undefined, id: ReviewBlockId, day: string): Envelope | undefined {
  if (!page || page.context.review_date !== day || page.context.live || blockOf(page, id)?.business_date !== day) return undefined;
  return blockEnv(page, id);
}

/** 历史日的资金两榜：按日单独取；有当日归档就直接用 */
export function HistoricalFundsCards({day, archived, only}: {day: string; archived?: PageResult; only?: FundsPart}) {
  const flowEnv = verifiedEnvelope(archived, "board_flow", day);
  const turnoverEnv = verifiedEnvelope(archived, "turnover", day);
  const flowArchive = useMemo(() => parseBoardFlow(flowEnv), [flowEnv]);
  const turnoverArchive = useMemo(() => parseTurnover(turnoverEnv), [turnoverEnv]);
  const flow = useHistoricalRanking(historicalFlow, day, flowArchive);
  const turnover = useHistoricalRanking(historicalTurnover, day, turnoverArchive);
  return <FundsCards flow={flow.data} turnover={turnover.data} page={null}
    flowDone={Boolean(flow.data || flow.error)} turnoverDone={Boolean(turnover.data || turnover.error)}
    flowError={flow.error} turnoverError={turnover.error} only={only} />;
}
