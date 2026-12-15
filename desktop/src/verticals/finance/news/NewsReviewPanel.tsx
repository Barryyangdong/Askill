import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { NewsReview, ThemePairing } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { backend } from "@/lib/backend";
import { cachedQuery, FINAL_TTL, isFinal, pastDay } from "@/lib/query/cached";
import { errorText } from "@/lib/query/client";
import { queryKeys } from "@/lib/query/keys";
import { DataState } from "@/components/ui/DataState";
import { cn } from "@/lib/utils";

const hm = (s: string | null | undefined) => (s ? s.slice(0, 5) : "—");
/** 消息时间 "YYYY-MM-DD HH:MM[:SS]"：当天只写时分，前一天写「昨 HH:MM」 */
const newsTime = (t: string, day: string) => (t.startsWith(day) ? t.slice(11, 16) : `${t.slice(5, 10)} ${t.slice(11, 16)}`);

function leadText(p: ThemePairing): string {
  if (!p.news.length) return "未找到对应消息";
  if (p.lead_min == null) return "消息在首板之后";
  if (p.lead_min < 60) return `早 ${p.lead_min} 分钟`;
  return `早 ${Math.floor(p.lead_min / 60)} 小时 ${p.lead_min % 60} 分`;
}

/** 一行：题材 · 涨停数 · 最早首封 · 最早一条对应消息 · 提前多久 */
export function PairingRow({ p, day }: { p: ThemePairing; day: string }) {
  const first = p.news[0];
  return (
    <li className="grid grid-cols-[minmax(0,7rem)_2.5rem_3rem_minmax(0,1fr)] items-baseline gap-x-3 py-1.5 text-body">
      <span className="truncate text-1">{p.name}</span>
      <span className="num text-right text-up">{p.limit_up}</span>
      <span className="num text-caption text-2">{hm(p.first_seal)}</span>
      <span className="min-w-0">
        {first ? (
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="num shrink-0 text-caption text-3">{newsTime(first.time, day)}</span>
            {first.url
              ? <a href={first.url} target="_blank" rel="noreferrer" className="truncate text-1 hover:underline" title={`${first.source}｜${first.title}`}>{first.title}</a>
              : <span className="truncate text-1" title={first.source}>{first.title}</span>}
            <span className={cn("shrink-0 text-caption", p.lead_min == null ? "text-3" : "text-2")}>{leadText(p)}</span>
          </span>
        ) : <span className="text-caption text-3">{leadText(p)}</span>}
      </span>
    </li>
  );
}

export function NewsReviewView({ r }: { r: NewsReview }) {
  if (!r.themes.length) return <DataState status="empty" emptyText={`${r.day} 没有可配对的涨停题材。`} />;
  return (
    <div>
      <p className="mb-1.5 text-caption text-3">
        <span className="num">{r.themes.length}</span> 个涨停题材里 <span className="num">{r.matched}</span> 个在前一交易日收盘到当天收盘之间找得到对应消息
      </p>
      {r.notes.map((n) => <p key={n} className="mb-1.5 text-caption text-warn">{n}</p>)}
      <div className="grid grid-cols-[minmax(0,7rem)_2.5rem_3rem_minmax(0,1fr)] gap-x-3 border-b border-line pb-1 text-micro text-3">
        <span>题材</span><span className="text-right">涨停</span><span>首封</span><span>最早一条对应消息</span>
      </div>
      <ul className="divide-y divide-line">
        {r.themes.map((p) => <PairingRow key={p.name} p={p} day={r.day} />)}
      </ul>
      <p className="mt-1.5 text-micro text-3">
        配对按快讯里的题材标签和题材成分股名字，程序匹配；消息在首封之前不代表是它带动的。
        <Link to="/intel/flash" className="ml-1 text-2 underline decoration-line-strong underline-offset-2 hover:text-1">看全部快讯</Link>
      </p>
    </div>
  );
}

/**
 * 收盘消息复盘的查询：公开读数，进统一缓存、浏览器记住上一次（原来组件自己取、没缓存，每次进来、折叠再展开都从「加载中」开始）。
 * 本机服务标了定稿（收盘后进了复盘数据仓）的 7 天；往日 30 分钟、跨交易阶段；当天 1 分钟（盘中快讯还在进）；一条配对都没有的 5 分钟后再看。
 */
export const newsReviewQuery = cachedQuery<NewsReview, string>({
  key: day => queryKeys.market.panel("news-review", day),
  id: day => day,
  fetch: (day, { signal }) => backend.newsReview(day, signal),
  remember: () => true,
  rememberValue: r => r.themes.length > 0,
  acrossPeriods: pastDay,
  ttl: (r, day) => r.day !== day ? 0 : isFinal(r) ? FINAL_TTL : !pastDay(day) ? 60_000 : r.themes.length ? 30 * 60_000 : 5 * 60_000,
});

/** 收盘消息复盘：当天每个涨停题材，最早一条对应快讯比首封早多久（全部由程序配对，AI 不参与） */
export function NewsReviewPanel({ day }: { day: string }) {
  const query = useQuery(newsReviewQuery.options(day));
  const r = query.data;
  if (!r && query.isError) return <DataState error={errorText(query.error)} errorTitle="消息配对没取到" />;
  if (!r) return <DataState status="loading" />;
  return <NewsReviewView r={r} />;
}
