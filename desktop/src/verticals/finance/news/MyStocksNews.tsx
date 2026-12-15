import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { RefreshCw, Loader2, ExternalLink, AlertCircle, Star } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { StockLink } from "@/components/StockLink";
import { api, ApiError, type Announcement, type NewsItem } from "@/lib/api";
import { refreshQueries, takeRefresh } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { allFailedMessage, gatherWatchFeed } from "@/lib/watchFeed";
import { loadWatch, watchNameOf } from "@/lib/watchlist";
import { ANN_CATEGORIES, annCategory, type AnnCategory } from "@/lib/newsDesk/filters";
import { cn } from "@/lib/utils";
import { holdingCodesQuery } from "./queries";

interface FeedRow { code: string; name: string; when: string; title: string; meta?: string; url?: string; cat?: AnnCategory }
interface Feed { rows: FeedRow[]; failed: string[]; depNote?: string | null }
const MAX_ROWS = 80;


const ts = (s: string) => {
  const raw = (s || "").trim();
  let t = Date.parse(raw);
  if (Number.isNaN(t)) t = Date.parse(raw.replace(" ", "T"));
  return Number.isNaN(t) ? 0 : t;
};

/**
 * 我的票：自选 + 持仓最近的公告 / 新闻，按时间倒序合并。公告按标题分档（业绩、重大事项、风险提示、增减持、停复牌）。
 * 只做公开信息聚合，标的都是用户自己的，不预置、不推荐。
 */
export function MyStocksNews({ kind, focused, onKind }: { kind: "filings" | "news"; focused?: string; onKind: (k: "filings" | "news") => void }) {
  const client = useQueryClient();
  const [watch, setWatch] = useState<string[]>(() => (focused ? [focused] : loadWatch()));
  // 持仓里的 A 股代码。🔴 只在本机页面上用来汇总公告，不登记进页面上下文、不进 AI；查询在 own 下，只在页面内存里
  const heldRead = useQuery({ ...holdingCodesQuery, enabled: !focused });
  const held = focused ? [] : heldRead.data ?? [];
  const [cat, setCat] = useState<AnnCategory | "全部">("全部");
  const codes = focused ? [focused] : [...new Set([...watch, ...held])];
  const heldSet = new Set(held);

  const load = async (cs: string[], doRefresh: boolean): Promise<Feed> => {
    if (!cs.length) return { rows: [], failed: [] };
    const nameOf: Record<string, string> = {};
    for (const c of cs) { const n = watchNameOf(c); if (n) nameOf[c] = n; }
    try {
      const quotes = await api.quote(cs.join(","));
      for (const c of cs) if (quotes[c]?.name) nameOf[c] = quotes[c].name;
    } catch { /* 没股名就显示代码 */ }
    const out: FeedRow[] = [];
    let failed: string[];
    if (kind === "filings") {
      const g = await gatherWatchFeed<Announcement>(cs, (c) => api.announcements(c, doRefresh));
      if (g.failed.length === cs.length) throw new Error(allFailedMessage(cs.length, "的公告", g.errors));
      failed = g.failed;
      for (const { code: c, items } of g.got) for (const x of items) {
        const title = x.title.replace(/^[^:：]*[:：]/, "");
        out.push({ code: c, name: nameOf[c] || c, when: x.date, title, meta: x.type, url: x.url, cat: annCategory(title, x.type) });
      }
    } else {
      const g = await gatherWatchFeed<NewsItem>(cs, (c) => api.news(c, doRefresh));
      const dep = g.errors.find((e): e is ApiError => e instanceof ApiError && e.status === 501);
      if (dep && g.got.every((x) => !x.items.length)) return { rows: [], failed: [], depNote: dep.message };
      if (g.failed.length === cs.length) throw new Error(allFailedMessage(cs.length, "的新闻", g.errors));
      failed = g.failed;
      for (const { code: c, items } of g.got) for (const x of items) out.push({ code: c, name: nameOf[c] || c, when: x.发布时间 || "", title: x.新闻标题 || "", url: x.新闻链接 });
    }
    // 按真实时间倒序：多新闻源的时间字符串格式不统一，字典序会排乱
    out.sort((p, q) => ts(q.when) - ts(p.when));
    return { rows: out.slice(0, MAX_ROWS), failed };
  };

  // 统一查询层（own 前缀：标的是自己的自选和持仓，只在页面内存里，不进浏览器存储）：
  // 切走再回来、在公告和新闻之间来回切直接摆缓存里的；「刷新」带 refresh 让后端也重取
  const queryKey = queryKeys.own.any("my-stocks-news", kind, codes.join(","));
  const read = useQuery({
    queryKey,
    queryFn: ({ queryKey: key }) => load(codes, takeRefresh(key)),
    enabled: codes.length > 0,
    staleTime: 5 * 60_000,
  });
  const data = read.data ?? null;
  const why = read.isError ? (read.error instanceof Error ? read.error.message : String(read.error)) : null;
  const loading = codes.length > 0 && !data && read.isFetching;
  const refreshing = Boolean(data) && read.isFetching;
  const err = data ? null : why;
  const staleNote = data && why ? `刷新没成功（${why}）——下面仍是上一次的存档` : null;
  const depNote = data?.depNote ?? null;
  const rerun = () => { void refreshQueries(client, { queryKey, exact: true }); };
  const all = data?.rows ?? [];
  const rows = kind === "filings" && cat !== "全部" ? all.filter((r) => r.cat === cat) : all;
  const failed = data?.failed ?? [];
  const what = kind === "filings" ? "公告" : "新闻";
  const refresh = () => {
    const cs = focused ? [focused] : loadWatch();
    if (cs.join(",") !== watch.join(",")) setWatch(cs); else rerun();
    if (!focused) void client.invalidateQueries({ queryKey: holdingCodesQuery.queryKey, exact: true });
  };
  const counts = new Map<AnnCategory, number>();
  for (const r of all) if (r.cat) counts.set(r.cat, (counts.get(r.cat) ?? 0) + 1);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-1.5 text-caption text-3">
          <Star className="h-3.5 w-3.5" strokeWidth={1.75} />
          {focused ? `当前股票 ${focused}` : `自选 ${watch.length} 只${held.length ? ` · 持仓 ${held.length} 只` : ""}（合并后 ${codes.length} 只）`} · 共 {all.length} 条{what}
          {refreshing && all.length > 0 && <span className="inline-flex items-center gap-1 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2"><Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）</span>}
          {loading && <span className="text-micro">正在取，这一页还没有存档…</span>}
          {staleNote && <span className="text-micro text-warn">{staleNote}</span>}
        </span>
        <div className="flex items-center gap-2">
          <Tabs variant="segment" size="sm" label="来源" value={kind} onChange={onKind} options={[{ key: "filings", label: "公告" }, { key: "news", label: "新闻" }]} />
          <Button size="sm" variant="ghost" onClick={refresh} disabled={loading || refreshing} loading={refreshing} icon={<RefreshCw strokeWidth={1.75} />}>
            {refreshing ? "拉取中…" : "刷新"}
          </Button>
        </div>
      </div>

      {!codes.length ? (
        <div className="py-6 text-body">
          <p className="text-1">自选和持仓里还没有股票，这里还没有可汇总的{what}。</p>
          <ol className="mt-2 space-y-0.5 text-caption text-3">
            <li>1. 到「我的股票」加几只 A 股</li>
            <li>2. 回到这里，按时间倒序汇总它们最近的公告和新闻</li>
            <li>3. 点股票名看走势，点标题看原文</li>
          </ol>
          <Link to="/my-stocks?tab=watch" className="mt-3 inline-flex h-8 items-center rounded border border-line-strong px-3 text-caption text-1 hover:bg-layer">添加自选</Link>
        </div>
      ) : (
        <>
          {kind === "filings" && all.length > 0 && (
            <div role="group" aria-label="公告分档" className="mb-3 flex flex-wrap gap-1">
              {(["全部", ...ANN_CATEGORIES] as const).map((c) => {
                const n = c === "全部" ? all.length : counts.get(c) ?? 0;
                return (
                  <button key={c} type="button" onClick={() => setCat(c)} aria-pressed={cat === c} disabled={!n && c !== "全部"}
                    className={cn("inline-flex h-7 items-center gap-1.5 rounded border px-2 text-caption transition-colors disabled:opacity-40",
                      cat === c ? "border-accent/60 bg-accent/10 text-1" : "border-line-strong text-2 hover:bg-layer hover:text-1")}>
                    {c}<span className="num text-micro text-3">{n}</span>
                  </button>
                );
              })}
            </div>
          )}
          {err && <div className="mb-3 flex items-center gap-2 text-sm alert-error"><AlertCircle className="h-4 w-4 shrink-0" /> {err}</div>}
          {failed.length > 0 && <p className="mb-2 text-caption text-warn">另有 {failed.length} 只这次没取到{what}：{failed.join("、")}。下面的列表里不含它们，不代表它们没有{what}。</p>}
          {depNote ? (
            <p className="py-6 text-center text-caption text-warn">{depNote}（安装后新闻即可用）</p>
          ) : loading && all.length === 0 ? (
            <p className="flex items-center justify-center gap-2 py-8 text-body text-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在汇总{what}…</p>
          ) : err && !data ? null : rows.length === 0 ? (
            <p className="py-8 text-center text-body text-3">{cat !== "全部" && kind === "filings" ? `近期没有「${cat}」类公告。` : `${failed.length ? `取到的 ${codes.length - failed.length} 只` : "这些股票"}近期暂无${what}。`}</p>
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((r, i) => (
                <li key={`${r.code}-${r.url ?? r.title}-${i}`} className="group flex items-baseline gap-3 py-2 text-body">
                  <span className="w-20 shrink-0 num text-caption text-3">{(r.when || "").slice(kind === "filings" ? 0 : 5, kind === "filings" ? 10 : 16)}</span>
                  <span className="w-24 shrink-0 truncate text-caption">
                    <StockLink code={r.code} name={r.name} />{heldSet.has(r.code) && <span className="ml-1 text-micro text-3">持仓</span>}
                  </span>
                  {kind === "filings" && r.cat && <span className={cn("hidden w-16 shrink-0 text-caption sm:block", r.cat === "风险提示" || r.cat === "停复牌" ? "text-warn" : "text-3")}>{r.cat}</span>}
                  {r.url
                    ? <a href={r.url} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-baseline gap-1 text-1 hover:underline">{r.title}<ExternalLink className="h-3 w-3 shrink-0 text-transparent group-hover:text-2" /></a>
                    : <span className="flex-1 text-1">{r.title}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
