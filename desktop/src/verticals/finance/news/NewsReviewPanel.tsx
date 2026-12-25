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
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** 消息时间 "YYYY-MM-DD HH:MM[:SS]"：当天只写时分，前一天写「前一日 HH:MM 已有」，隔了周末、长假的写日期 */
const newsTime = (t: string, day: string) => t.startsWith(day) ? t.slice(11, 16)
  : `${t.startsWith(dayBefore(day)) ? "前一日" : t.slice(5, 10)} ${t.slice(11, 16)} 已有`;

function leadText(p: ThemePairing, day: string): string {
  if (!p.news.length) return "未找到对应消息";
  if (!p.first_seal) return "首封时间没取到";
  // 早于复盘日的消息不可能在首封之后：没给提前量的是旧存档（那时只算当天的），不写
  if (p.lead_min == null) return p.earliest && p.earliest.slice(0, 10) < day ? "" : "在首封之后";
  if (p.lead_min < 60) return `早 ${p.lead_min} 分钟`;
  const days = Math.floor(p.lead_min / 1440), hours = Math.floor(p.lead_min % 1440 / 60);
  return days ? `早 ${days} 天 ${hours} 小时` : `早 ${hours} 小时 ${p.lead_min % 60} 分`;
}

/**
 * 一行：题材 · 涨停数 · 最早首封 · 最早一条对应消息 · 提前多久。
 * 窄屏上消息另起一行、占满宽度、最多两行（原来挤在第四栏里只露出八九个字，等于看不到）；宽屏照旧一行四栏。
 */
const ROW_COLS = "grid grid-cols-[minmax(0,1fr)_2.5rem_3rem] gap-x-3 sm:grid-cols-[minmax(0,7rem)_2.5rem_3rem_minmax(0,1fr)]";
const NEWS_TEXT = "min-w-0 max-w-full text-1 max-sm:line-clamp-2 max-sm:w-full max-sm:text-caption max-sm:text-2 sm:truncate";
export function PairingRow({ p, day }: { p: ThemePairing; day: string }) {
  const first = p.news[0];
  // 一条快讯讲几件事时标题往往是另一件：标题里没提到这个题材的，显示正文里提到它的那一句，完整标题在悬停里
  const shown = first?.quote ?? first?.title;
  return (
    <li className={cn(ROW_COLS, "items-baseline gap-y-0.5 py-1.5 text-body")}>
      <span className="truncate text-1">{p.name}</span>
      <span className="num text-right text-up">{p.limit_up}</span>
      <span className="num text-caption text-2">{hm(p.first_seal)}</span>
      <span className="col-span-3 min-w-0 sm:col-span-1">
        {first ? (
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 sm:flex-nowrap">
            {first.url
              ? <a href={first.url} target="_blank" rel="noreferrer" className={cn(NEWS_TEXT, "hover:underline")} title={`${first.source}｜${first.title}`}>{shown}</a>
              : <span className={NEWS_TEXT} title={`${first.source}｜${first.title}`}>{shown}</span>}
            <span className={cn("num text-caption sm:ml-auto sm:shrink-0", p.lead_min == null ? "text-3" : "text-2")}>{[newsTime(first.time, day), leadText(p, day)].filter(Boolean).join(" · ")}</span>
          </span>
        ) : <span className="text-caption text-3">{leadText(p, day)}</span>}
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
      <div className={cn(ROW_COLS, "border-b border-line pb-1 text-micro text-3")}>
        <span>题材<span className="sm:hidden"> · 最早一条对应消息</span></span><span className="text-right">涨停</span><span>首封</span><span className="max-sm:hidden">最早一条对应消息</span>
      </div>
      <ul className="divide-y divide-line">
        {r.themes.map((p) => <PairingRow key={p.name} p={p} day={r.day} />)}
      </ul>
      <p className="mt-1.5 text-micro text-3">
        程序按题材标签和题材成分股名字配对，首封之前、标题就写到它的优先；消息在前不代表是它带动的。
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
  key: day => queryKeys.market.panel("news-review-v2", day),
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
