import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { privateDisplay } from "@/lib/privacy";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { CalendarTargets } from "./CalendarTargets";
import { StockLink } from "@/components/StockLink";
import { Link } from "react-router-dom";
import { AlertTriangle, RefreshCw, SearchX } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { backend, ApiError } from "@/lib/backend";
import { GROUP_LABEL, KIND_META, aiVisibleEvents, aiVisibleGaps, dayLabel, groupByDate, type CalendarEvent, type CalendarResult, type EventGroup } from "@/lib/calendar";
import { PERSONAL_TRADES_TO_AI } from "@/lib/brand";
import { storageGet, storageSet } from "@/lib/storage";
import { shortTime } from "@/lib/chatSources";
import type { VerdictResult } from "@/lib/verdicts";
import { VerdictPanel } from "@/components/ui/VerdictPanel";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";

const BTN = "inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer disabled:opacity-50";
/** 事件类型徽章：不按类型换颜色（不用彩虹色），只按「公司 / 我的台账 / 宏观」三档明暗区分 */
const BADGE: Record<EventGroup, string> = {
  company: "bg-layer text-2",
  ledger: "bg-selected text-1",
  macro: "text-3 shadow-[inset_0_0_0_1px_hsl(var(--line-strong))]",
};
const GROUPS: EventGroup[] = ["company", "ledger", "macro"];
const DAY_OPTIONS = [{ key: "7", label: "7 天" }, { key: "30", label: "30 天" }, { key: "90", label: "90 天" }] as const;
type Days = (typeof DAY_OPTIONS)[number]["key"];

/** 显示哪几类:默认公司事件 + 我的台账;宏观要自己打开(条目多,会把自选的事淹掉) */
function readGroups(): Set<EventGroup> {
  const raw = storageGet("vr-calendar-groups");
  const picked = raw ? raw.split(",").filter((g): g is EventGroup => (GROUPS as string[]).includes(g)) : ["company", "ledger"] as EventGroup[];
  return new Set(picked);
}

function objectLink(e: CalendarEvent) {
 if(!e.ref)return null;
 const kind=({criterion:'criterion',review:'thesis',action:'action'} as Record<string,string>)[e.kind];
 return kind?`/calendar?kind=${kind}&object=${encodeURIComponent(e.ref)}&due=${e.date}`:null;
}
function EventRow({ e, hide }: { e: CalendarEvent; hide: boolean }) {
  const meta = KIND_META[e.kind];
  return <li className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:gap-3">
    <span className={cn("w-16 shrink-0 rounded-xs px-1.5 py-0.5 text-center text-micro leading-4", BADGE[meta.group])}>{meta.label}</span>
    <div className="min-w-0 flex-1">
      <p className="text-body text-1">
        {e.symbol && <span className="mr-1.5 font-medium"><StockLink code={e.symbol} name={e.name || e.symbol} /><span className="ml-1 font-mono text-caption text-3">{e.name ? e.symbol : ""}</span></span>}
        {/* 宏观的 name 是国家;标题本身以国家开头时(「美国10年期国债拍卖」)不再重复 */}
        {!e.symbol && e.kind === "macro" && e.name && !e.title.startsWith(e.name) && <span className="mr-1.5 text-caption text-3">{e.name}</span>}
        <span>{objectLink(e)?<Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={objectLink(e)!}>{privateDisplay(hide, e.title)} · 查看原记录</Link>:privateDisplay(hide, e.title)}</span>
        {e.estimated && <span className="ml-1.5 rounded-xs bg-warn/10 px-1 text-micro text-warn">预估</span>}
      </p>
      {e.detail.length > 0 && <p className="mt-0.5 text-caption leading-5 text-2">{privateDisplay(hide, e.detail.join(" · "))}</p>}
    </div>
    <span className="shrink-0 text-micro leading-5 text-3 sm:text-right">{e.source}{e.fetched_at && <span className="num block">{shortTime(e.fetched_at)} 取</span>}</span>
  </li>;
}

export function Calendar() {
  const { on: hide } = usePrivacyMode();
  const [days, setDays] = useState<Days>(() => (DAY_OPTIONS.some((o) => o.key === storageGet("vr-calendar-days")) ? storageGet("vr-calendar-days") as Days : "30"));
  const [groups, setGroups] = useState<Set<EventGroup>>(readGroups);
  const [received, setData] = useState<CalendarResult | null>(null);
  const data=received?.window.days===Number(days)?received:null;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const [verdicts, setVerdicts] = useState<VerdictResult | null>(null);
  const [vErr, setVErr] = useState("");
  const vSeq = useRef(0);
  const [vLoading,setVLoading]=useState(true);

  const loadVerdicts = useCallback(async (refresh: boolean) => {
    const my = ++vSeq.current;setVLoading(true);
    try {
      const r = await backend.verdicts({ refresh });
      if (my === vSeq.current) { setVerdicts(r); setVErr(""); }
    } catch (e) {
      if (my === vSeq.current) setVErr(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {if(my===vSeq.current)setVLoading(false);}
  }, []);
  useEffect(() => { void loadVerdicts(false); return()=>{++vSeq.current;}; }, [loadVerdicts]);

  const load = useCallback(async (refresh: boolean) => {
    const my = ++seq.current;
    setLoading(true);
    try {
      // 宏观每次都取(没打开时也取),切换显示不用再等一轮
      const r = await backend.calendar({ days: Number(days), refresh });
      if (my === seq.current) { setData(r); setError(""); }
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [days]);
  useEffect(() => { setError("");void load(false); return()=>{++seq.current;}; }, [load]);
  // A pending verdict write may retain an older onChanged callback. Resolve
  // its refresh against the latest rendered range, not the range at save time.
  const currentLoad = useRef<typeof load | null>(load);
  currentLoad.current = load;
  useEffect(() => {
    currentLoad.current = load;
    return () => { currentLoad.current = null; };
  }, []);

  const toggleGroup = (g: EventGroup) => setGroups((prev) => {
    const next = new Set(prev);
    if (next.has(g)) next.delete(g); else next.add(g);
    storageSet("vr-calendar-groups", [...next].join(","));
    return next;
  });

  // 判过 / 改回待判后两边都重取:时间轴里的裁决点和过期卡片也要跟着变(走缓存,很快)
  const afterVerdict = useCallback(() => {
    if (!currentLoad.current) return;
    void loadVerdicts(false);
    void currentLoad.current(false);
  }, [loadVerdicts]);
  // 到期没判的判据在下面的「到期的判据」里逐条标记,这里只留论点、待办和过了预约日的定期报告
  const overdueOther = useMemo(() => (data?.overdue ?? []).filter((e) => e.kind !== "criterion"), [data]);

  const shown = useMemo(() => (data?.events ?? []).filter((e) => groups.has(KIND_META[e.kind].group)), [data, groups]);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g, (data?.events ?? []).filter((e) => KIND_META[e.kind].group === g).length])) as Record<EventGroup, number>, [data]);
  const byDate = useMemo(() => groupByDate(shown), [shown]);

  useAiPage({
    key: "calendar",
    title: "事件日历",
    context: data
      ? `事件日历 ${data.window.from} 到 ${data.window.to}(北京时间):\n`
        + [...(verdicts?.due ?? []).map((v) => `到期判据(${v.due},${v.type === "falsifier" ? "证伪条件" : "裁决点"}) ${v.name || ""}${v.symbol ? `(${v.symbol})` : ""}:${v.statement}\n  ${v.since} 以来公告:${v.facts.length ? `共 ${v.facts_total} 条,最近的:${v.facts.map((f) => `${f.date} ${f.title}`).join(";")}${v.facts_note ? `(${v.facts_note})` : ""}` : v.facts_note || "无"}`),
          ...aiVisibleEvents(data, overdueOther, PERSONAL_TRADES_TO_AI).map((e) => `已过期未处理 ${e.date} ${e.name || e.symbol || ""} ${e.title} ${e.detail.join(";")}`),
          ...aiVisibleEvents(data, data.events, PERSONAL_TRADES_TO_AI).filter((e) => e.kind !== "macro").slice(0, 60).map((e) => `${e.date} ${e.name || ""}${e.symbol ? `(${e.symbol})` : ""} ${e.title} ${e.detail.join(";")} [${e.source}]`)].join("\n")
        + (aiVisibleGaps(data, PERSONAL_TRADES_TO_AI).length ? `\n没取到:${aiVisibleGaps(data, PERSONAL_TRADES_TO_AI).join(";")}` : "")
      : "事件日历:还没取到。",
    suggestions: ["未来两周我要回来看哪几件事", "对照公告,把到期判据的相关事实列给我"],
  });

  const today = data?.window.from ?? "";
  const noSymbols = data && data.symbols.length === 0;
  return <div>
    <PageHeader title="事件日历"
      description="自选和持仓接下来的公司事件，加上台账里的裁决点、复核日和待办，排成一条时间轴。只列来源给的日期，不打分、不给买卖建议。"
      actions={<>
        <SegmentedToggle label="看多少天" value={days} options={[...DAY_OPTIONS]} onChange={(v) => { setDays(v); storageSet("vr-calendar-days", v); }} disabled={loading} />
        <button type="button" onClick={() => { void load(true); void loadVerdicts(true); }} disabled={loading} className={BTN}><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />{loading ? "取数中…" : "重新取数"}</button>
      </>} />

    <div className="mb-4 flex flex-wrap items-center gap-1 text-caption">
      <span className="mr-1 text-3">显示</span>
      {GROUPS.map((g) => <button key={g} type="button" aria-pressed={groups.has(g)} onClick={() => toggleGroup(g)}
        className={cn("inline-flex h-7 items-center gap-1.5 rounded border px-2 transition-colors", groups.has(g) ? "border-accent/60 bg-accent/10 text-1" : "border-line-strong text-2 hover:bg-layer hover:text-1")}>
        {GROUP_LABEL[g]}{data ? <span className="num text-micro text-3">{counts[g]}</span> : null}
      </button>)}
      {data && <span className="num ml-auto text-3">{data.window.from} 至 {data.window.to}（北京时间）· 自选和持仓共 {data.symbols.length} 只</span>}
    </div>

    {error && <p role="alert" className="mb-4 text-body alert-error">{error}</p>}
    {!data && !error && <p role="status" className="text-body text-3">正在取数…第一次要逐只查，自选多时需要十几秒到半分钟。</p>}

    <CalendarTargets hide={hide} revision={verdicts?.generated_at??''}/>
    <div className="mb-5"><VerdictPanel hide={hide} data={verdicts} error={vErr} loading={vLoading} onRetry={()=>void loadVerdicts(true)} onChanged={afterVerdict}/></div>
    {error&&data&&<p role="status" className="mb-3 text-caption text-warn">上次快照 {data.generated_at}，此范围尚未更新。</p>}
    {data && <div className="space-y-5">
      {noSymbols && <Panel><p className="text-body text-2">自选和持仓都是空的，只能显示台账里的日子{groups.has("macro") ? "和宏观日历" : ""}。可以先去<Link to="/my-stocks?tab=watch" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">自选股</Link>加几只。</p></Panel>}



      {overdueOther.length > 0 && <Panel className="border-l-2 border-warn/70">
        <h2 className="mb-3 flex items-center gap-2 text-body font-semibold text-1"><AlertTriangle className="h-3.5 w-3.5 text-warn" strokeWidth={1.75} />已经过了日子、还没处理<span className="num font-normal text-3">{overdueOther.length}</span></h2>
        <ul className="space-y-2">{overdueOther.map((e, i) => <li key={`${e.ref ?? e.symbol}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-body">
          <span className="num text-caption text-warn">{e.date}</span>
          <span className="w-full sm:w-auto sm:flex-1"><EventInline hide={hide} e={e} /></span>
        </li>)}</ul>
        <p className="mt-3 text-caption text-3">论点原文在个股研究页可以看到；过了预约日的定期报告以公司公告为准。</p>
      </Panel>}

      <Panel title="时间轴">
        {byDate.length === 0
          ? <p className="py-6 text-center text-body text-3">{groups.size === 0 ? "上面一类都没选。" : `这 ${data.window.days} 天里，选中的几类没有查到事件。`}{data.gaps.length > 0 ? "下面有没取到的来源，不代表那几只没有事件。" : ""}</p>
          : <ol className="space-y-4">{byDate.map((d) => {
            const lab = dayLabel(d.date, today);
            return <li key={d.date}>
              <p className="mb-1 flex items-baseline gap-2 border-b border-line pb-1.5 text-body"><span className="num font-semibold text-1">{lab.main}</span><span className={cn("text-caption", lab.rel === "今天" || lab.rel === "明天" ? "text-1" : "text-3")}>{lab.rel}</span></p>
              <ul className="divide-y divide-line">{d.items.map((e, i) => <EventRow hide={hide} key={`${e.kind}-${e.symbol}-${e.ref ?? ""}-${i}`} e={e} />)}</ul>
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
    <span className={cn("mr-1.5 rounded-xs px-1 text-micro", BADGE[KIND_META[e.kind].group])}>{KIND_META[e.kind].label}</span>
    {e.symbol && <span className="mr-1 font-medium">{e.name || e.symbol}</span>}
    <span>{objectLink(e)?<Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={objectLink(e)!}>{privateDisplay(hide, e.title)} · 查看原记录</Link>:privateDisplay(hide, e.title)}</span>
    {e.detail[0] && <span className="ml-1.5 text-caption text-3">{privateDisplay(hide, e.detail.join(" · "))}</span>}
    {e.fetched_at && <span className="ml-1.5 text-micro text-3">{e.source} · {shortTime(e.fetched_at)} 取</span>}
  </>;
}
