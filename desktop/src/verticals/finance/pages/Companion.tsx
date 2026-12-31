import { PersonalStrip } from "@/shortline/personal/PersonalStrip";
/**
 * 今日速览（/companion，原「随身看板」，2026-12 重做）：手机上看一眼，按北京时间的交易时段换内容。
 *   盘前：盘前提醒、今天要验证的条件、到期待办和今天的公司事件、我的票隔夜的快讯和公告
 *   竞价：昨日涨停股竞价强弱（09:25 前按此刻竞价报价现算）、昨日涨停分板位反馈、我的票竞价、今天要验证的条件
 *   盘中：一句话 + 核心读数、昨日涨停分板位反馈、和我的票有关、验证条件此刻的读数（暂）
 *   收盘后：收盘摘要、今天的条件对了几条、收盘消息复盘、下一个交易日
 *   休市：上一个交易日的定稿读数、近 5 个交易日、下一个交易日、没看的提醒
 * 读数全是盯盘、复盘、提醒、消息台已经算好的那几份，这里只挑出来排；不经过模型，不荐股。
 * 🔴 持仓只在本机比对：不登记进页面上下文；隐私模式下只因持仓才出现的条目不列。
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { Link } from "react-router-dom";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { DeskItem, NewsReview } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { useAiPage } from "../../../core/ai/pageContext";
import { PageHeader } from "@/components/ui/PageHeader";
import { DataState } from "@/components/ui/DataState";
import { Num } from "@/components/ui/Num";
import { StockLink } from "@/components/StockLink";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { backend } from "@/lib/backend";
import { KIND_META, type CalendarEvent, type CalendarResult } from "@/lib/calendar";
import { nearTradingDay, nextOpenWord } from "../../../../../orchestrator/src/finance/cn_trading_days.ts";
import { GLANCE_STAGE_TEXT, dayAgenda, isTask, glanceHero, glanceStage, mineStream, type GlanceHero, type GlanceStage, type HeroCell, type MineFiling, type MineRow } from "@/lib/glance";
import { formatInboxTime, type InboxItem, type NotifyOverview } from "@/lib/notify";
import { beijingText, beijingToday } from "../../../core/lib/beijingTime.ts";
import { notifyKey, publishNotify } from "@/hooks/useNotifyUnread";
import { calendarQuery } from "@/lib/query/personal";
import { deskQuery, filingsQuery } from "@/lib/stockQueries";
import { newsReviewQuery } from "@/news/NewsReviewPanel";
import { tradingDayActions } from "@/lib/tradingDay";
import { latestClosedDay } from "@/lib/tradingCalendar";
import { maskPrivateText } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { loadWatch } from "@/lib/watchlist";
import { useIntraday } from "@/shortline/IntradayTab";
import { useWatchPoll } from "@/shortline/useWatchPoll";
import { shortlineViewQuery, useShortlineView } from "@/shortline/useView";
import { useWatchThemes } from "@/shortline/watch/themesData";
import { LIVE_FEEDBACK_TITLE, LiveFeedbackBody } from "@/shortline/LiveFeedbackPanel";
import { liveFeedback } from "@/shortline/liveFeedback";
import { NamesTitle } from "@/shortline/LiveNames";
import { SinceAway } from "@/shortline/watch/SinceAway";
import type { CheckItem, IntradayResult, WatchView } from "@/shortline/watchTypes";
import type { VerifyResult, WeeklyResult } from "@/shortline/viewTypes";

const PREMARKET_JOB = "shortline_premarket";
const CLOSE_JOB = "close_digest";
const MAX_FILING_CODES = 12;

// ---------------------------------------------------------------- 小块

function Card({ title, meta, to, toLabel, children }: { title: string; meta?: ReactNode; to?: string; toLabel?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="panel mb-3">
      <header className="flex min-h-9 items-center gap-2 border-b border-line px-3 py-1.5">
        <h2 className="shrink-0 whitespace-nowrap text-caption font-medium text-1">{title}</h2>
        {meta && <span className="min-w-0 truncate text-micro text-3">{meta}</span>}
        {to && <Link to={to} className="ml-auto inline-flex shrink-0 items-center text-caption text-2 hover:text-1">{toLabel ?? "全部"}<ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} /></Link>}
      </header>
      <div className="px-3 py-2">{children}</div>
    </section>
  );
}
const Quiet = ({ children }: { children: ReactNode }) => <p className="py-1 text-caption text-3">{children}</p>;

function HeroNumber({ c }: { c: HeroCell }) {
  const cell = useRef<HTMLDivElement>(null);
  return (
    <div ref={cell} className="min-w-0" data-names={c.names ? "" : undefined}>
      <p className="truncate text-micro text-3">{c.names ? <NamesTitle label={c.label} kind={c.names.kind} names={c.names.list} at={c.names.at} anchor={cell} /> : c.label}</p>
      <p className={cn("num text-metric font-semibold", c.tone === "up" && c.text !== "—" ? "text-up" : c.tone === "down" && c.text !== "—" ? "text-down" : "text-1")}>{c.text}</p>
    </div>
  );
}

export function HeroView({ hero, stage, clock, lunch }: { hero: GlanceHero; stage: GlanceStage; clock: string | null; lunch?: boolean }) {
  return (
    <section aria-label="此刻" className="panel mb-3">
      <header className="flex h-9 items-center gap-2 border-b border-line px-3 text-caption">
        <span className={cn("status-dot", !lunch && (stage === "live" || stage === "auction") ? "bg-live" : "bg-flat")} aria-hidden="true" />
        <span className="text-1">{lunch ? "午间休市" : GLANCE_STAGE_TEXT[stage]}</span>
        {clock && <span className="num text-3">北京时间 {clock}</span>}
        <Link to="/watch" className="ml-auto inline-flex items-center text-2 hover:text-1">进盯盘<ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} /></Link>
      </header>
      <p className="px-3 pt-2.5 text-body font-semibold leading-snug text-1">{hero.sentence}</p>
      {hero.dateNote && <p className="px-3 pt-1 text-micro text-3">下面的读数是 {hero.dateNote} 的</p>}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-2.5 sm:grid-cols-3">
        {hero.cells.map((c) => <HeroNumber key={c.label} c={c} />)}
      </div>
    </section>
  );
}

/** 盘前提醒 / 收盘摘要：正文直接摊开，前几行先看；点「展开全文」或「标为已读」都算看过 */
export function ReminderCard({ item, onRead, hide = false }: { item: InboxItem; onRead: (id: string) => void; hide?: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = open ? item.lines : item.lines.slice(0, 5);
  const text = (s: string) => (hide ? maskPrivateText(s) : s);
  return (
    <Card title={item.job_label || item.title} meta={`${formatInboxTime(item.at)} 生成${item.read ? "" : " · 未读"}`} to="/inbox" toLabel="收件箱">
      <ul className="space-y-1">{lines.map((l, i) => <li key={i} className="text-caption leading-relaxed text-2">{text(l)}</li>)}</ul>
      <div className="mt-1.5 flex gap-3 text-caption">
        {item.lines.length > 5 && <button type="button" className="text-1 underline decoration-line-strong underline-offset-2" onClick={() => { setOpen((x) => !x); if (!item.read) onRead(item.id); }}>{open ? "收起" : `展开全文（共 ${item.lines.length} 行）`}</button>}
        {!item.read && <button type="button" className="text-2 hover:text-1" onClick={() => onRead(item.id)}>标为已读</button>}
      </div>
    </Card>
  );
}

const DIR_DONE = (p: CheckItem["points"][number] | undefined) => p && p.verified !== null;
/** 昨晚写的验证条件：盘前列出来，盘中写最新一个时点满足了没有（标「暂」，收盘为准） */
export function ChecksCard({ r, stage }: { r: IntradayResult | null; stage: GlanceStage }) {
  const items = r?.checks?.items ?? [];
  const latest = items.map((it) => [...it.points].reverse().find(DIR_DONE));
  const met = latest.filter((p) => p?.verified === true).length;
  const known = latest.filter(Boolean).length;
  return (
    <Card title="今天要验证" meta={r?.checks?.set_date ? `${r.checks.set_date} 晚上写的` : undefined} to="/shortline/verify" toLabel="明日验证">
      {!r?.checks ? <Quiet>正在读取验证条件…</Quiet> : !items.length ? <Quiet>没写验证条件。</Quiet> : (
        <>
          {stage === "live" && <p className="mb-1 text-caption text-2">{known ? `${items.length} 条里此刻 ${met} 条满足（暂，以收盘为准）` : "还没到第一个时点，没有读数"}</p>}
          <ul className="divide-y divide-line">{items.map((it, i) => (
            <li key={it.id} className="flex items-baseline justify-between gap-3 py-1.5 text-caption">
              <span className="min-w-0 text-1">{it.label}<span className="ml-1 text-3">{it.direction_label}</span></span>
              {stage === "live" && <span className={cn("shrink-0", latest[i]?.verified === true ? "text-up" : latest[i]?.verified === false ? "text-down" : "text-3")}>{latest[i] ? `${latest[i]!.slot} ${latest[i]!.verified ? "满足" : "未满足"}` : "—"}</span>}
            </li>
          ))}</ul>
        </>
      )}
    </Card>
  );
}

/** 收盘后：今天这批条件的结果（明日验证同一份） */
export function VerifyCard({ verify, day }: { verify: VerifyResult | null; day: string }) {
  const c = verify?.check;
  const plan = verify?.plan, next = nextOpenWord(day);
  return (
    <Card title="今天的条件" meta={c && c.available && c.provisional ? "暂定，收稳后计入" : undefined} to="/shortline/verify" toLabel={plan && !plan.locked ? `写${next}的` : "明日验证"}>
      {!verify ? <Quiet>正在读取…</Quiet> : !c || !c.available ? <Quiet>{c && !c.available ? c.reason : "没有读数"}</Quiet> : c.date !== day ? <Quiet>今天的结果还没出来。</Quiet> : (
        <p className="text-caption text-2"><span className="num text-1">{c.summary.total}</span> 条里判了 <span className="num text-1">{c.summary.decided}</span> 条，对 <span className="num text-up">{c.summary.hit}</span> 条{c.summary.undecidable ? `，${c.summary.undecidable} 条判不了` : ""}。</p>
      )}
      {plan && <p className="mt-1 text-micro text-3">{next}的条件已写 {plan.items.length} 条{plan.locked ? "（已开盘竞价，不能再改）" : ""}</p>}
    </Card>
  );
}

export function MineCard({ rows, loading, empty, sinceNote, hide = false }: { rows: MineRow[]; loading: boolean; empty: string; sinceNote: string; hide?: boolean }) {
  return (
    <Card title="和我的票有关" meta={sinceNote} to="/intel/flash" toLabel="快讯">
      {loading && !rows.length ? <Quiet>正在汇总…</Quiet> : !rows.length ? <Quiet>{empty}</Quiet> : (
        <ul className="divide-y divide-line">{rows.map((r, i) => (
          <li key={`${r.kind}-${r.code}-${r.at}-${i}`} className="grid grid-cols-[3.2rem_2.4rem_minmax(0,1fr)] items-baseline gap-x-2 py-1.5 text-caption">
            <span className="num text-3">{r.kind === "公告" ? r.at.slice(5, 10) : r.at.slice(11, 16)}</span>
            <span className={cn(r.kind === "异动" ? "text-up" : r.kind === "公告" ? "text-2" : "text-1")}>{r.kind}</span>
            <span className="min-w-0">
              <StockLink code={r.code} name={r.name} className="stock-name" />{r.held && !hide && <span className="ml-1 text-micro text-3">持仓</span>}
              {r.url
                ? <a href={r.url} target="_blank" rel="noreferrer" className="ml-1.5 text-2 hover:text-1">{r.text}<ExternalLink className="ml-0.5 inline h-3 w-3 align-baseline" strokeWidth={1.75} /></a>
                : <span className="ml-1.5 text-2">{r.text}</span>}
            </span>
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

/** 昨日涨停股按板位此刻落在哪一档（竞价时按竞价价位）：只有格子，个股明细去盯盘看 */
export function FeedbackCard({ v }: { v: WatchView }) {
  const f = useMemo(() => liveFeedback(v), [v]);
  return (
    <Card title={LIVE_FEEDBACK_TITLE} meta={f ? `${f.sample_date.slice(5)} 涨停 ${f.total} 只` : undefined} to="/watch" toLabel="盯盘">
      {!v.ladder ? v.preparing ? <DataState loading rows={3} source="昨日梯队" /> : <Quiet>昨日梯队这次没取到。</Quiet>
        : !f ? <Quiet>梯队和行情不是同一个交易日的，暂不显示。</Quiet>
        : !f.total ? <Quiet>上一交易日没有涨停股。</Quiet>
        : <LiveFeedbackBody f={f} clock={v.clock} compact />}
    </Card>
  );
}

/** 自选此刻的涨跌（竞价时就是竞价涨跌） */
export function MoversCard({ v, title }: { v: WatchView; title: string }) {
  const rows = [...v.watchlist].sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity)).slice(0, 8);
  return (
    <Card title={title} to="/my-stocks?tab=watch" toLabel="自选">
      {v.personal_unavailable ? <Quiet>自选这次没读到。</Quiet> : !rows.length ? <Quiet>自选里还没有 A 股。</Quiet> : (
        <ul className="divide-y divide-line">{rows.map((r) => (
          <li key={r.code} className="flex h-9 items-center justify-between gap-2 text-body">
            <StockLink code={r.code} name={r.name} className="stock-name" />
            <span className="flex items-baseline gap-1"><Num value={r.pct} unit="%" signed colorBy="sign" />{r.pct != null && !r.today && <span className="text-micro text-3">非今日</span>}</span>
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

/** 日历里的观察、条件、待办 → 台账种类（点进事件日历时定位到那一条） */
const LEDGER_KIND: Record<string, string> = { criterion: "criterion", review: "thesis", action: "action" };
export const agendaLink = (e: CalendarEvent) =>
  e.ref && LEDGER_KIND[e.kind] ? `/calendar?${new URLSearchParams({ kind: LEDGER_KIND[e.kind]!, object: e.ref, due: e.date, ...(e.symbol ? { symbol: e.symbol } : {}) })}` : "/calendar";

export interface AgendaProps { title: string; day: string; company: CalendarEvent[]; tasks: CalendarEvent[]; loading: boolean; error?: boolean }
export function AgendaCard({ title, day, company, tasks, loading, error = false, hide = false }: AgendaProps & { hide?: boolean }) {
  const text = (s: string) => (hide ? maskPrivateText(s) : s);
  return (
    <Card title={title} meta={day} to="/calendar" toLabel="事件日历">
      {error ? <Quiet>日历这次没读到，进事件日历重试。</Quiet> : loading ? <Quiet>正在读取日历…</Quiet> : !company.length && !tasks.length ? <Quiet>这天没有自选、持仓的公司事件，也没有到期的观察和待办。</Quiet> : (
        <ul className="divide-y divide-line">
          {[...tasks, ...company].slice(0, 8).map((e, i) => (
            <li key={`${e.kind}-${e.ref ?? e.symbol ?? ""}-${i}`}>
              <Link to={agendaLink(e)} className="flex items-baseline gap-2 py-1.5 text-caption hover:text-1">
                <span className={cn("w-14 shrink-0", e.date < day ? "text-warn" : "text-3")}>{e.date < day ? "逾期" : KIND_META[e.kind]?.label ?? e.kind}</span>
                <span className="min-w-0 text-1">{e.symbol && e.name ? `${e.name} · ` : ""}{isTask(e) && e.detail[0] ? text(e.detail[0]) : e.title}</span>
                {isTask(e) && <span className="ml-auto shrink-0 text-micro text-3">{e.title}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function WeekCard({ weekly }: { weekly: WeeklyResult | null }) {
  const days = weekly?.days ?? [];
  return (
    <Card title="近 5 个交易日" to="/shortline/history" toLabel="历史与统计">
      {!weekly ? <Quiet>正在读取…</Quiet> : !days.length ? <Quiet>这几天没有读数。</Quiet> : (
        <table className="w-full text-caption">
          <thead className="text-micro text-3"><tr><th className="py-1 text-left font-normal">日期</th><th className="py-1 text-right font-normal">涨停</th><th className="py-1 text-right font-normal">最高板</th><th className="py-1 text-right font-normal">炸板率</th></tr></thead>
          <tbody>{days.map((d) => (
            <tr key={d.date} className="border-t border-line">
              <td className="num py-1.5 text-2">{d.date.slice(5)}</td>
              <td className="num py-1.5 text-right text-up">{d.limit_up ?? "—"}</td>
              <td className="num py-1.5 text-right text-1">{d.highest_board == null ? "—" : `${d.highest_board} 板`}</td>
              <td className="num py-1.5 text-right text-2">{d.broken_rate == null ? "—" : `${Math.round(d.broken_rate * 100)}%`}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Card>
  );
}

export function NewsPairCard({ review }: { review: NewsReview | null }) {
  const top = review?.themes.filter((t) => t.news.length).slice(0, 3) ?? [];
  return (
    <Card title="收盘消息复盘" to="/shortline" toLabel="盘面复盘">
      {!review ? <Quiet>正在配对…</Quiet> : !review.themes.length ? <Quiet>今天没有可配对的涨停题材。</Quiet> : (
        <>
          <p className="text-caption text-2"><span className="num text-1">{review.themes.length}</span> 个涨停题材里 <span className="num text-1">{review.matched}</span> 个找得到对应消息{top.length ? `：${top.map((t) => t.name).join("、")}` : ""}</p>
          {review.notes.map((n) => <p key={n} className="mt-1 text-micro text-3">{n}</p>)}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- 按时段排

export interface GlanceProps {
  stage: GlanceStage;
  v: WatchView;
  r: IntradayResult | null;
  hero: GlanceHero;
  hide: boolean;
  reminders: InboxItem[];
  onRead: (id: string) => void;
  mine: { rows: MineRow[]; loading: boolean; sinceNote: string };
  agenda: AgendaProps;
  nextAgenda: AgendaProps | null;
  verify: VerifyResult | null;
  weekly: WeeklyResult | null;
  newsReview: NewsReview | null;
}

/** 五个时段各排哪些卡片（顺序 = 这一段先看什么） */
export function GlanceView(p: GlanceProps) {
  const reminders = p.reminders.map((it) => <ReminderCard key={it.id} item={it} onRead={p.onRead} hide={p.hide} />);
  const mineEmpty = loadWatch().length || p.v.holdings.length ? "这段时间没有和自选、持仓有关的异动、快讯和公告。" : "自选和持仓里还没有股票。";
  const mine = <MineCard key="mine" rows={p.mine.rows} loading={p.mine.loading} sinceNote={p.mine.sinceNote} empty={mineEmpty} hide={p.hide} />;
  const agenda = <AgendaCard key="agenda" {...p.agenda} hide={p.hide} />;
  const next = p.nextAgenda ? <AgendaCard key="next" {...p.nextAgenda} hide={p.hide} /> : null;
  const checks = <ChecksCard key="checks" r={p.r} stage={p.stage} />;
  const cards: ReactNode[] =
    p.stage === "pre" ? [...reminders, checks, agenda, mine]
    : p.stage === "auction" ? [<FeedbackCard key="feedback" v={p.v} />, <MoversCard key="movers" v={p.v} title="自选竞价" />, checks, mine]
    : p.stage === "live" ? [<FeedbackCard key="feedback" v={p.v} />, mine, checks, <MoversCard key="movers" v={p.v} title="自选此刻" />, agenda]
    : p.stage === "closed" ? [...reminders, <VerifyCard key="verify" verify={p.verify} day={p.v.date} />, <NewsPairCard key="news" review={p.newsReview} />, mine, next]
    : [<WeekCard key="week" weekly={p.weekly} />, next, ...reminders, mine];
  return (
    <>
      <HeroView hero={p.hero} stage={p.stage} clock={p.v.clock} lunch={p.stage === "live" && p.v.phase === "lunch"} />
      <SinceAway v={p.v} r={p.r} hide={p.hide} />
      {cards}
    </>
  );
}

// ---------------------------------------------------------------- 取数

/** 收件箱：和侧栏未读数同一份查询（只在内存）；不等盘面，进页面就取 */
function useNotify() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: notifyKey, queryFn: ({ signal }) => backend.notify(signal), staleTime: 0, retry: false, refetchOnWindowFocus: true });
  const read = useCallback((id: string) => {
    const now = client.getQueryData<NotifyOverview>(notifyKey);
    if (now) client.setQueryData<NotifyOverview>(notifyKey, { ...now, inbox: { ...now.inbox, items: now.inbox.items.map((x) => (x.id === id ? { ...x, read: true } : x)) } });
    backend.notifyAction("inbox/read", { ids: [id] }).then(publishNotify).catch(() => {});
  }, [client]);
  return { items: q.data?.inbox.items ?? [], read };
}

/** 这一段要摊开哪几条提醒：盘前看今天的盘前提醒；收盘后看今天的收盘摘要；休市看没读的盘前提醒和收盘摘要（最多 2 条） */
export function pickReminders(items: InboxItem[], stage: GlanceStage, today: string): InboxItem[] {
  const ofJob = (job: string) => items.filter((x) => x.job === job);
  const todays = (xs: InboxItem[]) => xs.filter((x) => beijingText(x.at, "date") === today);
  if (stage === "pre" || stage === "auction") return todays(ofJob(PREMARKET_JOB)).slice(0, 1);
  if (stage === "closed") return todays(ofJob(CLOSE_JOB)).slice(0, 1);
  if (stage === "rest") return items.filter((x) => !x.read && (x.job === PREMARKET_JOB || x.job === CLOSE_JOB)).slice(0, 2);
  return [];
}

function useMine(v: WatchView | null, stage: GlanceStage | null, lastDay: string | null, hide: boolean) {
  const watch = useMemo(() => new Set(loadWatch().filter((c) => /^\d{6}$/.test(c))), []);
  const held = useMemo(() => new Set((v?.holdings ?? []).map((h) => h.code)), [v?.holdings]);
  // 盘面还没回来时先按北京时间的今天取快讯；回来以后日子不同才换
  const day = v?.date ?? beijingToday();
  const overnight = stage === "pre" || stage === "auction" || stage === "rest";
  const days = overnight && lastDay && lastDay !== day ? [lastDay, day] : [day];
  const live = stage === "live" || stage === "auction";
  // 快讯和公告同时取，都不等盘面：自选的公告一进来就取，持仓的等盘面带来代码再补（逐只一份查询，已取的不重取）
  const desks = useQueries({ queries: days.map((d) => ({ ...deskQuery.options(d), retry: false, refetchInterval: pollEvery(live ? 60_000 : false), refetchIntervalInBackground: false })) });
  const codes = [...new Set([...watch, ...held])].sort().slice(0, MAX_FILING_CODES);
  const filingReads = useQueries({ queries: codes.map((code) => ({ ...filingsQuery.options(code), retry: false })) });
  const news: DeskItem[] = desks.flatMap((q) => q.data?.items ?? []);
  const nameOf = new Map([...(v?.watchlist ?? []), ...(v?.holdings ?? [])].map((r) => [r.code, r.name]));
  const filings: MineFiling[] = codes.flatMap((code, i) => (filingReads[i]?.data ?? []).map((x) => ({ code, name: nameOf.get(code) ?? code, date: x.date, title: x.title.replace(/^[^:：]*[:：]/, ""), url: x.url })));
  const loading = desks.some((q) => q.isPending);

  const since = overnight && lastDay ? `${lastDay} 15:00` : `${day} 00:00`;
  const rows = v ? mineStream({ day, alerts: v.alerts ?? [], news, filings, watch, held, hide, since }) : [];
  return { rows, loading, sinceNote: overnight && lastDay ? `${lastDay.slice(5)} 收盘以后` : "今天" };
}

export function Companion() {
  const { on: hide } = usePrivacyMode();
  const poll = useWatchPoll();
  const v = poll.data;
  const stage = glanceStage(v);
  const { st } = useIntraday(null);
  const r = st.state === "done" ? st.r : null;
  // 各块同时取，不等盘面回来：题材读数（开仓判定）、收件箱、日历一进页面就发
  const themes = useWatchThemes(true, ["gate"]);
  const gate = themes.view?.gate?.data ?? null;
  const gateDay = themes.view?.quote_day ?? null;
  const today = v?.date ?? null;
  const lastDay = stage === "pre" || stage === "auction" || stage === "rest" ? (gateDay && gateDay !== today ? gateDay : r?.checks?.set_date ?? null) : today;

  const notify = useNotify();
  const calRead = useQuery(calendarQuery(10));
  const cal: CalendarResult | null = calRead.data ?? null;
  const calError = calRead.isError && !calRead.data;
  const verifyDay = stage === "closed" ? today : stage === "rest" ? gateDay : null;
  const [verifySt] = useShortlineView<VerifyResult>("shortline_verify", verifyDay, undefined);
  const verify = verifySt.state === "done" ? verifySt.data : null;
  // 交易日开盘前，题材读数带来的行情日就是今天：上一个交易日按本机记住的交易日历定（日历还没到时用写验证条件的那天）
  const prevDay = stage === "pre" ? (gateDay && gateDay !== today ? gateDay : latestClosedDay(tradingDayActions.state().calendar) ?? r?.checks?.set_date ?? null) : null;
  const [weeklySt] = useShortlineView<WeeklyResult>("shortline_weekly", stage === "rest" ? gateDay : stage === "pre" ? prevDay : stage === "closed" ? today : null, undefined);
  const weekly = weeklySt.state === "done" ? weeklySt.data : null;
  const newsReviewRead = useQuery({ ...newsReviewQuery.options(today ?? ""), enabled: stage === "closed" && !!today, retry: false });
  const newsReview: NewsReview | null = stage === "closed" ? newsReviewRead.data ?? null : null;
  const mine = useMine(v, stage, lastDay, hide);

  useAiPage({
    key: "companion",
    title: "今日速览",
    context: `今日速览（手机上看一眼）· 当前时段「${stage ? GLANCE_STAGE_TEXT[stage] : "读取中"}」。读数来自盯盘、明日验证、提醒和消息台；只描述已经发生的盘面，不荐股。`,
    suggestions: ["现在情绪在哪一档", "今天要验证的条件此刻怎么样"],
  });

  if (!v || !stage) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="今日速览" />
        <section aria-label="此刻" className="panel p-3">
          {poll.error ? <DataState error={poll.error} errorTitle="盘面没取到" onRetry={poll.refresh} /> : <DataState loading skeleton="metric" source="盘面" />}
        </section>
      </div>
    );
  }

  const heldOnly = new Set((cal?.symbols ?? []).filter((s) => !s.origin.includes("自选")).map((s) => s.symbol));
  const nextDay = (verify?.plan.next ?? null) || nearTradingDay(stage === "rest" ? (gateDay ?? v.date) : v.date, 1);
  // 逾期没处理的观察、条件、待办跟着第一张日历卡走（盘前、盘中是「今天」，收盘后、休市是「下一个交易日」）
  const agendaOf = (day: string, title: string): AgendaProps => {
    const items = dayAgenda(cal?.events ?? [], cal?.overdue ?? [], day, heldOnly, hide);
    // 有的来源还在取：这天还没有条目时不说「没有」
    return { title, day, loading: cal ? cal.stale === true && !items.company.length && !items.tasks.length : !calError, error: calError, ...items };
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="今日速览" />
      <PersonalStrip/>
      <GlanceView
        stage={stage} v={v} r={r} hide={hide}
        hero={glanceHero({ stage, v, r, gate, gateDay, settled: weekly?.days.at(-1) ?? null, prevDay })}
        reminders={pickReminders(notify.items, stage, v.date)} onRead={notify.read}
        mine={mine}
        agenda={agendaOf(v.date, "今天")}
        nextAgenda={stage === "closed" || stage === "rest" ? agendaOf(nextDay, "下一个交易日") : null}
        verify={verify} weekly={weekly} newsReview={newsReview}
      />
      <p className="mt-2 text-micro text-3">读数由程序按固定规则算出，只描述已经发生的盘面，不构成投资建议。持仓只在本机比对。</p>
    </div>
  );
}

/**
 * 预取今日速览的公开读数（侧栏入口悬停时调）：今天的消息台、上一个已收盘交易日的「近 5 个交易日」。
 * 不预取盘面轮询（里面带着自选和持仓）、提醒、日历、验证条件这些个人数据。
 */
export function prefetchCompanion(client: QueryClient): void {
  void client.prefetchQuery(deskQuery.options(beijingToday()));
  const settled = latestClosedDay(tradingDayActions.state().calendar);
  if (settled) void client.prefetchQuery(shortlineViewQuery.options({ id: "shortline_weekly", day: settled, days: undefined }));
}
