import { queryClient } from "@/lib/query/client";
import { peekCalendar, publishCalendar } from "@/lib/query/personal";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { privateDisplay } from "@/lib/privacy";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { CalendarBand } from "./CalendarBand";
import { CalendarTargets } from "./CalendarTargets";
import { StockLink } from "@/components/StockLink";
import { Link } from "react-router-dom";
import { AlertTriangle, RefreshCw, SearchX } from "lucide-react";
import "../components/myStocks.css";
import { PageHeader } from "@/components/ui/PageHeader";
import { DataState } from "@/components/ui/DataState";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { backend, ApiError } from "@/lib/backend";
import { GROUP_LABEL, aiVisibleEvents, aiVisibleGaps, badgeOf, dayLabel, groupByDate, groupOf, type CalendarEvent, type CalendarResult, type EventGroup } from "@/lib/calendar";
import { PERSONAL_TRADES_TO_AI } from "@/lib/brand";
import { storageGet, storageSet } from "@/lib/storage";
import { shortTime } from "@/lib/chatSources";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";

/**
 * /calendar 事件日历（挂在「资讯」下，2026-12-21）：接下来会发生什么。
 * 题材催化（宏观日历里程序按题材词表认出题材的会议、政策、数据，配上题材最近的涨停只数）+ 宏观要事 + 我的票的公司事件
 * （自选和持仓的定期报告、解禁、除权除息、财报日）排成一条时间轴。资讯的「政策与外围」只有已经发生的消息，没有往前看的日历，所以单列这一页。
 * 自己写的复核日（提醒条件、论点、待办到期）搬到了「提醒 · 我设的」；旧链接（?kind=&object=）转过去。只列来源给的日期，不打分、不给买卖建议。
 */

const LINK = "text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current";
/** 事件类型徽章：不按类型换颜色（不用彩虹色），只按几类明暗区分 */
const BADGE: Record<EventGroup, string> = {
  company: "bg-layer text-2",
  catalyst: "bg-selected text-1",
  macro: "text-2 shadow-[inset_0_0_0_1px_hsl(var(--line-strong))]",
  other: "text-3 shadow-[inset_0_0_0_1px_hsl(var(--line))]",
  ledger: "bg-selected text-1",
};
const GROUPS: EventGroup[] = ["catalyst", "macro", "company", "other"];
const DEFAULT_GROUPS: EventGroup[] = ["catalyst", "macro", "company"];
const DAY_OPTIONS = [{ key: "7", label: "7 天" }, { key: "30", label: "30 天" }, { key: "90", label: "90 天" }] as const;
type Days = (typeof DAY_OPTIONS)[number]["key"];

/** 显示哪几类：默认题材催化、宏观要事、我的票；其余宏观（海外零散数据、别国会议）要自己打开 */
function readGroups(): Set<EventGroup> {
  // 旧版存的是「公司 / 台账 / 宏观」三类，没有版本头；认不出就用新的默认
  const raw = storageGet("vr-calendar-groups");
  const picked = raw?.startsWith("v3:") ? raw.slice(3).split(",").filter((g): g is EventGroup => (GROUPS as string[]).includes(g)) : DEFAULT_GROUPS;
  return new Set(picked);
}

function ThemeChips({ e, date }: { e: CalendarEvent; date: string | null | undefined }) {
  if (!e.themes?.length) return null;
  return <span className="mt-1 flex flex-wrap gap-1">{e.themes.map((t) => (
    <Link key={t.name} to={`/shortline/themes?theme=${encodeURIComponent(t.name)}${date ? `&date=${date}` : ""}`}
      className="inline-flex h-5 items-center gap-1 rounded-xs bg-layer px-1.5 text-micro text-1 hover:bg-selected">
      {t.name}{t.limit_up !== null && <span className="num text-3">{t.limit_up > 0 ? `涨停 ${t.limit_up}` : "没有涨停"}</span>}
    </Link>
  ))}</span>;
}

function EventRow({ e, hide, catalystDate }: { e: CalendarEvent; hide: boolean; catalystDate: string | null | undefined }) {
  const g = groupOf(e);
  return <li data-event={g} className="cal-entry flex flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:gap-3">
    <span className={cn("w-16 shrink-0 rounded-xs px-1.5 py-0.5 text-center text-micro leading-4", BADGE[g])}>{badgeOf(e)}</span>
    <div className="min-w-0 flex-1">
      <p className="text-body text-1">
        {e.symbol && <span className="mr-1.5 font-medium"><StockLink code={e.symbol} name={e.name || e.symbol} /><span className="ml-1 font-mono text-caption text-3">{e.name ? e.symbol : ""}</span></span>}
        {/* 宏观的 name 是国家;标题本身以国家开头时(「美国10年期国债拍卖」)不再重复 */}
        {!e.symbol && e.kind === "macro" && e.name && !e.title.startsWith(e.name) && <span className="mr-1.5 text-caption text-3">{e.name}</span>}
        <span>{privateDisplay(hide, e.title)}</span>
        {e.estimated && <span className="ml-1.5 rounded-xs bg-warn/10 px-1 text-micro text-warn">预估</span>}
      </p>
      {e.detail.length > 0 && <p className="mt-0.5 text-caption leading-5 text-2">{privateDisplay(hide, e.detail.join(" · "))}</p>}
      {!hide&&e.symbol&&/^\d{6}$/.test(e.symbol)&&<Link className="link text-caption mr-2" to={`/intel/flash?symbol=${e.symbol}`}>核对相关快讯</Link>}
      <ThemeChips e={e} date={catalystDate} />
    </div>
    {/* 宏观条目来源都一样，统一写在时间轴下面；公司事件逐条写来源和取数时间 */}
    {e.kind !== "macro" && <span className="shrink-0 text-micro leading-5 text-3 sm:text-right">{e.source}{e.fetched_at && <span className="num block">{shortTime(e.fetched_at)} 取</span>}</span>}
  </li>;
}

export function Calendar() {
  const { on: hide } = usePrivacyMode();
  const [days, setDays] = useState<Days>(() => (DAY_OPTIONS.some((o) => o.key === storageGet("vr-calendar-days")) ? storageGet("vr-calendar-days") as Days : "30"));
  const [chosen, setChosen] = useState("");
  const [groups, setGroups] = useState<Set<EventGroup>>(readGroups);
  // 日历是个人数据：首帧先摆查询层内存里那份（侧栏、今日速览取过的），取到的再放回去；不进浏览器存储
  const [received, setData] = useState<CalendarResult | null>(() => peekCalendar(queryClient, Number(days)));
  const data = received?.window.days === Number(days) ? received : null;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const my = ++seq.current;
    setLoading(true);
    try {
      // 宏观每次都取(没打开时也取),切换显示不用再等一轮
      const r = await backend.calendar({ days: Number(days), refresh });
      if (my === seq.current) { setData(r); setError(""); publishCalendar(queryClient, Number(days), r); }
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [days]);
  useEffect(() => { setError(""); void load(false); return () => { ++seq.current; }; }, [load]);

  const toggleGroup = (g: EventGroup) => setGroups((prev) => {
    const next = new Set(prev);
    if (next.has(g)) next.delete(g); else next.add(g);
    storageSet("vr-calendar-groups", `v3:${[...next].join(",")}`);
    return next;
  });

  // 自己写的复核日在「提醒 · 我设的」，这里只留过了预约日还没出的定期报告
  const overdueOther = useMemo(() => (data?.overdue ?? []).filter((e) => groupOf(e) === "company"), [data]);
  const shown = useMemo(() => (data?.events ?? []).filter((e) => groupOf(e) !== "ledger" && groups.has(groupOf(e))), [data, groups]);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g, (data?.events ?? []).filter((e) => groupOf(e) === g).length])) as Record<EventGroup, number>, [data]);
  const byDate = useMemo(() => groupByDate(shown), [shown]);
  const selected = byDate.some(d => d.date === chosen) ? chosen : "";
  const timeline = selected ? byDate.filter(d => d.date === selected) : byDate;
  const macroSource = useMemo(() => (data?.events ?? []).find((e) => e.kind === "macro"), [data]);

  useAiPage({
    key: "calendar",
    title: "事件日历",
    context: data
      ? `事件日历 ${data.window.from} 到 ${data.window.to}(北京时间):\n`
        + [...aiVisibleEvents(data, overdueOther, PERSONAL_TRADES_TO_AI).map((e) => `已过期未处理 ${e.date} ${e.name || e.symbol || ""} ${e.title} ${e.detail.join(";")}`),
          ...aiVisibleEvents(data, data.events, PERSONAL_TRADES_TO_AI).filter((e) => groupOf(e) !== "other" && groupOf(e) !== "ledger").slice(0, 80).map((e) => `${e.date} [${GROUP_LABEL[groupOf(e)]}] ${e.name || ""}${e.symbol ? `(${e.symbol})` : ""} ${e.title} ${e.detail.join(";")}${e.themes?.length ? ` 题材:${e.themes.map((t) => `${t.name}${t.limit_up !== null ? `(${data.catalyst_date ?? ""}涨停${t.limit_up})` : ""}`).join("、")}` : ""}`)].join("\n")
        + (aiVisibleGaps(data, PERSONAL_TRADES_TO_AI).length ? `\n没取到:${aiVisibleGaps(data, PERSONAL_TRADES_TO_AI).join(";")}` : "")
      : "事件日历:还没取到。",
    suggestions: ["未来两周有哪些题材催化", "我的票接下来有什么公司事件"],
  });

  const today = data?.window.from ?? "";
  const noSymbols = data && data.symbols.length === 0;
  return <div>
    <PageHeader title="事件日历"
      description="仅列已披露日期，不打分、不给买卖建议。"
      status={data || error
        ? <StatusChip tone={error || (data && data.gaps.length > 0) ? "warn" : "idle"} detailLabel="取数状态"
            text={!data ? "没取到" : error ? "此范围尚未更新" : data.gaps.length > 0 ? `${data.gaps.length} 处没查到` : `${data.window.days} 天`}
            meta={data ? `${data.window.from.slice(5)} 至 ${data.window.to.slice(5)}` : undefined}>
            {data && <p>{data.window.from} 至 {data.window.to}（北京时间）· 自选和持仓共 {data.symbols.length} 只。</p>}
            {error && data && <p className="text-warn">上次快照 {data.generated_at}，此范围尚未更新。</p>}
            {data && data.gaps.length > 0 && <p>有 {data.gaps.length} 个来源这次没取到或没有来源，列在页面最下面；时间轴上没有它们的事件不代表真的没有。</p>}
          </StatusChip>
        : undefined}
      info={<InfoButton label="事件日历的说明">
        <p>能对上题材的会议和政策、宏观要事，加上我的票的公司事件（定期报告、解禁、除权除息、财报日），排成一条时间轴。</p>
        <p>自己写的复核日在「提醒 · 我设的」。第一次取数要逐只查，自选多时需要十几秒到半分钟。</p>
        {macroSource && data && <p>
          题材催化、宏观要事和其余宏观来自{macroSource.source}{macroSource.fetched_at ? `（${shortTime(macroSource.fetched_at)} 取）` : ""}。
          题材是程序按题材词表在标题里认出来的，{data.catalyst_date ? `带数的是 ${data.catalyst_date} 这个题材的涨停只数，那天题材树里没有它的不写数` : "题材热度这次没取到"}；只说明有这件事，不代表会影响股价。
        </p>}
      </InfoButton>}
      actionsLabel="事件日历工具"
      actions={<ToolbarGroup>
        <SegmentedToggle label="看多少天" value={days} options={[...DAY_OPTIONS]} onChange={(v) => { setChosen(""); setDays(v); storageSet("vr-calendar-days", v); }} disabled={loading} />
        <IconButton label="重新取数" icon={<RefreshCw />} busy={loading} disabled={loading} onClick={() => { void load(true); }} />
      </ToolbarGroup>} />

    <CalendarTargets hide={hide} revision={data?.generated_at ?? ""} toObservations />

    <div className="cal-overview">
    <div className="ms-chips" role="group" aria-label="事件类别">
      {GROUPS.map((g) => <button key={g} type="button" aria-pressed={groups.has(g)} data-event={g} onClick={() => { setChosen(""); toggleGroup(g); }}
        className="ms-chip">
        {GROUP_LABEL[g]}{data ? <span className="num text-micro text-3">{data.gaps.length && !counts[g] ? "—" : counts[g]}</span> : null}
      </button>)}
    </div>

    {data && shown.length > 0 && <CalendarBand window={data.window} groups={GROUPS} days={byDate} selected={selected}
      onSelect={setChosen} gaps={data.gaps.length} />}
    </div>

    {error && <p role="alert" className="mb-4 text-body alert-error">{error}</p>}
    {!data && !error && <div className="panel p-4"><DataState loading skeleton="table" rows={6} /><p className="mt-3 text-caption text-3">正在取数…第一次要逐只查，自选多时需要十几秒到半分钟。</p></div>}
    {data && <div className="space-y-5">
      {noSymbols && <p className="text-caption text-2">添加<Link to="/my-stocks?tab=watch" className={LINK}>自选股</Link>后可查看公司事件。</p>}

      {!selected && overdueOther.length > 0 && <Panel className="border-l-2 border-warn/70">
        <h2 className="mb-3 flex items-center gap-2 text-body font-semibold text-1"><AlertTriangle className="h-3.5 w-3.5 text-warn" strokeWidth={1.75} />逾期待处理<span className="num font-normal text-3">{overdueOther.length}</span></h2>
        <ul className="space-y-2">{overdueOther.map((e, i) => <li key={`${e.ref ?? e.symbol}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-body">
          <span className="num text-caption text-warn">{e.date}</span>
          <span className="w-full sm:w-auto sm:flex-1"><EventInline hide={hide} e={e} /></span>
        </li>)}</ul>
        <p className="mt-3 text-caption text-3">过了预约日的定期报告以公司公告为准。</p>
      </Panel>}

      <Panel title={selected ? <span className="flex flex-wrap items-center gap-3">当天事件 <button className="text-caption font-normal text-accent" type="button" onClick={() => setChosen("")}>查看完整时间轴</button></span> : "时间轴"}>
        {byDate.length === 0
          ? <p className="py-6 text-center text-body text-3">{groups.size === 0 ? "请选择事件类别。" : `这 ${data.window.days} 天里，选中的几类没有查到事件。`}{data.gaps.length > 0 ? "下面有没取到的来源，不代表那几只没有事件。" : ""}</p>
          : <ol className="space-y-4">{timeline.map((d) => {
            const lab = dayLabel(d.date, today);
            return <li key={d.date}>
              <p className="mb-1 flex items-baseline gap-2 border-b border-line pb-2 text-body"><span className="num font-semibold text-1">{lab.main}</span><span className={cn("text-caption", lab.rel === "今天" || lab.rel === "明天" ? "text-accent" : "text-3")}>{lab.rel}</span><span className="ml-auto text-caption text-3">{d.items.length} 条</span></p>
              <ul className="divide-y divide-line">{d.items.map((e, i) => <EventRow hide={hide} catalystDate={data.catalyst_date} key={`${e.kind}-${e.symbol}-${e.ref ?? ""}-${i}`} e={e} />)}</ul>
            </li>;
          })}</ol>}
      </Panel>

      {data.gaps.length > 0 && <Panel title={<span className="inline-flex items-center gap-2"><SearchX className="h-3.5 w-3.5 text-3" strokeWidth={1.75} />没查到的<span className="num font-normal text-3">{data.gaps.length}</span></span>}>
        <p className="mb-2 text-caption text-3">这些来源这次没取到或没有来源，时间轴上没有它们的事件不代表真的没有。</p>
        <ul className="space-y-1 text-caption text-2">{data.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
      </Panel>}
    </div>}
  </div>;
}

function EventInline({ e, hide }: { e: CalendarEvent; hide: boolean }) {
  return <>
    <span className={cn("mr-1.5 rounded-xs px-1 text-micro", BADGE[groupOf(e)])}>{badgeOf(e)}</span>
    {e.symbol && <span className="mr-1 font-medium">{e.name || e.symbol}</span>}
    <span>{privateDisplay(hide, e.title)}</span>
    {e.detail[0] && <span className="ml-1.5 text-caption text-3">{privateDisplay(hide, e.detail.join(" · "))}</span>}
    {e.fetched_at && <span className="ml-1.5 text-micro text-3">{e.source} · {shortTime(e.fetched_at)} 取</span>}
  </>;
}
