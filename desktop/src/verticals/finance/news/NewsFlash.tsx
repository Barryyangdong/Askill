import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Loader2, AlertCircle, Search } from "lucide-react";
import type { NewsDesk } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { backend } from "@/lib/backend";
import { loadWatch } from "@/lib/watchlist";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { FLASH_MODES, filterFlash, newerThan, type FlashMode } from "@/lib/newsDesk/filters";
import { cn } from "@/lib/utils";
import { FlashItemRow } from "./FlashItemRow";
import { DigestPanel } from "./DigestPanel";

const POLL_MS = 60_000;
const PAGE = 120;

/** 持仓代码只用于本机筛「和我的票有关」，不发给服务端 */
async function myCodes(): Promise<Set<string>> {
  const set = new Set(loadWatch().filter((c) => /^\d{6}$/.test(c)));
  try { for (const h of (await backend.holdings("average")).holdings) if (/^\d{6}$/.test(h.symbol)) set.add(h.symbol); } catch { /* 没持仓数据就只看自选 */ }
  return set;
}

export function NewsFlashView({ desk, mode, setMode, theme, setTheme, q, setQ, mine, seen, onSeeAll }: {
  desk: NewsDesk; mode: FlashMode; setMode: (m: FlashMode) => void; theme: string | null; setTheme: (t: string | null) => void;
  q: string; setQ: (q: string) => void; mine: ReadonlySet<string>; seen: string | null; onSeeAll: () => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  const rows = filterFlash(desk.items, { mode, theme, q, mine });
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
          {rows.slice(0, limit).map((it) => <FlashItemRow key={it.id} it={it} fresh={!!seen && it.time > seen} onTheme={setTheme} />)}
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
 * 快讯栏：三源合流的 A 股快讯，程序打题材 / 个股标签并配上盘面。
 * 看今天时每分钟自动拉一次（服务端后台也在取，这里拉的是存档）；新到的条目带圆点、顶上提示「新到 N 条」。
 */
export function NewsFlash({ day, isToday }: { day: string; isToday: boolean }) {
  const [desk, setDesk] = useState<NewsDesk | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [mode, setMode] = useState<FlashMode>("all");
  const [theme, setTheme] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [mine, setMine] = useState<Set<string>>(new Set());
  const [seen, setSeen] = useState<string | null>(null);
  const firstLoad = useRef(true);

  const load = useCallback(async (refresh: boolean, signal?: AbortSignal) => {
    if (refresh) setRefreshing(true);
    try {
      const d = await backend.newsDesk({ day, refresh }, signal);
      setDesk(d); setErr(null);
      // 第一次拿到时把「已看」定在最新一条；之后到的才算新
      if (firstLoad.current) { firstLoad.current = false; setSeen(d.items[0]?.time ?? `${day} 00:00:00`); }
    } catch (e) {
      if (!signal?.aborted) setErr(e instanceof Error ? e.message : "快讯没取到");
    } finally { setLoading(false); setRefreshing(false); }
  }, [day]);

  useEffect(() => {
    const c = new AbortController();
    firstLoad.current = true;
    setLoading(true); setDesk(null); setSeen(null);
    void load(false, c.signal);
    void myCodes().then(setMine);
    if (!isToday) return () => c.abort();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(false, c.signal); }, POLL_MS);
    return () => { c.abort(); clearInterval(t); };
  }, [day, isToday, load]);

  return (
    <div>
      <DigestPanel day={day} />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-caption text-3">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {desk && (
            <span className="num">
              {desk.items.length} 条
              {desk.coverage_from && ` · 存档从 ${desk.coverage_from.slice(desk.coverage_from.startsWith(day) ? 11 : 5, 16)} 起`}
              {desk.updated_at && ` · 更新于 ${new Date(desk.updated_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" })}`}
              {desk.sources_ok.length > 0 && ` · ${desk.sources_ok.join("、")}`}
            </span>
          )}
          {desk && desk.failures.length > 0 && <span className="text-warn">{desk.failures.map((f) => f.source).join("、")} 这一轮没取到</span>}
          {loading && <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />正在取快讯…</span>}
        </span>
        <Button size="sm" variant="ghost" onClick={() => void load(true)} disabled={refreshing} loading={refreshing} icon={<RefreshCw strokeWidth={1.75} />}>
          {refreshing ? "抓取中…" : "刷新"}
        </Button>
      </div>
      {err && <div className="mb-3 flex items-center gap-2 text-sm alert-error"><AlertCircle className="h-4 w-4 shrink-0" /> {err}</div>}
      {desk?.notes.map((n) => <p key={n} className="mb-1 text-caption text-3">{n}</p>)}
      {desk && (
        <NewsFlashView desk={desk} mode={mode} setMode={setMode} theme={theme} setTheme={setTheme} q={q} setQ={setQ} mine={mine}
          seen={seen} onSeeAll={() => setSeen(desk.items[0]?.time ?? seen)} />
      )}
    </div>
  );
}
