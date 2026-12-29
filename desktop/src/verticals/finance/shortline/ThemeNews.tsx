import { useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, withSignal, type Envelope } from "@/lib/backend";
import { cachedQuery, keepStale, readReply, refreshQueries, serverStale } from "@/lib/query/cached";
import { dayNoticesQuery } from "@/lib/dayNotices";
import { queryKeys } from "@/lib/query/keys";

type Member = { code: string; name?: string };
type Article = { date: string; title: string; link: string; source: string; code?: string };

/** 华尔街见闻的快讯 → 那天收盘前的几条 */
export function themeArticles(envelope: Envelope, day: string): Article[] {
  const rows: Article[] = [];
  for (const e of envelope.evidence) {
    if (e.period !== day || e.field !== "market_news_title" || typeof e.value !== "string") continue;
    const url = /(?:^|;\s*)url=(https:\/\/(?:www\.)?wallstreetcn\.com\/[^;\s]+)/.exec(e.note ?? "")?.[1];
    const time = /(?:^|;)time=(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(e.note ?? "")?.[1];
    if (!url || !time?.startsWith(day) || time > day + " 15:00:00") continue;
    const title = e.value.replace(/<[^>]*>/g, "").trim();
    if (title) rows.push({ date: time, title, link: url, source: "华尔街见闻" });
  }
  return rows;
}

/** 某日收盘前的 A 股快讯（最多翻三页） */
const newsQuery = cachedQuery<Article[], string>({
  key: day => queryKeys.market.theme("news", day),
  id: day => day,
  fetch: async (day, { signal }) => {
    // 先读消息台存档（三源合流、和市场资讯同一份）；那天没存档（工作台没开着）再翻华尔街见闻
    try {
      const desk = await backend.newsDesk({ day }, signal);
      const rows = desk.items.filter(i => i.time.startsWith(day) && i.time <= day + " 15:00:00" && /^https:\/\//.test(i.url))
        .map(i => ({ date: i.time, title: i.title, link: i.url, source: i.also.length ? `${i.source}（另有 ${i.also.join("、")}）` : i.source }));
      if (rows.length || serverStale(desk)) return keepStale(desk as { stale?: boolean }, rows);
    } catch (e) { if (signal?.aborted) throw e; }
    let cursor = Math.floor(Date.parse(day + "T15:00:01+08:00") / 1000);
    const rows: Article[] = [];
    let stale = false;
    for (let page = 0; page < 3; page++) {
      const reply = await withSignal(signal, () => backend.fetch("wscn_lives", { args: { channel: "a-stock-channel", limit: 30, cursor } }));
      const { articles, next } = readReply(reply, ({ envelope }) => {
        if (envelope.status === "failed") throw new Error("A 股快讯暂不可用");
        return { articles: themeArticles(envelope, day), next: Number(envelope.extra?.next_cursor) };
      });
      stale ||= reply.stale === true;
      rows.push(...articles);
      if (!Number.isFinite(next) || next <= 0 || next >= cursor || next < Date.parse(day + "T00:00:00+08:00") / 1000) break;
      cursor = next;
    }
    return keepStale({ stale }, rows);
  },
  ttl: () => 3600000,
  acrossPeriods: true,
  remember: () => true,
  rememberValue: rows => rows.length > 0,
});

/** 本机有没有这一天的题材快讯可以直接摆（题材页按它决定消息那一章要不要等滚到附近才挂） */
export const hasThemeNews = (day: string) => newsQuery.has(day);

export function ThemeNews({ day, name, members }: { day: string; name: string; members: readonly Member[] }) {
  return <NewsList key={day + ":" + name} day={day} name={name} members={members} />;
}

/** 成分股公告一次看几只：一个请求一批，「查看更多」再要下一批，看过的不重取（批内排好序，成分股盘中换了先后也还是同一份） */
const PAGE = 4;

function NewsList({ day, name, members }: { day: string; name: string; members: readonly Member[] }) {
  const [limit, setLimit] = useState(PAGE);
  const client = useQueryClient();
  const stocks = new Map(members.filter(m => /^\d{6}$/.test(m.code)).map(m => [m.code, m.name]));
  const all = [...stocks.keys()];
  const batches = Array.from({ length: Math.ceil(Math.min(limit, all.length) / PAGE) }, (_, i) => all.slice(i * PAGE, (i + 1) * PAGE).sort());
  const news = useQuery(newsQuery.options(day));
  const notices = useQueries({ queries: batches.map(codes => dayNoticesQuery.options({ day, codes })) });
  /** 这一批里没取到的：整个请求失败、手上又没有上次的，就是整批 */
  const lost = (i: number) => notices[i]!.data ? notices[i]!.data!.missing : notices[i]!.isError ? batches[i]! : [];
  const label = (code: string) => stocks.get(code) || code;
  const missing = [...(news.isError ? ["快讯"] : []), ...batches.flatMap((_, i) => lost(i).map(label))];
  const pending = notices.flatMap(r => r.data?.pending ?? []).map(label);
  // 「重试」只重取没取到的那几份
  const retry = () => {
    if (news.isError) void news.refetch();
    batches.forEach((codes, i) => { if (lost(i).length) void refreshQueries(client, { queryKey: dayNoticesQuery.key({ day, codes }), exact: true }); });
  };
  const filed: Article[] = notices.flatMap(r => Object.entries(r.data?.items ?? {}).flatMap(([code, rows]) =>
    rows.map(row => ({ date: day, title: row.title, link: row.url, source: "巨潮资讯", code }))));
  const current = { articles: [...news.data ?? [], ...filed], loading: news.isPending || notices.some(r => r.isPending) };
  const terms = [name, ...all, ...stocks.values()].filter((s): s is string => !!s?.trim() && s.trim().length >= 2);
  const unique = new Map<string, Article>();
  for (const row of current.articles) {
    if (row.code || terms.some(term => row.title.includes(term))) unique.set(row.link, row);
  }
  const sorted = [...unique.values()].sort((a, b) => b.date.localeCompare(a.date));
  return <section className="glass min-w-0 space-y-2 p-4">
    <h3 className="text-sm font-semibold">题材消息与成分股公告</h3>
    <p className="text-xs text-muted-foreground">{day} · 当日收盘前的 A 股快讯（和市场资讯同一份存档；那天没存档时取华尔街见闻最多 90 条），按题材、股票名称或代码匹配。每股最多 30 条同日公告，含盘后披露。</p>
    {sorted.length > 0 && <ul className="divide-y divide-border/60">{sorted.map(row =>
      <li key={row.link} className="space-y-1 py-2"><a href={row.link} target="_blank" rel="noreferrer" className="text-sm hover:text-1 hover:underline">{row.title}</a>
        <p className="text-xs text-muted-foreground">{row.source} · {row.date}{row.code && " · " + (stocks.get(row.code) || row.code)}</p>
      </li>)}</ul>}
    {current.loading && <p role="status" className="text-xs text-muted-foreground">正在读取所选日期的快讯与公告…</p>}
    {!current.loading && !!pending.length && <p role="status" className="text-xs text-muted-foreground">{pending.join("、")}的公告正在取，取到就补上。</p>}
    {!current.loading && !pending.length && sorted.length === 0 && <p role="status" className="text-xs text-muted-foreground">已读取的记录中未匹配到相关消息。</p>}
    {!!missing.length && <p className="text-xs text-warning">未取得：{missing.join("、")} <button type="button" onClick={retry} className="text-1 underline-offset-2 hover:underline">重试</button></p>}
    {stocks.size > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="text-xs text-2 underline-offset-2 hover:text-1 hover:underline">查看更多成分股公告（已选 {limit} / {stocks.size}）</button>}
  </section>;
}
