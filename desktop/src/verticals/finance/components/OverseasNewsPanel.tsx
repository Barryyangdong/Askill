import { useCallback, useRef, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Languages, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { StatusChip } from "@/components/ui/StatusChip";
import { api, type RadarIndustry, type RadarItem } from "@/lib/api";
import { displayedHeadlineTranslation, hasChinese, headlineNeedsTranslation, loadHeadlineTranslationCache, saveHeadlineTranslationCache, splitHeadlineBatches } from "@/lib/headlineTranslation";
import { hasLlm, translateHeadlineBatch } from "@/lib/llm";
import { feedsOf, groupByClose, lastCloseOf, mergeOverseas, type FeedResult, type OverseasItem } from "@/lib/overseasNews";
import { queryKeys } from "@/lib/query/keys";
import { segmentHref, type SectorChainBody } from "@/lib/sectorChain";
import { storageObject } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { beijingText } from "../../../core/lib/beijingTime.ts";

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const overseasFeedKey = (industry: string) => queryKeys.market.panel("overseas", industry);

/**
 * 几个行业源一个一个取，先到的先摆出来：后台没备好存档时，一个行业要现抓十几个源、十几秒，几个一起要会把取数进程占满。
 * 各条链共用同一份（半导体、HBM、光模块都看「半导体」那一栏），换链不重取。
 */
function useFeeds(keys: readonly string[]) {
  const client = useQueryClient();
  const settled = (k: string) => { const s = client.getQueryState(overseasFeedKey(k)); return s?.data !== undefined || s?.status === "error"; };
  const next = keys.findIndex((k) => !settled(k));
  const reads = useQueries({ queries: keys.map((k, i) => ({
    queryKey: overseasFeedKey(k), queryFn: () => api.radarIndustry(k), staleTime: 10 * 60_000, retry: false as const, enabled: next < 0 || i <= next,
  })) });
  const got = keys.flatMap<FeedResult>((key, i) => {
    const r = reads[i]!;
    return r.data ? [{ key, data: r.data }] : r.isError ? [{ key, error: why(r.error) }] : [];
  });
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const refresh = async () => {
    setRefreshing(true); setNote(null);
    let failed = "";
    for (const k of keys) {
      const had = client.getQueryData<RadarIndustry>(overseasFeedKey(k));
      try {
        const fresh = await api.radarIndustry(k, true);
        // 刷新没取到，手上又有能看的：留着旧的，只把没成说出来
        if (fresh.industry.error && had && !had.industry.error) failed ||= fresh.industry.error;
        else client.setQueryData(overseasFeedKey(k), fresh);
      } catch (e) { failed ||= why(e); }
    }
    setRefreshing(false);
    if (failed) setNote(`刷新没成功（${failed}），下面仍是上一次取到的`);
  };
  return { got, refreshing, note, refresh: () => void refresh() };
}

interface TitleTranslation { status: "running" | "done" | "partial" | "need-key"; done: number; total: number; error?: string }

/** 标题翻译：用户点了才做，只翻当前列出来的（走本机服务，用当前接入的模型） */
function useTitleTranslation() {
  const [states, setStates] = useState<Record<string, TitleTranslation>>({});
  const cache = useRef(loadHeadlineTranslationCache(storageObject()));
  const translate = useCallback(async (view: string, items: readonly RadarItem[]) => {
    const total = items.length;
    const put = (s: TitleTranslation) => setStates((all) => ({ ...all, [view]: s }));
    if (!hasLlm()) { put({ status: "need-key", done: 0, total }); return; }
    const c = cache.current;
    const doneCount = () => items.filter((it) => hasChinese(it.title) || Boolean(it.zh || c.has(it.title))).length;
    const unique = new Map<string, { id: string; title: string }>();
    items.forEach((it, i) => { if (headlineNeedsTranslation(it, c, false) && !unique.has(it.title)) unique.set(it.title, { id: String(i), title: it.title }); });
    const errors: string[] = [];
    put({ status: "running", done: doneCount(), total });
    for (const batch of splitHeadlineBatches([...unique.values()])) {
      try {
        const got = await translateHeadlineBatch(batch);
        for (const item of batch) { const zh = got.get(item.id); if (zh) c.set(item.title, zh); }
        saveHeadlineTranslationCache(c, storageObject());
      } catch (e) { errors.push(e instanceof Error ? e.message : "翻译失败"); }
      put({ status: "running", done: doneCount(), total });
    }
    const done = doneCount();
    put(done === total ? { status: "done", done, total } : { status: "partial", done, total, error: errors[0] ?? "模型漏回了部分标题" });
  }, []);
  return { states, translate, zhOf: (it: RadarItem) => displayedHeadlineTranslation(it, cache.current) };
}

function NewsRow({ item, zh, sectorKey, limitUp }: { item: OverseasItem; zh: string; sectorKey: string; limitUp: ReadonlyMap<string, number> }) {
  return (
    <li className="grid min-w-0 gap-x-3 gap-y-0.5 py-2.5 sm:grid-cols-[5.25rem_minmax(0,1fr)]">
      <p className="text-caption text-3 sm:pt-0.5"><span className="num">{item.time.slice(5)}</span><span className="sm:hidden"> · {item.source}</span></p>
      <div className="min-w-0">
        <a href={item.url} target="_blank" rel="noreferrer" className="break-words text-body text-1 underline-offset-2 hover:underline">{zh || item.title}</a>
        {zh && zh !== item.title && <p className="mt-0.5 break-words text-caption text-3">{item.title}</p>}
        {item.summary && <p className="mt-0.5 line-clamp-2 break-words text-caption text-3">{item.summary}</p>}
        <p className={cn("mt-1 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-3", item.tags.length ? "flex" : "hidden sm:flex")}>
          <span className="hidden sm:inline">{item.source}</span>
          {item.tags.map((t) => {
            const up = limitUp.get(t.tag) ?? 0;
            return t.segment
              ? <Link key={t.tag} to={segmentHref(sectorKey, t.tag)} title={`去盘面看「${t.tag}」这个环节`}
                  className="rounded-xs bg-layer px-1.5 py-0.5 text-2 transition-colors hover:bg-selected hover:text-1">{t.tag}{up > 0 && <> 涨停 <span className="num text-up">{up}</span></>}</Link>
              : <span key={t.tag}>{t.tag}</span>;
          })}
        </p>
      </div>
    </li>
  );
}

/**
 * 海外产业线索：境外媒体近几天的公开报道。默认只看标题提到这条链的（lib/overseasNews.ts 的字面匹配），也能按行业看全部。
 * `body` 是盘面读数：用它把消息按「最近一次收盘」分成两段，并在环节小标上带出当天涨停几只；没有也照常看。
 */
export function OverseasNewsPanel({ sectorKey, body }: { sectorKey: string; body?: SectorChainBody }) {
  const own = feedsOf(sectorKey);
  const [scope, setScope] = useState<"chain" | "all">(own.length ? "chain" : "all");
  const [industry, setIndustry] = useState(own[0] ?? "ai");
  const chain = scope === "chain", view = chain ? "chain" : industry;
  const keys = chain ? own : [industry];
  const client = useQueryClient();
  const { got, refreshing, note, refresh } = useFeeds(keys);
  const { states, translate, zhOf } = useTitleTranslation();

  const read = mergeOverseas(got, chain ? sectorKey : undefined);
  const { items } = read, loading = got.length === 0, waiting = keys.length - got.length;
  // 能切的行业由取数层给；正在取一个没取过的行业时先用这条链自己那几栏给过的名单，选项不跟着消失
  const industries = read.list.length ? read.list : own.map((k) => client.getQueryData<RadarIndustry>(overseasFeedKey(k))?.list ?? []).find((l) => l.length) ?? [];
  const t = states[view], translating = t?.status === "running";
  const limitUp = new Map((body?.available ? body.chain?.stages ?? [] : []).flatMap((s) => s.segments).map((g) => [g.name, g.stat.limit_up]));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {own.length > 0 && <SegmentedToggle label="看哪些海外消息" value={scope} onChange={setScope}
            options={[{ key: "chain", label: "只看这条链" }, { key: "all", label: "按行业全看" }]} />}
          {loading ? <span role="status" className="text-caption text-3">正在取海外源，第一次要十几秒…</span>
            : <StatusChip tone={note || read.failed ? "warn" : refreshing || waiting ? "accent" : "live"} detailLabel="海外产业线索数据状态"
                text={refreshing ? "刷新中" : note ? "没更新上" : waiting ? `还有 ${waiting} 栏在取` : `${read.sources_ok} 个源取到`}
                meta={read.generated_at ? beijingText(read.generated_at, "md-time") : undefined}>
                <dl className="detail-list">
                  <dt>取到的源</dt><dd>{read.sources_ok} 个</dd>
                  {read.sources_failed > 0 && <><dt>没取到的源</dt><dd>{read.sources_failed} 个</dd></>}
                  <dt>范围</dt><dd>近 {read.recent_days} 天</dd>
                  {read.generated_at && <><dt>取到于</dt><dd>{beijingText(read.generated_at, "md-time")}</dd></>}
                </dl>
                {note && <p className="text-warn">{note}</p>}
              </StatusChip>}
        </div>
        <div className="flex items-center gap-2">
          {items.length > 0 && (
            <Button size="sm" variant="secondary" onClick={() => void translate(view, items)} loading={translating} icon={<Languages strokeWidth={1.75} />}>
              {translating ? <span className="num">翻译中 {t.done}/{t.total}</span> : "翻译标题"}
            </Button>
          )}
          <IconButton label="刷新" hint={refreshing ? "抓取中…" : undefined} icon={<RefreshCw />} busy={refreshing} disabled={refreshing || loading} onClick={refresh} />
        </div>
      </div>

      {!chain && industries.length > 0 && (
        <div role="group" aria-label="行业" className="mb-3 flex flex-wrap gap-1">
          {industries.map((ind) => (
            <button key={ind.key} type="button" onClick={() => setIndustry(ind.key)} aria-pressed={industry === ind.key}
              className={cn("inline-flex h-7 items-center gap-1.5 rounded px-2 text-caption transition-colors",
                industry === ind.key ? "bg-selected font-medium text-1" : "text-2 hover:bg-layer hover:text-1")}>
              {ind.name}{industry === ind.key && !loading && <span className="num text-micro text-3">{items.length}</span>}
            </button>
          ))}
        </div>
      )}
      {t?.status === "need-key" && <p className="mb-2 text-caption text-3">翻译要用你接入的模型。<Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">先接入 AI</Link></p>}
      {t?.status === "partial" && <p className="mb-2 text-caption text-warn">已翻译 {t.done}/{t.total}，其余保留原文（{t.error}）</p>}
      {!read.failed && read.missing.map((m) => <p key={m.name} className="mb-2 text-caption text-warn">「{m.name}」这一栏这次没取到（{m.why}），下面不含它的消息。</p>)}

      {loading ? null : read.failed ? (
        <p className="py-6 text-center text-body text-warn" role="alert">这次没取到（{read.failed}），不是没有消息。稍后点「刷新」再试</p>
      ) : <>
        <p className="text-caption text-3">
          {chain && <>近 {read.recent_days} 天看了 <span className="num">{read.seen}</span> 条境外报道，标题提到这条链的有 <span className="num text-1">{items.length}</span> 条{read.fillers > 0 ? `（不含 ${read.fillers} 条年终盘点、榜单或教程）` : ""}{waiting ? "，其余的还在取" : ""}。</>}
          {read.sources_failed > 0 && <>另有 <span className="num">{read.sources_failed}</span> 个来源这次没取到，下面不含它们的条目。</>}
        </p>
        {items.length === 0 ? (!waiting && (
          <p className="py-6 text-center text-body text-3">{chain
            ? <>没有标题提到这条链的，可以<Button variant="link" className="mx-1" onClick={() => setScope("all")}>按行业全看</Button>自己翻。</>
            : `近 ${read.recent_days} 天这个行业暂无更新`}</p>
        )) : groupByClose(items, lastCloseOf(body)).map((g) => (
          <section key={g.title ?? "all"} aria-label={g.title ?? undefined} className="mt-3">
            {g.title && <h4 className="border-b border-line pb-1 text-caption font-medium text-2">{g.title} <span className="num font-normal text-3">{g.items.length}</span></h4>}
            <ul className="divide-y divide-line/70">
              {g.items.map((it) => <NewsRow key={it.url} item={it} zh={zhOf(it)} sectorKey={sectorKey} limitUp={limitUp} />)}
            </ul>
          </section>
        ))}
      </>}
    </div>
  );
}
