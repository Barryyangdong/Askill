/**
 * 盯盘 · 竞价与盘中路径:昨日涨停股 09:25 竞价强弱、全天 6 个时点的情绪路径、昨晚验证条件的盘中读数。
 * 移植自 Vibe AStock v2.0.0 的「竞价与分时」页。快照由后台在时点窗口里自动存(程序开着就行),
 * 过了时点补不回来;非交易时段不冒充当场快照。和 VA 的不同:路径柱按红涨绿跌上色(VA 那里写反了)。
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { queryKeys } from "@/lib/query/keys";
import { remembered } from "@/lib/query/lastSeen";
import { beijingToday } from "../../../core/lib/beijingTime.ts";
import { replaySnapshots } from "@/lib/intradayReplay";
import { DataStamp } from "@/components/ui/DataStamp";
import { Camera, ClipboardCheck, Gavel, Route } from "lucide-react";
import { backend } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { useAiPage } from "../../../core/ai/pageContext";
import { cleanReason } from "./api";
import { Section } from "./FactsPanels";
import { finite, pctColor, rate, reading, safeArray, signed } from "./format";
import { GapsAndSource } from "./ViewBits";
import type { CaptureResult, CheckItem, IntradayResult, Slot, SlotRow, Snapshot } from "./watchTypes";
import { Notice } from "@/components/ui/Notice";
import { DataState } from "@/components/ui/DataState";
import { StockLink } from "@/components/StockLink";
import { sectorName } from "./sectorName";

const STATE_TEXT: Record<SlotRow["state"], string> = { saved: "已存", failed: "没存成", skipped: "休市", missing: "没存到", upcoming: "待存" };
const STATE_STYLE: Record<SlotRow["state"], string> = {
  saved: "border-transparent bg-selected text-1",
  failed: "border-warn/50 text-warn",
  skipped: "border-transparent bg-layer text-3",
  missing: "border-transparent bg-layer text-3",
  upcoming: "border-dashed border-line-strong text-3",
};
/** 09:25 那张是开盘价口径(高开率);盘中各时点是最新价口径(红盘率)。标错是概念错误 */
export const upLabel = (s: Slot) => (s === "09:25" ? "高开" : "红盘");

function SlotStrip({ slots }: { slots: SlotRow[] }) {
  return (
    <ol aria-label="今天各时点的快照" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {slots.map((s) => (
        <li key={s.slot} className={cn("rounded border px-2.5 py-1.5 text-caption", STATE_STYLE[s.state])} title={s.reason ?? undefined}>
          <div className="flex items-center justify-between gap-1">
            <b className="font-mono font-medium">{s.slot}</b>
            <span>{STATE_TEXT[s.state]}</span>
          </div>
          <div className="num mt-0.5 text-micro leading-snug text-3">
            {s.state === "saved" && s.snapshot ? `${s.snapshot.clock} 存 · ${s.snapshot.cohort.sample}/${s.snapshot.cohort.expected} 只`
              : s.state === "upcoming" ? `${s.slot}–${s.window_end} 自动存`
              : s.reason ?? ""}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Big({ value, label, className }: { value: string; label: string; className?: string }) {
  return <div className="min-w-0 px-3 first:pl-0"><div className={cn("num text-metric font-semibold text-1", className)}>{value}</div><div className="mt-0.5 text-micro text-3">{label}</div></div>;
}

function Auction({ snap, reason, basisLabel, day = null }: { snap: Snapshot | null; reason: string | null; basisLabel: string; /** 不是今天的给日期，标题旁写明 */ day?: string | null }) {
  const on = day?.slice(5), title = `昨日涨停股 · ${on ? "" : "今日"}竞价强弱`;
  if (!snap) {
    return (
      <Section icon={Gavel} title={title} meta={on}>
        <p role="status" className="text-body text-3">{reason ?? "09:25 竞价快照没有"}</p>
      </Section>
    );
  }
  const c = snap.cohort;
  const tiers = Object.entries(c.by_tier ?? {});
  return (
    <Section icon={Gavel} title={on ? title : `${title}（${snap.clock} 存）`} meta={on && <span className="num">{on} {snap.clock} 存</span>}
      hint={`样本是 ${snap.prev_date} 收盘封住的 ${c.expected} 只，取到竞价行情 ${c.sample} 只。口径：${basisLabel}。`}>
      <div className="grid grid-cols-2 gap-y-3 sm:grid-cols-4 sm:divide-x sm:divide-line">
        <Big value={signed(c.median)} label="中位数（多数人的体感）" className={pctColor(c.median)} />
        <Big value={signed(c.avg)} label="均值" className={pctColor(c.avg)} />
        <Big value={rate(c.up_rate)} label={`高开占比（${c.up_count}/${c.sample}）`} />
        <Big value={`${c.deep_loss_5}`} label="低开超 5%" className="text-down" />
      </div>
      {c.coverage_rate < 0.8 && <p className="mt-2 text-micro text-warn">当时只取到 {rate(c.coverage_rate)} 的样本，读数不代表全体。</p>}
      {tiers.length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <div className="mb-2 text-micro font-medium text-3">分昨日板位 —— 首板和高位板的竞价含义完全不同</div>
          <div className="flex flex-wrap gap-2">
            {tiers.map(([k, t]) => (
              <div key={k} className="min-w-[8.5rem] flex-1 rounded bg-layer px-3 py-2">
                <div className="text-caption font-medium text-1">{k} <span className="num font-normal text-3">({t.sample} 只)</span></div>
                <div className={cn("num text-title font-semibold", pctColor(t.median))}>{signed(t.median)}</div>
                <div className="num text-micro text-3">高开 {rate(t.up_rate)} · 均 {signed(t.avg)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      {safeArray(c.top_boards).length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <div className="mb-2 text-micro font-medium text-3">最高标（{c.top_board_level} 板）· 客观读数</div>
          <div className="flex flex-wrap gap-2">
            {c.top_boards.map((t) => (
              <span key={t.code} className="rounded bg-layer px-2.5 py-1 text-caption">
                <StockLink code={t.code} name={t.name} /> <span className="text-3"><span className="font-mono">{t.code}</span>{t.sector ? ` · ${sectorName(t.sector)}` : ""}</span>
                <b className={cn("num ml-1.5 font-medium", pctColor(t.pct))}>{signed(t.pct)}</b>
              </span>
            ))}
          </div>
        </div>
      )}
      {snap.live_reason && <p className="mt-3 text-micro text-3">全市场涨停 / 炸板家数：{snap.live_reason}。</p>}
    </Section>
  );
}

const n = (v: number | null | undefined, unit = "") => (finite(v) === null ? "—" : `${v}${unit}`);

function PathTable({ slots, closed, day }: { slots: SlotRow[]; closed: boolean; /** 不是今天的给日期，标题旁写明 */ day: string | null }) {
  const saved = slots.filter((s) => s.snapshot);
  const maxAbs = Math.max(1, ...saved.map((s) => Math.abs(s.snapshot!.cohort.median)));
  return (
    <Section icon={Route} title={day ? "情绪路径" : "今日情绪路径"} meta={day && <span className="num">{day.slice(5)}</span>}
      hint="同样是收盘 -2%,「早上 +3% 一路杀下来」和「早上 -5% 修复上来」是完全不同的两天，只看收盘值读不出这个差别。上排是昨日涨停股的中位涨幅（承接强弱），下面是当时全市场的涨停 / 炸板家数（扩散或退潮）。">
      {saved.length === 0 ? <p role="status" className="text-body text-3">{closed ? "这一天休市，没有盘中路径。" : !day ? "这一天还没有存到时点快照。后台在 09:25 / 09:35 / 10:00 / 11:30 / 14:00 / 15:00 自动存，程序开着就行。" : "这一天没存到时点快照（当时程序没开着，或取数失败）。"}</p> : (
        <>
          <div className="flex items-end gap-3" aria-hidden>
            {slots.map((s) => {
              const m = s.snapshot?.cohort.median;
              return (
                <div key={s.slot} className="flex-1 text-center">
                  <div className={cn("num text-caption font-medium", m == null ? "text-3" : pctColor(m))}>{m == null ? "—" : signed(m)}</div>
                  <div className={cn("mx-auto mt-1 w-full rounded-xs", m == null ? "bg-layer" : m > 0 ? "bg-up/60" : m < 0 ? "bg-down/60" : "bg-flat/40")}
                    style={{ height: `${m == null ? 4 : Math.max(4, (Math.abs(m) / maxAbs) * 56)}px` }} />
                  <div className="mt-1 font-mono text-micro text-3">{s.slot}</div>
                </div>
              );
            })}
          </div>
          <div className="mt-3 overflow-x-auto">
            <table aria-label="各时点读数" className="num w-full text-left text-caption">
              <thead className="text-micro text-3">
                <tr>{["时点", "存的时间", "中位", "均值", "红盘 / 高开", "跌超 5%", "样本", "涨停", "炸板", "跌停", "最高板", "封板率", "1进2"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-1 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {saved.map((s) => {
                  const p = s.snapshot!, c = p.cohort, l = p.live;
                  return (
                    <tr key={s.slot} className="border-t border-line">
                      <td className="px-2 py-1 font-mono font-medium text-1">{s.slot}</td>
                      <td className="px-2 py-1 font-mono text-3">{p.clock}</td>
                      <td className={cn("px-2 py-1 num font-semibold", pctColor(c.median))}>{signed(c.median)}</td>
                      <td className={cn("px-2 py-1 num", pctColor(c.avg))}>{signed(c.avg)}</td>
                      <td className="px-2 py-1">{upLabel(s.slot)} {rate(c.up_rate)}</td>
                      <td className="px-2 py-1 text-down">{c.deep_loss_5}</td>
                      <td className={cn("px-2 py-1", c.coverage_rate < 0.8 && "text-warn")}>{c.sample}/{c.expected}</td>
                      <td className="px-2 py-1 text-up">{l ? n(l.limit_up) : "—"}</td>
                      <td className="px-2 py-1">{l ? n(l.broken) : "—"}</td>
                      <td className="px-2 py-1 text-down">{l ? n(l.limit_down) : "—"}</td>
                      <td className="px-2 py-1">{l ? n(l.highest_board, "板") : "—"}</td>
                      <td className="px-2 py-1">{l ? rate(l.seal_rate) : "—"}</td>
                      <td className="px-2 py-1">{l ? rate(l.promotion_1to2) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-micro leading-relaxed text-3">
            「红盘 / 高开」：09:25 那张按开盘价算是高开占比，之后各时点按当时最新价算是红盘占比。样本标黄 = 当时行情只回来不到八成，那个点不代表全体。
            09:25 是集合竞价，还没有当天的涨停 / 炸板池，所以那一行全市场家数是「—」。
          </p>
        </>
      )}
    </Section>
  );
}

/** 和「明日验证」同一套写法和颜色(成立 / 不成立不是涨跌,不用红绿);盘中只是临时对照,前面加「暂」 */
const VERDICT: Record<string, { text: string; cls: string }> = {
  yes: { text: "暂成立", cls: "bg-selected text-1" },
  no: { text: "暂不成立", cls: "bg-layer text-2" },
  none: { text: "判不了", cls: "bg-layer text-3" },
};
const verdictOf = (v: boolean | null) => VERDICT[v === true ? "yes" : v === false ? "no" : "none"]!;

function Checks({ checks, date, closed, today }: { checks: IntradayResult["checks"]; date: string; closed: boolean; today: boolean }) {
  const items = safeArray<CheckItem>(checks?.items);
  const empty = !checks ? "验证条件还没读到。"
    : closed ? `${date} 休市,没有盘中读数。`
    : checks.set_date ? `${checks.set_date} 晚上没写验证条件。在情绪复盘的「明日验证」里写。`
    : today ? "还没存到时点快照,存下第一张后才有读数可对。条件在情绪复盘的「明日验证」里写。"
    : "这一天没存到时点快照,没有盘中读数可对。";
  return (
    <Section icon={ClipboardCheck} title={`${today || !checks?.set_date ? "昨晚" : `${checks.set_date.slice(5)} 晚上`}的验证条件 · 盘中读数`} meta={today ? undefined : <span className="num">对照 {date.slice(5)}</span>}
      hint={`${checks?.set_date ?? "上一个交易日"} 晚上在「明日验证」里写的条件，拿 ${date} 各时点的读数先对一对。盘中读数只是临时对照，成不成立以收盘为准；只在收盘后才有的读数如实标出来，不硬凑。`}>
      {items.length === 0 ? <p className="text-body text-3">{empty}</p> : (
        <div className="divide-y divide-line">
          {items.map((it) => (
            <div key={it.id} className="py-2 first:pt-0">
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <b className="font-medium text-1">{it.label}</b>
                <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">预期{it.direction_label}</span>
                <span className="num text-3">昨天 {reading(it.base_value, it.kind, it.unit)}</span>
                {it.reason && <span className="text-micro text-2">· {it.reason}</span>}
              </div>
              {it.close_only ? <p className="mt-1 text-micro text-3">这项只在收盘后才有读数，盘中不判断。</p> : (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {it.points.map((p) => {
                    const v = verdictOf(p.verified);
                    return (
                      <span key={p.slot} className="num inline-flex items-center gap-1 rounded bg-layer px-1.5 py-0.5 text-micro">
                        <span className="font-mono text-3">{p.slot}</span>
                        <span>{reading(p.value, it.kind, it.unit)}</span>
                        {p.actual_label && <span className="text-3">{p.actual_label}</span>}
                        <span className={cn("rounded-xs px-1 text-micro font-medium", v.cls)}>{v.text}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

export function IntradayView({ r, onCapture, capturing, captureMsg }: { r: IntradayResult; onCapture: (() => void) | null; capturing: boolean; captureMsg: string | null }) {
  const closed = r.trading_day === false;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-3">
          {r.date}{r.today ? "（今天）" : ""} · {closed ? "休市，不存快照" : r.today ? "后台在每个时点的窗口里自动存一张（程序开着就行），过了时点补不回来" : "当天存下的时点快照，没存的补不回来"}
        </p>
        {onCapture && !closed && (
          <Button size="sm" variant="secondary" onClick={onCapture} disabled={capturing}
            title="在时点窗口里立刻存一张（窗口外会告诉你哪几个时间能存）"
            icon={<Camera className={cn(capturing && "animate-pulse")} />}>
            现在存一张
          </Button>
        )}
      </div>
      {captureMsg && <p role="status" className="text-caption text-2">{captureMsg}</p>}
      <SlotStrip slots={r.slots} />
      <DataStamp mode="snapshot" dataAt={r.slots.some(s => s.snapshot) ? r.date : null} />
      <Auction snap={r.auction} reason={r.auction_reason} basisLabel={r.basis_labels.open} day={r.today ? null : r.date} />
      <PathTable slots={r.slots} closed={closed} day={r.today ? null : r.date} />
      <Checks checks={r.checks} date={r.date} closed={closed} today={r.today} />
      {safeArray<string>(r.warnings).map((w) => <Notice key={w} role="status" className="text-micro text-2">{w}</Notice>)}
      <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />
    </div>
  );
}

export function intradaySummary(r: IntradayResult): string {
  const out = [`盯盘 · 竞价与盘中路径,${r.date}${r.today ? "(今天)" : ""}${r.trading_day === false ? ",休市" : ""}。`];
  out.push(`时点快照:${r.slots.map((s) => `${s.slot} ${STATE_TEXT[s.state]}${s.reason && s.state !== "saved" ? `(${s.reason})` : ""}`).join(";")}`);
  const a = r.auction;
  if (a) {
    const c = a.cohort;
    out.push(`09:25 竞价(${a.prev_date} 涨停 ${c.expected} 只,取到 ${c.sample} 只,${r.basis_labels.open}):中位 ${signed(c.median)},均 ${signed(c.avg)},高开占比 ${rate(c.up_rate)},低开超 5% ${c.deep_loss_5} 只;分板位 ${Object.entries(c.by_tier).map(([k, t]) => `${k} 中位 ${signed(t.median)}(${t.sample})`).join(",")};最高标 ${c.top_board_level} 板 ${c.top_boards.map((t) => `${t.name} ${signed(t.pct)}`).join("、")}`);
  } else out.push(`09:25 竞价:${r.auction_reason ?? "没有"}`);
  const saved = r.slots.filter((s) => s.snapshot && s.slot !== "09:25");
  if (saved.length) out.push(`盘中路径:${saved.map((s) => { const p = s.snapshot!; const l = p.live; return `${s.slot} 昨日涨停股中位 ${signed(p.cohort.median)},红盘 ${rate(p.cohort.up_rate)}${l ? `,全市场涨停 ${n(l.limit_up)} 炸板 ${n(l.broken)} 跌停 ${n(l.limit_down)} 最高 ${n(l.highest_board, "板")}` : ""}`; }).join(";")}`);
  const items = safeArray<CheckItem>(r.checks?.items);
  if (items.length) out.push(`昨晚(${r.checks?.set_date})的验证条件盘中读数(临时,以收盘为准):${items.map((it) => `${it.label} 预期${it.direction_label}(昨 ${reading(it.base_value, it.kind, it.unit)}):${it.close_only ? "只在收盘后判断" : it.points.map((p) => `${p.slot} ${reading(p.value, it.kind, it.unit)} ${verdictOf(p.verified).text}`).join(",") || "还没有读数"}`).join(";")}`);
  if (r.warnings.length) out.push(`提醒:${r.warnings.join(";")}`);
  if (r.gaps.length) out.push(`缺口:${r.gaps.join(";")}`);
  return out.join("\n");
}

export type IntradayState = { state: "loading" } | { state: "done"; r: IntradayResult } | { state: "failed"; why: string };

/** 浏览器记住的只有全市场的时点快照：自己写的验证条件、由它带出来的缺口都不留 */
const publicOnly = (r: IntradayResult): IntradayResult => ({ ...r, checks: null, gaps: [] });

/** 竞价与盘中路径：先摆上次看到的快照再换新的；按日取；今天还有待存时点时，页面开着每分钟重读一次（时点到了后台自动存），页面切走时停。
 * 15:00 那张存好（或休市）以后读数不会再变，不再空转 */
export function intradayOptions(date: string | null) {
  const queryKey = queryKeys.market.watch("intraday", date ?? "today");
  const seen = remembered<IntradayResult>(queryKey, publicOnly, (r) => r.date === (date ?? beijingToday()) && Array.isArray(r.slots));
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }) => { const r = await backend.shortlineIntraday<IntradayResult>(date, signal); seen.save(r); return r; },
    ...seen.initial(),
    staleTime: 0,
    retry: false,
    refetchIntervalInBackground: false,
    refetchInterval: pollEvery<IntradayResult>((query) =>
      query.state.data?.today && query.state.data.slots.some((s) => s.state === "upcoming") ? 60_000 : false),
  };
}

export function useIntraday(date: string | null) {
  const client = useQueryClient();
  const options = intradayOptions(date);
  const read = useQuery(options);
  // 最近一次没取到就报没取到（和以前一样不拿旧的顶着）；取到就是这一份
  const st: IntradayState = read.isError && read.errorUpdatedAt >= read.dataUpdatedAt
    ? { state: "failed", why: cleanReason(read.error.message) }
    : read.data ? { state: "done", r: read.data } : { state: "loading" };
  const reload = () => { void client.invalidateQueries({ queryKey: options.queryKey, exact: true }); };
  // 手动存一张：写操作，不重试、不乐观更新；存完重读这一天
  const capturing_ = useMutation({
    mutationFn: () => backend.shortlineIntradayCapture<CaptureResult>(),
    onSettled: (_data, error) => { if (!error) reload(); },
  });
  const c = capturing_.data;
  const captureMsg = capturing_.isError
    ? cleanReason(capturing_.error instanceof Error ? capturing_.error.message : String(capturing_.error))
    : c ? (c.already ? `${c.slot} 这张已经存过了。` : c.ok ? `${c.slot} 存好了。` : `${c.slot} 没存成:${c.reason ?? "原因不明"}`) : null;
  const capture = async () => { capturing_.reset(); await capturing_.mutateAsync().catch(() => undefined); };
  return { st, reload, capture, capturing: capturing_.isPending, captureMsg };
}

/** 已存时点里最新的一张（有全市场家数的优先） */
export function latestSnapshot(r: IntradayResult | null): Snapshot | null {
  const saved = (r?.slots ?? []).filter(s => s.snapshot).map(s => s.snapshot!);
  return saved.filter(s => s.live).at(-1) ?? saved.at(-1) ?? null;
}

export { Auction, PathTable, Checks, SlotStrip };

export function IntradayTab({ date }: { date: string | null }) {
  const { st, capture, capturing, captureMsg } = useIntraday(date);
  const [cutoff, setCutoff] = useState("");
  const full = st.state === "done" ? st.r : null;
  const r = full && cutoff ? replaySnapshots(full, cutoff) : full;
  useAiPage(r ? { key: `watch:intraday:${r.date}:${cutoff}`, title: `竞价与盘中路径 ${r.date}${cutoff ? ` · 截至采集 ${cutoff}` : ""}`, context: `${cutoff ? `仅包含采集时间不晚于 ${cutoff} 的存档快照。\n` : ""}${intradaySummary(r)}`,
    suggestions: ["今天竞价承接和昨天收盘比是强是弱", "盘中路径是一路走强还是冲高回落", "昨晚的验证条件现在看哪些在兑现"] } : null);
  if (st.state === "loading") return <DataState loading skeleton="table" rows={6} source="竞价与盘中路径" />;
  if (st.state === "failed") return <DataState error={st.why || "原因不明"} errorTitle="竞价与盘中路径没取到" />;
  return <>
    <div className="mb-3 flex flex-wrap items-center gap-2 text-caption">
      <label htmlFor="snapshot-cutoff" className="text-2">快照回看</label>
      <select id="snapshot-cutoff" value={cutoff} onChange={e => setCutoff(e.target.value)} className="h-7 rounded border border-line-strong bg-selected px-1.5">
        <option value="">全部已存时点</option>
        {st.r.slots.filter(s => s.state === "saved" && s.snapshot && Number.isFinite(Date.parse(s.snapshot.captured_at))).map(s => <option key={s.slot} value={s.snapshot!.captured_at}>截至 {s.slot}（实际采集 {s.snapshot!.clock}）</option>)}
      </select>
      <span className="text-3">{cutoff ? "仅展示所选采集时间及之前的快照" : "使用当场存档，缺失时点不补造"}</span>
    </div>
    <IntradayView r={r!} onCapture={!cutoff && st.r.today ? () => void capture() : null} capturing={capturing} captureMsg={cutoff ? null : captureMsg} />
  </>;
}
