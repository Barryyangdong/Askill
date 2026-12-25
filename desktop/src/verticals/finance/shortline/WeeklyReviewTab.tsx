/**
 * 情绪复盘 · AI 周报:选中那天所在的一周(周一起、到那天为止),情绪走势 / 题材轮动 / 验证回看 三段 + 本周汇总。
 * 写法、核对和 AI 复盘同一套(段落卡片、数字三档、查看依据直接复用 ReviewTab 的部件);后台写,切走页面不打断。
 * 旁边的「本周我的交易」从交易日志在本机算:🔴 只在页面上显示,不进 AI 资料包,也不登记成 AI 页面上下文。
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query/keys";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { BookOpenCheck, NotebookPen } from "lucide-react";
import { backend } from "@/lib/backend";
import { moneySigned, tone, type JournalRow, type JournalView } from "@/lib/journal";
import { hideIf } from "@/lib/privacy";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { useAiPage } from "../../../core/ai/pageContext";
import { cleanReason } from "./api";
import { safeArray } from "./format";
import { DataChangeNote, POLL_MS, ReportLayout, RewriteProgress, RunControls, VersionBar, clock, dataChangeNote, unsavedNote, useRunActions, writtenBy } from "./ReviewTab";
import { ReviewOutline } from "./ReviewOutline";
import { useReviewTiming, type ReviewTiming } from "./reviewTiming";
import { useShortlineView } from "./useView";
import type { ReviewDataChange, ReviewRun, ReviewStage, SavedWeekly, WeeklyReviewResult } from "./viewTypes";
import { ViewSlot } from "./ViewBits";
import type { ViewTabProps } from "./WeeklyTab";

const STATUS_TEXT: Record<ReviewStage["status"], string> = { pending: "排队中", running: "在写…", done: "", failed: "没写成", skipped: "跳过", cancelled: "已停止" };
const md = (d: string) => d.slice(5);

// ---------------------------------------------------------------- 本周我的交易(只在本机)
export interface WeekTrades {
  /** 这一周卖光的(按最后一笔卖出的日子算) */
  closed: number; win: number; loss: number; even: number;
  /** 卖光那几笔的已实现盈亏合计;一笔都算不出就是 null */
  net: number | null;
  /** 这一周补记的(没有成交明细,只有盈亏 %) */
  manual: number;
  /** 这一周第一次买入的(含还没卖完的) */
  opened: number;
  planned: number; unplanned: number; untagged: number;
}

/** 从交易日志的行里数出 from..to(含两头)这一周的交易。卖光的按盈亏金额分输赢,补记的按盈亏 % 分 */
export function weekTrades(rows: JournalRow[], from: string, to: string): WeekTrades {
  const inWeek = (d: string | null | undefined) => !!d && d >= from && d <= to;
  const out: WeekTrades = { closed: 0, win: 0, loss: 0, even: 0, net: null, manual: 0, opened: 0, planned: 0, unplanned: 0, untagged: 0 };
  for (const r of rows) {
    const ep = r.kind === "episode" ? r.episode : null;
    if (ep && inWeek(ep.first_buy)) out.opened++;
    const done = ep ? ep.closed && inWeek(ep.last_sell) : r.kind === "manual" && inWeek(r.date);
    if (!done) continue;
    if (ep) out.closed++; else out.manual++;
    const v = ep ? ep.realized_pnl : r.pnl_pct;
    if (typeof v === "number" && Number.isFinite(v)) {
      if (v > 0) out.win++; else if (v < 0) out.loss++; else out.even++;
      if (ep) out.net = (out.net ?? 0) + v;
    }
    if (r.as_planned === true) out.planned++; else if (r.as_planned === false) out.unplanned++; else out.untagged++;
  }
  if (out.net !== null) out.net = Math.round(out.net * 100) / 100;
  return out;
}

export function MyWeekCard({ view, from, to, hide }: { view: JournalView | null; from: string; to: string; hide: boolean }) {
  const head = (
    <p className="mb-2 flex flex-wrap items-baseline gap-x-2 text-body font-semibold text-1">
      <span className="inline-flex items-center gap-1.5"><BookOpenCheck className="h-4 w-4 text-3" /> 本周我的交易</span>
      <span className="text-micro font-normal text-3">{md(from)} 到 {md(to)} · 只在本机算、只在这里显示，不发给 AI</span>
    </p>
  );
  if (!view) return <div className="panel p-4">{head}<p className="text-caption text-3">交易日志读取中…</p></div>;
  if (!view.available) return <div className="panel p-4">{head}<p className="text-caption text-3">交易日志暂时算不了：{view.reason}</p></div>;
  const w = weekTrades(safeArray<JournalRow>(view.rows), from, to);
  const done = w.closed + w.manual;
  return (
    <div className="panel p-4">
      {head}
      {!done && !w.opened ? <p className="text-caption text-3">这一周没有卖光的交易，也没有新开的。</p> : (
        <ul className="num space-y-1 text-caption">
          {done > 0 && (
            <li>
              卖光 <b>{w.closed}</b> 笔{w.manual ? <>、补记 <b>{w.manual}</b> 笔</> : null}：赚 <b className="text-up">{w.win}</b> · 亏 <b className="text-down">{w.loss}</b>
              {w.even ? <> · 持平 {w.even}</> : null}
              {w.net !== null && <> · 卖光那几笔合计 <b className={tone(w.net)}>{hideIf(hide, moneySigned(w.net))}</b></>}
            </li>
          )}
          {done > 0 && <li className="text-2">按计划 {w.planned} · 没按计划 {w.unplanned}{w.untagged ? ` · 没标 ${w.untagged}` : ""}</li>}
          {w.opened > 0 && <li className="text-2">这一周新开 {w.opened} 笔（含还没卖完的）</li>}
        </ul>
      )}
      <Link context={{date:to}} to="/journal" className="mt-2 inline-block text-caption text-2 underline-offset-2 hover:text-1 hover:underline">去交易日志看明细 →</Link>
    </div>
  );
}

/**
 * 交易日志主视图：和交易日志页同一个查询（own 前缀，只在内存里，不进浏览器存储、不进 AI），
 * 看过交易日志再来周报（或反过来）直接用，不再各取一次。
 */
function useJournalOnce(): JournalView | null {
  const read = useQuery({ queryKey: queryKeys.own.any("journal"), queryFn: ({ signal }) => backend.journal(signal), staleTime: Infinity });
  if (read.data !== undefined) return read.data;
  return read.isError ? { available: false, reason: cleanReason(read.error instanceof Error ? read.error.message : String(read.error)) } as JournalView : null;
}

// ---------------------------------------------------------------- 周报正文
type Shown = { date: string; settled: boolean | null; ai: string; gaps: string[]; stages: ReviewStage[]; when: string; days: string[]; changes?: ReviewDataChange[] };

export function WeeklyBody({ v }: { v: Shown }) {
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-x-2 text-micro text-3">
        <span>{[writtenBy(v.ai), v.when, v.days.length ? `算进来的交易日 ${v.days.map(md).join("、")}` : ""].filter(Boolean).join(" · ")}</span>
      </p>
      <DataChangeNote changes={v.changes} noun="周报" />
      {v.settled === false && (
        <p role="status" className="warn-icon text-caption text-warn">写的时候 {v.date} 还没收盘，那天的数字后来可能变了；收盘后可以再写一版。</p>
      )}
      <ReportLayout stages={v.stages} verdictLabel="本周定性" gaps={safeArray<string>(v.gaps)}
        source="AI 按这一周每天的情绪读数、题材、最高标和明日验证对账写（和其余分页同源）；数字和证据编号由程序核对。不含个人交易" />
    </div>
  );
}

const fromRun = (x: ReviewRun, days: string[]): Shown => ({ ...x, days, when: `${clock(x.started_at)} 开始` });
const fromSaved = (x: SavedWeekly): Shown => ({ ...x, stages: safeArray<ReviewStage>(x.sections), days: safeArray<string>(x.days), when: `${clock(x.finished_at || x.created_at)} 写完`, changes: safeArray<ReviewDataChange>(x.data_changes) });

/** 页面显示哪一份(见 ReviewTab.shownReview):Agent 面板的上下文用同一个函数取 */
export function shownWeekly(r: WeeklyReviewResult, pick: string | null): { running: ReviewRun | null; saved: SavedWeekly | null; index: number } {
  const running = safeArray<ReviewRun>(r.runs).find((x) => !x.done) ?? null;
  const versions = safeArray<SavedWeekly>(r.versions);
  const i = Math.max(0, versions.findIndex((x) => x.id === pick));
  return { running, saved: versions[i] ?? null, index: i };
}

export function WeeklyReviewView({ r, onChanged, myWeek, pick: pickProp, onPick, timing }: { r: WeeklyReviewResult; timing?: ReviewTiming; onChanged: () => void; myWeek?: React.ReactNode; pick?: string | null; onPick?: (id: string | null) => void }) {
  const runs = safeArray<ReviewRun>(r.runs);
  const versions = safeArray<SavedWeekly>(r.versions);
  const lastUnsaved = runs.filter((x) => x.done).map(unsavedNote).find((x) => x !== null) ?? null;
  const [ownPick, setOwnPick] = useState<string | null>(null);
  const pick = pickProp !== undefined ? pickProp : ownPick;
  const setPick = onPick ?? setOwnPick;
  const { running, saved: shown } = shownWeekly(r, pick);
  const a = useRunActions(() => backend.shortlineWeeklyReviewStart(r.date), () => running ? backend.shortlineWeeklyReviewCancel(running.id) : Promise.resolve(), () => setPick(null), onChanged);

  const scope = <p className="text-caption text-3">写 {r.week_start} 起这一周（到 {r.date} 为止）：情绪走势、题材轮动、明日验证回看三项，最后汇总成一句定性和下周看点。</p>;
  return (
    <div className="space-y-4">
      <RunControls running={running} a={a} date={r.date} noun="周报" lastUnsaved={lastUnsaved} startIcon={<NotebookPen />} timing={timing}
        startLabel={versions.length ? "再写一版" : `让 AI 写 ${md(r.week_start)} 这一周的周报`}
        extra={!running && shown ? (
          <VersionBar versions={versions} shownId={shown.id} onPick={setPick} label="周报版本" lead={`这一周写过 ${versions.length} 版：`}
            text={(x) => `截至 ${md(x.date)} · ${clock(x.finished_at || x.created_at)}`} />
        ) : undefined} />
      {/* 写的是哪一周、哪三项：有周报时是周报上面的一行小字；还没写时空状态里有 */}
      {(running || shown) && scope}

      {myWeek}

      {running && shown && <RewriteProgress run={running} />}
      {shown ? <WeeklyBody v={fromSaved(shown)} />
        : running ? <WeeklyBody v={fromRun(running, [])} />
        : <div className="panel p-4"><p className="text-body font-medium text-1">{md(r.week_start)} 起这一周（到 {md(r.date)} 为止）还没写过 AI 周报。写出来有这些：</p><ReviewOutline kind="weekly" /></div>}
    </div>
  );
}

const stageLines = (stages: ReviewStage[]) => stages.map((s) => `【${s.label}】${s.status === "done" ? s.text : STATUS_TEXT[s.status] || "没写成"}`);

/** 给右下角 Agent 面板的页面上下文:页面上正显示的那一份周报正文(市场数据);「本周我的交易」不放进来 */
export function weeklySummary(r: WeeklyReviewResult, pick: string | null = null): string {
  const { running, saved: v, index } = shownWeekly(r, pick);
  if (running && !v) return [`${r.week_start} 起这一周的 AI 周报正在写(${clock(running.started_at)} 开始),页面上是写到一半的这一版:`, ...stageLines(safeArray<ReviewStage>(running.stages))].join("\n");
  if (!v) return `${r.week_start} 起这一周还没写过 AI 周报。`;
  const n = safeArray<SavedWeekly>(r.versions).length;
  const which = n > 1 ? `;这一周写过 ${n} 版,这是${index === 0 ? "最新一版" : "用户选的较早一版,不是最新"}` : "";
  const rewriting = running ? ";新的一版正在写,页面上还是这一版" : "";
  const changed = dataChangeNote(v.data_changes, "周报");
  return [`${r.week_start} 起这一周的 AI 周报(截至 ${v.date},${clock(v.finished_at || v.created_at)} 写完${which}${rewriting}):`,
    ...(changed ? [changed] : []), ...stageLines(safeArray<ReviewStage>(v.sections))].join("\n");
}

export function WeeklyReviewTab({ day }: ViewTabProps) {
  const [st, reload] = useShortlineView<WeeklyReviewResult>("shortline_weekly_review", day, undefined, {
    refetchInterval: (d) => d && safeArray<ReviewRun>(d.runs).some((x) => !x.done) ? POLL_MS : false,
  });
  const r = st.state === "done" ? st.data : null;
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => { setPick(null); }, [day]);
  const journal = useJournalOnce();
  const { on: hide } = usePrivacyMode();
  const timing = useReviewTiming(day, "weekly");
  useAiPage(r ? {
    key: `shortline:weekly-review:${r.week_start}`,
    title: `AI 周报 ${r.week_start} 起`,
    context: weeklySummary(r, pick),
    suggestions: ["这份周报里哪几句证据最弱", "情绪走势和题材轮动两段有没有矛盾", "下周要看的几条条件合不合理"],
  } : null);
  return (
    <ViewSlot st={st} label="AI 周报">
      {(d) => <WeeklyReviewView r={d} onChanged={reload} pick={pick} onPick={setPick} timing={timing} myWeek={<MyWeekCard view={journal} from={d.week_start} to={d.date} hide={hide} />} />}
    </ViewSlot>
  );
}
