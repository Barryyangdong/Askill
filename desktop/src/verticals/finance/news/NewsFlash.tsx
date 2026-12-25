import { storageGet, storageSet } from "../lib/storage";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, AlertCircle, Search } from "lucide-react";
import type { NewsDesk } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { refreshQueries, staleOr, staleRefetch } from "@/lib/query/cached";
import { pollEvery } from "@/lib/query/pollRules";
import { loadWatch } from "@/lib/watchlist";
import { IconButton } from "@/components/ui/IconButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { Tabs } from "@/components/ui/Tabs";
import { FLASH_MODES, filterFlash, newerThan, type FlashMode } from "@/lib/newsDesk/filters";
import { cn } from "@/lib/utils";
import { FlashItemRow } from "./FlashItemRow";
import { DigestPanel } from "./DigestPanel";
import { holdingCodesQuery, newsDeskQuery } from "./queries";
import { beijingText } from "../../../core/lib/beijingTime.ts";

const POLL_MS = 60_000;
const PAGE = 120;
const MODE_KEY = "askill-news-flash-mode";

/** 上次选的筛选，下次进来接着用；没选过、存了认不出的值、读不到都是全部 */
export function savedMode(): FlashMode {
  const v = storageGet(MODE_KEY);
  return FLASH_MODES.find((m) => m.key === v)?.key ?? "all";
}

/** 自选 + 持仓代码只用于本机筛「和我的票有关」，不发给服务端；持仓取不到就只看自选 */
function useMyCodes(): Set<string> {
  const held = useQuery(holdingCodesQuery).data;
  return useMemo(() => new Set([...loadWatch().filter((c) => /^\d{6}$/.test(c)), ...(held ?? [])]), [held]);
}

export function NewsFlashView({ desk, mode, setMode, theme, setTheme, q, setQ, mine, seen, onSeeAll }: {
  desk: NewsDesk; mode: FlashMode; setMode: (m: FlashMode) => void; theme: string | null; setTheme: (t: string | null) => void;
  q: string; setQ: (q: string) => void; mine: ReadonlySet<string>; seen: string | null; onSeeAll: () => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  const [revisions,setRevisions]=useState(false);
  const [lastRead,read]=useState(()=>storageGet("news-versions-seen:"+desk.day)??"");
  const changed=(it:NewsDesk["items"][number])=>!!it.revised_at && (!lastRead||Date.parse(it.revised_at)>Date.parse(lastRead));
  const pending=desk.items.filter(changed);
  const rows = filterFlash(revisions&&pending.length?pending:desk.items, { mode, theme, q, mine });
  const fresh = newerThan(desk.items, seen);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs variant="segment" size="sm" label="筛选" value={mode} onChange={setMode} options={FLASH_MODES} />
        <label className="relative flex min-w-[10rem] flex-1 items-center sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-3" strokeWidth={1.75} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜关键词、股票、题材" aria-label="搜快讯"
            className="h-7 w-full rounded border border-line-strong bg-transparent pl-7 pr-2 text-caption text-1 placeholder:text-3" />
        </label>
      </div>
      {desk.hot_themes.length > 0 && (
        <div role="group" aria-label="今日涨停题材" className="mb-3 flex flex-wrap items-center gap-1">
          <span className="mr-1 text-caption text-3">今日涨停题材</span>
          {desk.hot_themes.map((h) => (
            <button key={h.name} type="button" onClick={() => setTheme(theme === h.name ? null : h.name)} aria-pressed={theme === h.name}
              className={cn("inline-flex h-7 items-center gap-1 rounded border px-2 text-caption transition-colors",
                theme === h.name ? "border-accent/60 bg-accent/10 text-1" : "border-line-strong text-2 hover:bg-layer hover:text-1")}>
              {h.name}<span className="num text-micro text-up">{h.limit_up}</span>
            </button>
          ))}
        </div>
      )}
      {theme && !desk.hot_themes.some((h) => h.name === theme) && (
        <p className="mb-2 text-caption text-2">只看题材「{theme}」 <button type="button" className="text-1 underline decoration-line-strong underline-offset-2" onClick={() => setTheme(null)}>取消</button></p>
      )}
      {pending.length>0&&<div className="mb-2 flex gap-3 text-caption">
        <button className="link" aria-pressed={revisions} onClick={()=>setRevisions(!revisions)}>{revisions?"显示全部":"正文有变更 · "+pending.length+" 条"}</button>
        <button className="text-3" onClick={()=>{const latest=pending.map(i=>i.revised_at!).sort((a,b)=>Date.parse(b)-Date.parse(a))[0]!;storageSet("news-versions-seen:"+desk.day,latest);read(latest);setRevisions(false);}}>本批修订已读</button></div>}
      {fresh > 0 && (
        <button type="button" onClick={onSeeAll} className="mb-2 w-full rounded border border-accent/40 bg-accent/5 py-1.5 text-caption text-1 hover:bg-accent/10">
          新到 <span className="num">{fresh}</span> 条，点这里标为已看
        </button>
      )}
      {rows.length === 0 ? (
        <p className="py-8 text-center text-body text-3">
          {desk.items.length === 0 ? "还没有快讯。" : mode === "mine" && mine.size === 0 ? "自选和持仓里还没有股票。" : "没有符合筛选的快讯。"}
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.slice(0, limit).map((it) => <FlashItemRow key={it.id} it={it} all={desk.items} fresh={!!seen && it.time > seen} onTheme={setTheme} />)}
        </ul>
      )}
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="mt-2 w-full py-2 text-caption text-2 hover:text-1">
          再看 {Math.min(PAGE, rows.length - limit)} 条（共 {rows.length} 条）
        </button>
      )}
    </>
  );
}

/**
 * 快讯的状态行：一个状态芯片（「400 条 · 19:53 更新」）+ 右侧刷新。
 * 存档从几点起、来自哪几个源、哪个源这一轮没取到、数据提示（板块行情没取到之类）都在芯片点开的详情里；
 * 有源没取到或有提示时芯片是提醒色，不用点开也知道这一轮不齐。
 */
export function FlashStatusRow({ desk, day, loading = false, refreshing = false, onRefresh, detailOpen }: {
  desk: NewsDesk | null; day: string; loading?: boolean; refreshing?: boolean; onRefresh: () => void; detailOpen?: boolean;
}) {
  const failed = desk?.failures.map((f) => f.source) ?? [];
  const warn = failed.length > 0 || (desk?.notes.length ?? 0) > 0;
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      {desk ? (
        <StatusChip tone={warn ? "warn" : "idle"} detailLabel="快讯状态" defaultOpen={detailOpen}
          text={<>{desk.items.length} 条{desk.updated_at && ` · ${beijingText(desk.updated_at, "time").slice(0, 5)} 更新`}{failed.length > 0 && ` · ${failed.length} 个源没取到`}</>}>
          <dl className="detail-list">
            <dt>条数</dt><dd>{desk.items.length} 条</dd>
            {desk.coverage_from && <><dt>存档</dt><dd>从 {desk.coverage_from.slice(desk.coverage_from.startsWith(day) ? 11 : 5, 16)} 起</dd></>}
            {desk.updated_at && <><dt>更新</dt><dd>{beijingText(desk.updated_at, "time")}</dd></>}
            {desk.sources_ok.length > 0 && <><dt>来源</dt><dd>{desk.sources_ok.join("、")}</dd></>}
          </dl>
          {failed.length > 0 && <p className="text-warn">{failed.join("、")} 这一轮没取到</p>}
          {desk.notes.length > 0 && <ul className="space-y-0.5">{desk.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        </StatusChip>
      ) : loading ? <StatusChip tone="idle" text="正在取快讯…" /> : <span />}
      <IconButton label="刷新" hint={refreshing ? "抓取中…" : undefined} icon={<RefreshCw />} busy={refreshing} disabled={refreshing} onClick={onRefresh} />
    </div>
  );
}

/**
 * 快讯栏：三源合流的 A 股快讯，程序打题材 / 个股标签并配上盘面。
 * 看今天时每分钟自动拉一次（服务端后台也在取，这里拉的是存档）；新到的条目带圆点、顶上提示「新到 N 条」。
 */
export function NewsFlash({ day, isToday,initial }: { day: string; isToday: boolean;initial?:string }) {
  const client = useQueryClient();
  // 带着关键词来找某一条的，不套上次选的筛选，免得那条被挡在外面
  const [mode, setMode] = useState<FlashMode>(() => (initial ? "all" : savedMode()));
  const pickMode = (m: FlashMode) => { setMode(m); storageSet(MODE_KEY, m); };
  const [theme, setTheme] = useState<string | null>(null);
  const [q, setQ] = useState(initial??"");
  const mine = useMyCodes();
  // 统一查询层：记住的上一份先摆出来（首帧就有），同时去取新的；看今天时每分钟再拉一次（页面在后台时不拉，连着失败会拉长间隔）
  const read = useQuery({
    ...newsDeskQuery.options(day),
    refetchInterval: pollEvery<NewsDesk>((query) => staleOr(isToday ? POLL_MS : false, staleRefetch(query))),
  });
  const desk: NewsDesk | null = read.data?.day === day ? read.data : null;
  const loading = !desk && read.isFetching;
  const err = read.isError ? (read.error instanceof Error ? read.error.message : "快讯没取到") : null;
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void refreshQueries(client, { queryKey: newsDeskQuery.key(day), exact: true }).finally(() => setRefreshing(false));
  };
  // 第一次看到这一天的快讯时把「已看」定在最新一条；之后到的才算新
  const [seen, setSeen] = useState<{ day: string; at: string } | null>(null);
  useEffect(() => {
    if (desk && seen?.day !== day) setSeen({ day, at: desk.items[0]?.time ?? `${day} 00:00:00` });
  }, [desk, day, seen?.day]);
  const seenAt = seen?.day === day ? seen.at : null;

  return (
    <div>
      <DigestPanel day={day} />
      <FlashStatusRow desk={desk} day={day} loading={loading} refreshing={refreshing} onRefresh={refresh} />
      {err && <div className="mb-3 flex items-center gap-2 text-sm alert-error"><AlertCircle className="h-4 w-4 shrink-0" /> {err}</div>}
      {desk && (
        <NewsFlashView desk={desk} mode={mode} setMode={pickMode} theme={theme} setTheme={setTheme} q={q} setQ={setQ} mine={mine}
          seen={seenAt} onSeeAll={() => setSeen({ day, at: desk.items[0]?.time ?? seenAt ?? `${day} 00:00:00` })} />
      )}
    </div>
  );
}
