/**
 * 历史与统计:一页从上往下回答「今天在历史里算什么位置 → 这段时间怎么走的 → 龙头后来怎样 →
 * 前一天涨停的票第二天怎样 → 过去和现在还是不是同一个游戏」。
 * 2026-12 起把原来的 近 5 天 / 情绪历史 / 涨停样本 / 结构变化 四个分页合成这一页:
 * - 一个时间窗(近 10 / 20 / 30 / 60 个交易日)同时管情绪位置、走势、逐日读数和涨停样本,记在本机;
 *   龙头谱系固定近 5 个交易日、结构变化固定「最近 10 天 vs 之前 20 天」,各自在标题旁写明。
 * - 旧地址照常用:/shortline/weekly、/history 落在页首,/samples、/structure 进来直接滚到那一段。
 * - 涨停样本和结构变化要逐日拉数据,滚到附近(或直接点进来)才取,不和首屏抢连接。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAiPage } from "../../../core/ai/pageContext";
import { useBusyAll } from "./busy";
import { safeArray } from "./format";
import { DiffView, SeriesTable, StatsView, historySummary } from "./HistoryTab";
import { HistoryTrends } from "./HistoryTrends";
import { SamplesCaveat, SamplesView, samplesSummary } from "./SamplesTab";
import { StructureView, structureSummary } from "./StructureTab";
import { useShortlineView } from "./useView";
import type { HistoryResult, SamplesResult, StructureResult, WeeklyResult } from "./viewTypes";
import { GapsAndSource, ViewSlot, WindowPicker } from "./ViewBits";
import { WeeklyView, weeklySummary, type ViewTabProps } from "./WeeklyTab";

export type StatsFocus = "weekly" | "history" | "samples" | "structure";
/** 情绪历史后端最多 60 天、涨停样本最少 10 天:两边都能取的几档 */
export const STATS_WINDOWS = [10, 20, 30, 60];
export const STATS_WINDOW_KEY = "askill:stats-window";
const DEFAULT_WINDOW = 30;

export function readStatsWindow(): number {
  try {
    const v = Number(localStorage.getItem(STATS_WINDOW_KEY));
    return STATS_WINDOWS.includes(v) ? v : DEFAULT_WINDOW;
  } catch { return DEFAULT_WINDOW; }
}

/** 页内各段:锚点 id、目录上的说法 */
export const STATS_SECTIONS = [
  { id: "stats-position", label: "今天在历史里" },
  { id: "stats-trend", label: "走势" },
  { id: "stats-leaders", label: "龙头后来" },
  { id: "stats-samples", label: "涨停次日" },
  { id: "stats-structure", label: "结构变了没有" },
  { id: "stats-series", label: "逐日读数" },
] as const;
type SectionId = (typeof STATS_SECTIONS)[number]["id"];
const FOCUS_SECTION: Partial<Record<StatsFocus, SectionId>> = { samples: "stats-samples", structure: "stats-structure" };

function Block({ id, title, note, children }: { id: SectionId; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4 space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line pb-1.5">
        <h2 id={`${id}-title`} className="text-body font-semibold text-1">{title}</h2>
        {note && <span className="text-caption text-3">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** 滚到附近才挂上(去取数);没有 IntersectionObserver 的环境给一个按钮 */
function Deferred({ ready, label, children }: { ready: boolean; label: string; children: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(ready);
  useEffect(() => { if (ready) setNear(true); }, [ready]);
  useEffect(() => {
    const el = ref.current;
    if (near || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  if (near) return <>{children()}</>;
  return (
    <div ref={ref} className="panel p-4">
      <button type="button" onClick={() => setNear(true)} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">读取{label}</button>
    </div>
  );
}

function SamplesBlock({ day, days, refreshNonce, onBusy, onData }: { day: string; days: number; refreshNonce: number; onBusy: (b: boolean) => void; onData: (r: SamplesResult | null) => void }) {
  const [st] = useShortlineView<SamplesResult>("shortline_samples", day, days, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  useEffect(() => { onData(r); }, [r, onData]);
  return (
    <div className="space-y-3">
      <SamplesCaveat text={r?.sample_caveat} />
      <ViewSlot st={st} label="涨停样本" slow="第一次取要逐日拉东财数据,可能要几十秒">{(d) => <SamplesView r={d} />}</ViewSlot>
    </div>
  );
}

function StructureBlock({ day, refreshNonce, onBusy, onData }: { day: string; refreshNonce: number; onBusy: (b: boolean) => void; onData: (r: StructureResult | null) => void }) {
  const [st, reload] = useShortlineView<StructureResult>("shortline_structure", day, undefined, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  useEffect(() => { onData(r); }, [r, onData]);
  return <ViewSlot st={st} label="结构变化">{(d) => <StructureView r={d} onChanged={reload} />}</ViewSlot>;
}

const BUSY_KEYS = ["history", "weekly", "samples", "structure"] as const;

export function StatsPage({ day, refreshNonce, onBusy, focus = "weekly" }: ViewTabProps & { focus?: StatsFocus }) {
  const [days, setDaysState] = useState(readStatsWindow);
  const setDays = (n: number) => {
    setDaysState(n);
    try { localStorage.setItem(STATS_WINDOW_KEY, String(n)); } catch { /* 存不了就只管这一次 */ }
  };
  const busy = useBusyAll(BUSY_KEYS, onBusy);
  const [hst] = useShortlineView<HistoryResult>("shortline_history", day, days, refreshNonce, busy.history);
  const [wst] = useShortlineView<WeeklyResult>("shortline_weekly", day, undefined, refreshNonce, busy.weekly);
  const [samples, setSamples] = useState<SamplesResult | null>(null);
  const [structure, setStructure] = useState<StructureResult | null>(null);
  const h = hst.state === "done" ? hst.data : null;
  const w = wst.state === "done" ? wst.data : null;

  // 从 /samples、/structure 进来:滚到那一段(只在进门时滚一次)
  const target = FOCUS_SECTION[focus];
  useEffect(() => {
    if (target) document.getElementById(target)?.scrollIntoView?.({ block: "start" });
  }, [target]);

  const context = [
    h ? historySummary(h) : "情绪历史:还在取",
    w ? weeklySummary(w) : "",
    samples ? samplesSummary(samples) : "",
    structure ? structureSummary(structure) : "",
  ].filter(Boolean).join("\n\n");
  useAiPage(h || w ? {
    key: `shortline:stats:${day}:${days}`,
    title: `历史与统计 ${day}`,
    context,
    suggestions: ["复盘日的情绪在这段时间里算热还是冷,哪几项在两头", "前几天的最高板现在表现如何", "哪种打法相对「全体涨停」基准真的多赚,样本够不够"],
  } : null);

  /** 走势和逐日读数跟着情绪历史:还在取 / 没取到(写原因)分开说 */
  const waiting = hst.state === "failed" ? `情绪历史没取到(${hst.why || "原因不明"}),这一段画不了。` : "等情绪历史取回来。";
  const jump = (id: SectionId) => document.getElementById(id)?.scrollIntoView?.({ block: "start", behavior: "smooth" });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="页内目录" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
          {STATS_SECTIONS.map((s) => (
            <button key={s.id} type="button" onClick={() => jump(s.id)} className="text-2 underline-offset-2 hover:text-1 hover:underline">{s.label}</button>
          ))}
        </nav>
        <WindowPicker value={days} options={STATS_WINDOWS} onChange={setDays} label="统计看多少个交易日" />
      </div>

      <Block id="stats-position" title="今天在历史里" note={`和前 ${days} 个交易日比`}>
        <ViewSlot st={hst} label="情绪历史" slow="第一次取要逐日拉东财数据,可能要几十秒">{(d) => (
          <div className="grid gap-4 xl:grid-cols-2">
            <StatsView c={d.context} />
            <DiffView d={d.diff} />
          </div>
        )}</ViewSlot>
      </Block>

      <Block id="stats-trend" title="走势" note={`六项读数近 ${days} 个交易日,缺数据处断线`}>
        {h ? <HistoryTrends r={h} /> : <p role="status" className="text-caption text-3">{waiting}</p>}
      </Block>

      <Block id="stats-leaders" title="龙头后来" note="固定近 5 个交易日">
        <ViewSlot st={wst} label="近 5 天热度">{(d) => <WeeklyView r={d} />}</ViewSlot>
      </Block>

      <Block id="stats-samples" title="涨停次日" note={`前一天涨停的票第二天怎样 · 近 ${days} 个交易日 · 不是策略回测`}>
        <Deferred ready={focus === "samples"} label="涨停样本">
          {() => <SamplesBlock day={day} days={days} refreshNonce={refreshNonce} onBusy={busy.samples} onData={setSamples} />}
        </Deferred>
      </Block>

      <Block id="stats-structure" title="结构变了没有" note="固定最近 10 个交易日对比之前 20 个">
        <Deferred ready={focus === "structure"} label="结构变化">
          {() => <StructureBlock day={day} refreshNonce={refreshNonce} onBusy={busy.structure} onData={setStructure} />}
        </Deferred>
      </Block>

      <Block id="stats-series" title="逐日读数" note="从新到旧;取不到的日子写原因,不填 0">
        {h ? <>
          <SeriesTable r={h} />
          <GapsAndSource gaps={safeArray<string>(h.gaps)} source={h.source} />
        </> : <p role="status" className="text-caption text-3">{waiting}</p>}
      </Block>
    </div>
  );
}
