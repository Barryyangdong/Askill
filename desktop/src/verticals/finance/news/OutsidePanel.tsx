import { RefreshCw, Loader2, ExternalLink } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, withSignal, type Envelope } from "@/lib/backend";
import { cachedQuery, readReply, refreshQueries, type CachedQuery } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { api, type MacroProbability } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { contractText, shortlineEvents, plainGuide, SHORTLINE_EVENT_TOPICS } from "@/lib/newsDesk/events";
import { cn } from "@/lib/utils";

interface Line { time: string; title: string; url: string; important: boolean }
const kv = (note: string | null | undefined) => Object.fromEntries((note ?? "").split(/;\s*/).map((p) => { const i = p.indexOf("="); return i > 0 ? [p.slice(0, i), p.slice(i + 1)] : ["", ""]; }));

/** 新闻联播文字稿条目（标题 + 链接；正文太长，点开原文看） */
export function cctvLines(e: Envelope): { day: string; lines: Line[] } {
  const rows = e.evidence.filter((x) => x.field === "cctv_news_title" && typeof x.value === "string");
  return { day: rows[0]?.period ?? "", lines: rows.map((x) => ({ time: "", title: String(x.value), url: kv(x.note).url ?? "", important: false })) };
}
/** 华尔街见闻美股频道（隔夜美股、美联储、关税、大宗、海外科技）；要闻频道一到盘中大半是 A 股盘面，不当外围用 */
export function wscnLines(e: Envelope): Line[] {
  return e.evidence.filter((x) => x.field === "market_news_title" && typeof x.value === "string").map((x) => {
    const k = kv(x.note);
    return { time: k.time ?? "", title: String(x.value), url: k.url ?? "", important: Number(k.importance) >= 2 };
  });
}

function Status({ refreshing, loading, staleNote, refresh, label }: { refreshing: boolean; loading: boolean; staleNote: string | null; refresh: () => void; label: string }) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-body font-semibold text-1">{label}</h3>
      <span className="flex items-center gap-2 text-caption text-3">
        {loading && <span>正在取…</span>}
        {refreshing && !loading && <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />刷新中</span>}
        {staleNote && <span className="text-warn">{staleNote}</span>}
        <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing} icon={<RefreshCw strokeWidth={1.75} />}>刷新</Button>
      </span>
    </div>
  );
}

/** 当天的只写几点几分，前一天的才带日子 */
const shortTime = (time: string, today: string) => (time.startsWith(today) ? time.slice(11, 16) : time.slice(5, 16));

function Lines({ lines, empty, today = "" }: { lines: Line[]; empty: string; today?: string }) {
  if (!lines.length) return <p className="py-4 text-caption text-3">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {lines.map((l, i) => (
        <li key={`${l.url}-${i}`} className="flex items-baseline gap-3 py-2 text-body">
          {l.time && <span className="num w-[84px] shrink-0 text-caption text-3">{shortTime(l.time, today)}</span>}
          {l.url
            ? <a href={l.url} target="_blank" rel="noreferrer" className={cn("group flex min-w-0 flex-1 items-baseline gap-1 text-1 hover:underline", l.important && "font-semibold")}>{l.title}<ExternalLink className="h-3 w-3 shrink-0 text-transparent group-hover:text-2" /></a>
            : <span className={cn("flex-1 text-1", l.important && "font-semibold")}>{l.title}</span>}
        </li>
      ))}
    </ul>
  );
}

export interface EventsState { data: MacroProbability | null; err: string | null; loading: boolean; refreshing: boolean; staleNote: string | null; refresh: () => void }

/** 事件概率：只留利率、宏观数据、股指大宗三类未到结算日的合约；取不到、没取全、真没有分开写 */
export function EventsSection({ ev, today }: { ev: EventsState; today: string }) {
  const events = ev.data ? shortlineEvents(ev.data.items, today) : null;
  const byTopic = new Map<string, MacroProbability["items"]>();
  for (const it of events?.kept ?? []) byTopic.set(it.topic, [...(byTopic.get(it.topic) ?? []), it]);
  return (
    <section aria-label="事件概率">
      <Status label="事件概率" refreshing={ev.refreshing} loading={ev.loading} staleNote={ev.staleNote} refresh={ev.refresh} />
      {ev.err && <p className="mb-2 text-caption text-warn">{ev.err}</p>}
      {events && (
        <p className="mb-2 text-caption text-3">
          预测市场对{SHORTLINE_EVENT_TOPICS.join("、")}的公开定价 · 共 {events.kept.length} 份 · 更新于 {ev.data!.updated.slice(5, 16).replace("T", " ")}
          {events.settled > 0 && ` · 已到结算日的 ${events.settled} 份不列`}
          {events.offTopic > 0 && ` · 政治选举、地缘等其他类 ${events.offTopic} 份不列`}
          {ev.data!.partial && <span className="text-warn"> · 部分源没取到，覆盖不完整</span>}
        </p>
      )}
      {[...byTopic.entries()].map(([topic, items]) => (
        <div key={topic} className="mt-3">
          <h4 className="mb-1 text-caption font-medium text-2">{topic}</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead className="text-micro text-3">
                <tr>
                  <th className="py-1 pr-2 text-left font-normal">合约在问什么</th>
                  <th className="py-1 pr-2 text-right font-normal">概率</th>
                  <th className="py-1 pr-2 text-left font-normal">结算日</th>
                  <th className="py-1 text-right font-normal">24h 成交量</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => {
                  const zh = contractText(it.title);
                  return (
                    <tr key={`${it.title}-${i}`} className="border-t border-line">
                      <td className="py-1.5 pr-2" title={zh ? it.title : undefined}>{zh ?? <span lang="en">{it.title}</span>}{it.leg && !(zh && it.leg === "Yes") && <span className="ml-1 text-micro text-3">（{it.leg}）</span>}</td>
                      <td className="num py-1.5 pr-2 text-right font-semibold">{it.prob === null ? "—" : `${(it.prob * 100).toFixed(1)}%`}</td>
                      <td className="num whitespace-nowrap py-1.5 pr-2 text-caption text-2">{it.settle || "—"}</td>
                      <td className="num py-1.5 text-right text-caption text-2">{it.volume === null ? "—" : it.volume.toLocaleString("en-US")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {events && !events.kept.length && <p className="py-4 text-caption text-3">{ev.data!.partial ? "这次没取全，不能确定没有相关合约。" : "这三类目前没有未到结算日的合约。"}</p>}
      {ev.data && ev.data.how_to_read.length > 0 && (
        <div className="mt-3 border-t border-line pt-2">
          <p className="mb-1 text-caption font-medium text-1">怎么读这组数</p>
          {ev.data.how_to_read.map((h) => <p key={h} className="text-micro leading-relaxed text-2">{plainGuide(h)}</p>)}
        </div>
      )}
    </section>
  );
}

const minute = 60_000;
/**
 * 政策与外围的三份公开读数：本机后台按节拍取好，这里读快照（进统一缓存、浏览器记住上一次，打开先摆出来再换新的）；
 * 「刷新」= 带 refresh 让后端也重取。新鲜期比后台的节拍短一点：新闻联播 10 分钟、外围快讯 2 分钟、事件概率 10 分钟。
 */
export const cctvQuery = cachedQuery<{ day: string; lines: Line[] }, void>({
  key: () => queryKeys.market.panel("cctv-news"),
  id: () => "cctv",
  fetch: (_, { signal, refresh }) => withSignal(signal, () => backend.fetch("cctv_news", { args: { with_content: true }, refresh })).then((reply) => readReply(reply, (x) => cctvLines(x.envelope))),
  remember: () => true,
  rememberValue: (v) => v.lines.length > 0,
  acrossPeriods: true,
  ttl: (v) => (v.lines.length ? 10 * minute : minute),
});
export const wscnQuery = cachedQuery<Line[], void>({
  key: () => queryKeys.market.panel("wscn-overseas"),
  id: () => "wscn",
  fetch: (_, { signal, refresh }) => withSignal(signal, () => backend.fetch("wscn_lives", { args: { channel: "us-stock-channel", limit: 40 }, refresh })).then((reply) => readReply(reply, (x) => wscnLines(x.envelope))),
  remember: () => true,
  rememberValue: (v) => v.length > 0,
  acrossPeriods: true,
  ttl: () => 2 * minute,
});
export const macroQuery = cachedQuery<MacroProbability, void>({
  key: () => queryKeys.market.panel("macro-probability"),
  id: () => "macro",
  fetch: (_, { signal, refresh }) => withSignal(signal, () => api.macroProbability(refresh)),
  remember: () => true,
  acrossPeriods: true,
  ttl: () => 10 * minute,
});

/** 查询 → 栏目要的几样：已有内容时重取失败只另记一句，内容留着 */
function useOutside<T>(query: CachedQuery<T, void>): Omit<EventsState, "data"> & { data: T | null } {
  const client = useQueryClient();
  const read = useQuery(query.options());
  const why = read.isError ? (read.error instanceof Error ? read.error.message : String(read.error)) : null;
  const has = read.data !== undefined;
  return {
    data: has ? read.data! : null,
    err: has ? null : why,
    loading: !has && read.isFetching,
    refreshing: has && read.isFetching,
    staleNote: has && why ? `刷新没成功（${why}）——下面仍是上一次的存档` : null,
    refresh: () => { void refreshQueries(client, { queryKey: query.key(), exact: true }); },
  };
}

/**
 * 政策与外围：新闻联播（次日政策题材的来源，每晚 20:05 后后台自动取）、隔夜外盘快讯、
 * 预测市场对利率 / 宏观数据 / 股指大宗的定价（只留未到结算日的）。只陈述原文和定价，不做解读。
 */
export function OutsidePanel({ today }: { today: string }) {
  const cctv = useOutside(cctvQuery);
  const wscn = useOutside(wscnQuery);
  const ev = useOutside(macroQuery);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0 space-y-6">
        <section aria-label="新闻联播">
          <Status label={`新闻联播${cctv.data?.day ? ` · ${cctv.data.day}` : ""}`} refreshing={cctv.refreshing} loading={cctv.loading} staleNote={cctv.staleNote} refresh={cctv.refresh} />
          {cctv.err && <p className="mb-2 text-caption text-warn">{cctv.err}</p>}
          <Lines lines={cctv.data?.lines ?? []} empty={cctv.loading ? "正在取…" : "没有取到文字稿（每天 19:30 播出，20 点后才有当天的）"} />
          <p className="mt-2 text-caption text-3">只列原文标题，不做政策解读。</p>
        </section>
        <EventsSection ev={ev} today={today} />
      </div>
      <section aria-label="外围快讯">
        <Status label="外围快讯" refreshing={wscn.refreshing} loading={wscn.loading} staleNote={wscn.staleNote} refresh={wscn.refresh} />
        {wscn.err && <p className="mb-2 text-caption text-warn">{wscn.err}</p>}
        <Lines lines={(wscn.data ?? []).slice(0, 30)} today={today} empty={wscn.loading ? "正在取…" : "没有取到"} />
        <p className="mt-2 text-caption text-3">华尔街见闻美股频道：美股、美联储、关税、大宗和海外科技；加粗的是源站标的头条。</p>
      </section>
    </div>
  );
}
