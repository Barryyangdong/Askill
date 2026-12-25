import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { RefreshCw, Loader2, ExternalLink, AlertCircle, Star } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { StockLink } from "@/components/StockLink";
import { WatchPick } from "@/components/WatchPick";
import { refreshQueries, serverStale, staleRefetch, takeRefresh } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { loadStockFeed } from "@/lib/watchFeed";
import { loadWatch } from "@/lib/watchlist";
import { ANN_CATEGORIES, type AnnCategory } from "@/lib/newsDesk/filters";
import { cn } from "@/lib/utils";
import { holdingCodesQuery } from "./queries";

/**
 * 我的票：自选 + 持仓最近的公告 / 新闻，按时间倒序合并。公告按标题分档（业绩、重大事项、风险提示、增减持、停复牌）。
 * 只做公开信息聚合，标的都是用户自己的，不预置、不推荐。一只都还没有时当场就能加自选，加上就出列表。
 */
export function MyStocksNews({ kind, focused, onKind }: { kind: "filings" | "news"; focused?: string; onKind: (k: "filings" | "news") => void }) {
  const client = useQueryClient();
  const [watch, setWatch] = useState<string[]>(() => (focused ? [focused] : loadWatch()));
  // 持仓里的 A 股代码。🔴 只在本机页面上用来汇总公告，不登记进页面上下文、不进 AI；查询在 own 下，只在页面内存里
  const heldRead = useQuery({ ...holdingCodesQuery, enabled: !focused });
  const held = focused ? [] : heldRead.data ?? [];
  const [cat, setCat] = useState<AnnCategory | "全部">("全部");
  // 当场加自选：加上第一只列表就出来了，这一块留着接着加，点「加好了」才收
  const [adding, setAdding] = useState(false);
  const codes = focused ? [focused] : [...new Set([...watch, ...held])];
  const heldSet = new Set(held);

  // 统一查询层（own 前缀：标的是自己的自选和持仓，只在页面内存里，不进浏览器存储）：
  // 切走再回来、在公告和新闻之间来回切直接摆缓存里的；「刷新」带 refresh 让后端也重取
  const queryKey = queryKeys.own.any("my-stocks-news", kind, codes.join(","));
  const read = useQuery({
    queryKey,
    queryFn: ({ queryKey: key, signal }) => loadStockFeed(kind, codes, takeRefresh(key), signal),
    enabled: codes.length > 0,
    staleTime: (q) => (serverStale(q.state.data) ? 0 : 5 * 60_000),
    refetchInterval: pollEvery<unknown>((q) => staleRefetch(q)),
  });
  const data = read.data ?? null;
  const why = read.isError ? (read.error instanceof Error ? read.error.message : String(read.error)) : null;
  const pending = data?.pending ?? [];
  // 自选空着、持仓还没读到时先不说「一只都没有」；一条都还没有、后台正在取的和首次加载一样写「正在取」，不能写成「近期暂无」
  const empty = !codes.length && !heldRead.isPending;
  const loading = codes.length ? (data ? !data.rows.length && pending.length > 0 : read.isFetching) : !empty;
  const refreshing = Boolean(data) && !loading && (read.isFetching || serverStale(data));
  const err = data ? null : why;
  const staleNote = data && why ? `刷新没成功（${why}）——下面仍是上一次的存档` : null;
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
      {(empty || adding) && (
        <div className="mb-5 grid max-w-[420px] justify-items-start gap-2.5 py-2">
          {empty && <p className="text-body text-2">加几只你在看的票，它们最近的公告和新闻会按时间排在这里。</p>}
          <WatchPick onChange={(now) => { setAdding(true); setWatch(now); }} />
          {!empty && <button type="button" className="link text-caption" onClick={() => setAdding(false)}>加好了</button>}
        </div>
      )}
      {!empty && <>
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
        {!loading && pending.length > 0 && <p role="status" className="mb-2 text-caption text-3">还有 {pending.length} 只正在取{what}：{pending.join("、")}。取到会自动补进来。</p>}
        {loading && all.length === 0 ? (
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
      </>}
    </div>
  );
}
