import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RefreshCw, Loader2, ExternalLink, AlertCircle, Languages } from "lucide-react";
import { useArchiveThenRefresh } from "../../../core/data/useArchiveThenRefresh";
import { Button } from "@/components/ui/Button";
import { api, type RadarIndustry, type Industry } from "@/lib/api";
import { displayedHeadlineTranslation, hasChinese, headlineNeedsTranslation, loadHeadlineTranslationCache, saveHeadlineTranslationCache, splitHeadlineBatches } from "@/lib/headlineTranslation";
import { storageObject } from "@/lib/storage";
import { hasLlm, translateHeadlineBatch } from "@/lib/llm";
import { cn } from "@/lib/utils";

/**
 * 产业链板块 → 海外产业线索的行业（rss_sources.json 的 industries key）。
 * 没有合适对应的板块不硬配，面板默认落到第一个行业，用户自己切。
 */
export const SECTOR_OVERSEAS_INDUSTRY: Record<string, string> = {
  humanoid: "robot", "ai-computing": "ai", hbm: "semi", cpo: "semi", pcb: "semi", semiconductor: "semi",
  "solid-state-battery": "energy", "smart-driving": "auto", "innovative-drug": "bio", "power-grid": "energy",
  fusion: "science", "business-space": "space", "ai-pharma": "bio", "ai-application": "ai", "ai-hardware": "consumer",
  "energy-storage": "energy", "data-element": "security",
};

interface TitleTranslation { status: "running" | "done" | "partial" | "need-key"; done: number; total: number; error?: string }

/**
 * 海外产业线索：106 个境外 / 科技媒体 RSS 源 × 12 个行业（原「市场资讯 · 赛道资讯」，2026-12 挪到产业链）。
 * 做产业研究的线索，不是盘中短线的消息。标题翻译由用户点了才做（走本机服务，用当前接入的模型）。
 */
export function OverseasNewsPanel({ industry: initial }: { industry?: string }) {
  const [active, setActive] = useState(initial ?? "ai");
  const [tr, setTr] = useState<Record<string, TitleTranslation>>({});
  const cache = useRef(loadHeadlineTranslationCache(storageObject()));
  const [, redraw] = useState(0);
  // 只抓当前看的这个行业；切行业时再取那个行业（各自有存档）
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<RadarIndustry>((r) => api.radarIndustry(active, r), [active]);

  const industries = data?.list ?? [];
  const cur: Industry | undefined = data?.industry;
  const hasData = !!data;

  const translate = useCallback(async (ind: Industry) => {
    if (!hasLlm()) { setTr((s) => ({ ...s, [ind.key]: { status: "need-key", done: 0, total: ind.items.length } })); return; }
    const c = cache.current;
    const doneCount = () => ind.items.filter((it) => hasChinese(it.title) || Boolean(it.zh || c.has(it.title))).length;
    const unique = new Map<string, { id: string; title: string }>();
    ind.items.forEach((it, i) => { if (headlineNeedsTranslation(it, c, false) && !unique.has(it.title)) unique.set(it.title, { id: String(i), title: it.title }); });
    const errors: string[] = [];
    setTr((s) => ({ ...s, [ind.key]: { status: "running", done: doneCount(), total: ind.items.length } }));
    for (const batch of splitHeadlineBatches([...unique.values()])) {
      try {
        const got = await translateHeadlineBatch(batch);
        for (const item of batch) { const zh = got.get(item.id); if (zh) c.set(item.title, zh); }
        saveHeadlineTranslationCache(c, storageObject());
        redraw((n) => n + 1);
      } catch (e) { errors.push(e instanceof Error ? e.message : "翻译失败"); }
      setTr((s) => ({ ...s, [ind.key]: { status: "running", done: doneCount(), total: ind.items.length } }));
    }
    const done = doneCount();
    setTr((s) => ({ ...s, [ind.key]: done === ind.items.length ? { status: "done", done, total: done } : { status: "partial", done, total: ind.items.length, error: errors[0] ?? "模型漏回了部分标题" } }));
  }, []);

  const t = cur ? tr[cur.key] : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-3">
          {hasData && <span className="num">{data!.sources_ok} 个源取到 · 近 {data!.recent_days} 天{data!.generated_at ? ` · 更新于 ${new Date(data!.generated_at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" })}` : ""}</span>}
          {refreshing && hasData && <span className="inline-flex items-center gap-1 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2"><Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）</span>}
          {loading && <span className="text-micro">正在取这个行业的海外源，第一次要十几秒…</span>}
          {staleNote && <span className="text-micro text-warn">{staleNote}</span>}
        </span>
        <div className="flex items-center gap-2">
          {cur && cur.items.length > 0 && (
            <Button size="sm" variant="secondary" onClick={() => void translate(cur)} disabled={t?.status === "running"} loading={t?.status === "running"} icon={<Languages strokeWidth={1.75} />}>
              {t?.status === "running" ? <span className="num">翻译中 {t.done}/{t.total}</span> : "翻译标题"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing} loading={refreshing} icon={<RefreshCw strokeWidth={1.75} />}>
            {refreshing ? "抓取中…" : "刷新"}
          </Button>
        </div>
      </div>

      {err && <div className="mb-3 flex items-center gap-2 text-sm alert-error"><AlertCircle className="h-4 w-4 shrink-0" /> {err}</div>}

      {!hasData && !err && !loading ? (
        <p className="py-8 text-center text-body text-3">还没有抓取。点右上角「刷新」拉取。</p>
      ) : (
        <>
          <div role="group" aria-label="行业" className="mb-3 flex flex-wrap gap-1">
            {industries.map((ind) => (
              <button key={ind.key} onClick={() => setActive(ind.key)} aria-pressed={cur?.key === ind.key}
                className={cn("inline-flex h-7 items-center gap-1.5 rounded border px-2 text-caption transition-colors",
                  cur?.key === ind.key ? "border-accent/60 bg-accent/10 text-1" : "border-line-strong text-2 hover:bg-layer hover:text-1")}>
                {ind.name}{cur?.key === ind.key && <span className="num text-micro text-3">{cur.items.length}</span>}
              </button>
            ))}
          </div>
          {t?.status === "need-key" && <p className="mb-2 text-caption text-3">翻译要用你接入的模型。<Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">先接入 AI</Link></p>}
          {t?.status === "partial" && <p className="mb-2 text-caption text-warn">已翻译 {t.done}/{t.total}，其余保留原文（{t.error}）</p>}
          {cur && !!cur.failedSources && <p className="mb-2 text-caption text-warn">另有 {cur.failedSources} 个来源这次没取到，下面不含它们的条目。</p>}
          {cur && (cur.items.length === 0 ? (
            cur.error
              ? <p className="py-6 text-center text-body text-warn">这个行业这次没取到（{cur.error}），不是没有更新。稍后点「刷新」再试</p>
              : <p className="py-6 text-center text-body text-3">近 {data!.recent_days} 天这个行业暂无更新</p>
          ) : (
            <ul className="divide-y divide-line">
              {cur.items.map((it, i) => {
                const zh = displayedHeadlineTranslation(it, cache.current);
                return (
                  <li key={`${it.url}-${i}`}>
                    <a href={it.url} target="_blank" rel="noreferrer" className="group flex items-start gap-3 py-2 text-body">
                      <span className="w-[84px] shrink-0 pt-0.5 num text-caption text-3">{it.time.slice(5)}</span>
                      <span className="w-24 shrink-0 truncate pt-0.5 text-caption text-2">{it.source}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-1">{zh || it.title}</span>
                        {zh && zh !== it.title && <span className="mt-0.5 block text-caption text-3">{it.title}</span>}
                        {it.summary && <span className="mt-0.5 line-clamp-2 block text-caption text-3">{it.summary}</span>}
                      </span>
                      <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-transparent group-hover:text-2" />
                    </a>
                  </li>
                );
              })}
            </ul>
          ))}
        </>
      )}
    </div>
  );
}
