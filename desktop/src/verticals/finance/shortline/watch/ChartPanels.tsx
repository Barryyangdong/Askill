/**
 * 题材分时、题材日 K：跟着同编号联动选中的题材画；没选时画涨停家数最多的二级题材。
 * 个股的分时和日 K 在右侧个股抽屉里（看板上单击股票就打开），这两块不再画个股：点一只票，走势就出现在手边，不用去版面另一头找。
 * 数据来自视图 shortline_watch_themes 的 detail 动作（本机按成分股流通市值加权聚合的分时，攒不够时用腾讯板块指数；日 K 是回算指数或板块指数）。
 * 回放时分时只画到回放的那一分钟、日 K 只画到回放的那一天；源站只给最近一个交易日的分时，回放更早的日子时写明。
 */
import { useMemo } from "react";
import { EChart } from "@/components/ui/EChart";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { usePalette } from "@/components/ui/chartPalette";
import type { MinutePointPct, StockDetail, ThemeDetail, ThemeStat, TriedSource } from "../watchTypes";
import { BoardTip, findTheme, NOT_IN_UNIVERSE } from "./panelBits";
import { cutSeries } from "./frameViews";
import { useWatchDetail, type WatchThemes } from "./themesData";
import { useWatchData, useWatchLink } from "./WatchData";

/** 一个交易日的分钟刻度：09:30–11:30、13:00–15:00 */
export const SESSION_MINUTES: string[] = (() => {
  const out: string[] = [];
  const add = (from: number, to: number) => { for (let m = from; m <= to; m++) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`); };
  add(9 * 60 + 30, 11 * 60 + 30); add(13 * 60 + 1, 15 * 60);
  return out;
})();

export interface ChartTarget { kind: "stock" | "theme"; code: string; name: string; why: string }

/** 画哪个题材：联动选中的题材 → 涨停家数最多的二级题材（联动里选的个股不管：个股走势在个股抽屉里） */
export function useChartTarget(themes: WatchThemes): { target: ChartTarget | null; problem: string | null } {
  const link = useWatchLink();
  const sel = link.group || link.deck ? link.selection : null;
  if (sel?.theme) {
    const stat = findTheme(themes.view, sel.theme);
    return stat ? { target: { kind: "theme", code: stat.code, name: stat.name, why: link.deck ? "本页联动" : `联动 ${link.group}` }, problem: null }
      : { target: null, problem: themes.view ? NOT_IN_UNIVERSE(sel.theme) : "题材名单还没取到" };
  }
  const top: ThemeStat | undefined = [...(themes.view?.themes?.data?.level2 ?? [])].sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99))[0];
  return top ? { target: { kind: "theme", code: top.code, name: top.name, why: "没选题材，默认涨停最多的" }, problem: null } : { target: null, problem: themes.view ? "题材名单里没有二级题材" : null };
}

/** pct：回放时由调用方按回放的那一刻 / 那一天算好传进来（undefined = 用此刻的报价；null = 写「—」，不拿今天的涨幅冒充） */
function Head({ target, detail, extra, pct: at }: { target: ChartTarget; detail: ThemeDetail | StockDetail | null; extra?: string | null; pct?: number | null }) {
  const pct = at !== undefined ? at : detail?.kind === "stock" ? detail.quote?.pct : detail?.kind === "theme" ? detail.stat?.pct : null;
  return (
    <p className="wp-chart-head">
      <b>{detail?.name ?? target.name}</b><span className="num">{target.kind === "stock" ? target.code : "题材"}</span>
      <Num value={pct} unit="%" signed colorBy="sign" />
      <span>{target.why}</span>{extra && <span>{extra}</span>}
    </p>
  );
}

function useDetailFor(target: ChartTarget | null) {
  const d = useWatchData();
  return useWatchDetail(target?.kind ?? "stock", target?.code ?? null, Boolean(target), d.mode === "live", d.replay);
}

// ---------------------------------------------------------------- 分时

export function MinutePanel({ themes }: { themes: WatchThemes }) {
  const d = useWatchData();
  const { target, problem } = useChartTarget(themes);
  const detail = useDetailFor(target);
  const p = usePalette();
  const replayDate = d.mode === "replay" ? d.replay?.date ?? null : null;
  const clock = d.mode === "replay" ? d.frame?.t ?? d.replay?.clock ?? null : null;
  const minute = detail.data?.minute ?? null;
  const wrongDay = Boolean(replayDate && minute && minute.date !== replayDate);
  const snap = replayDate && target && (wrongDay || !minute) ? findTheme(themes.view, target.name) : null;
  const frameStat = snap && d.frame?.themes?.find(row => row.code === snap.code);
  const lastClose = detail.data?.kind === "stock" ? detail.data.quote?.last_close ?? null : null;
  const option = useMemo(() => {
    if (!minute || wrongDay) return null;
    const pts: MinutePointPct[] = cutSeries(minute.points, clock);
    if (!pts.length) return null;
    const usePrice = pts.some(x => x.price != null) && lastClose != null;
    // 横轴固定是整个交易时段（09:30–11:30、13:00–15:00），盘中只画到已经有的那一分钟，和常见分时图一样
    const times = SESSION_MINUTES;
    const byTime = new Map(pts.map(x => [x.time.slice(0, 5), x]));
    const at = (t: string) => byTime.get(t) ?? null;
    const y = (x: MinutePointPct | null) => (x == null ? null : usePrice ? x.price ?? null : x.pct ?? null);
    const base = usePrice ? lastClose! : 0;
    return {
      animation: false,
      grid: { left: 6, right: 15, top: 12, bottom: 5, containLabel: true },
      tooltip: { confine: true, axisPointer: { type: "cross" }, trigger: "axis", valueFormatter: (v: unknown) => (typeof v === "number" ? (usePrice ? v.toFixed(2) : `${v.toFixed(2)}%`) : "—") },
      xAxis: { type: "category", data: times, boundaryGap: false, axisLabel: { interval: (i: number) => ["09:30", "10:30", "11:30", "14:00", "15:00"].includes(times[i]!) }, axisTick: { show: false } },
      yAxis: { type: "value", scale: true, axisLabel: { formatter: (v: number) => (usePrice ? v.toFixed(2) : `${v.toFixed(1)}%`) } },
      series: [
        { name: usePrice ? "价格" : "涨跌幅", type: "line", showSymbol: false, data: times.map(t => y(at(t))), connectNulls: false, areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: p.primary }, { offset: 1, color: "transparent" }] }, opacity: 0.23 }, lineStyle: { color: p.primary, width: 1.7 }, itemStyle: { color: p.primary },
          markLine: { silent: true, symbol: "none", lineStyle: { color: p.axis, type: "dashed" }, label: { show: true, position: "insideStartTop", formatter: usePrice ? "昨收" : "0%", color: p.text, fontSize: 11 }, data: [{ yAxis: base }] } },
        ...(usePrice && pts.some(x => x.avg != null) ? [{ name: "均价", type: "line", showSymbol: false, data: times.map(t => at(t)?.avg ?? null), connectNulls: false, lineStyle: { color: p.benchmark, width: 1 }, itemStyle: { color: p.benchmark } }] : []),
      ],
    };
  }, [minute, wrongDay, clock, lastClose, p]);
  const reason = problem ?? (detail.error ? `没取到：${detail.error}` : detail.data && !minute ? detail.data.minute_reason ?? "没有分时" : wrongDay ? `源站只给最近一个交易日（${minute!.date}）的分时，回放的 ${replayDate} 没有逐分钟线` : null);
  return (
    <Panel title="题材分时" dense actions={<span className="watch-board-actions"><BoardTip label="题材分时的口径">点题材联动到这里；个股的分时点股票名在右侧抽屉里看。题材取本机每分钟按成分股流通市值加权聚合的涨跌幅，攒不够 30 个点时依次用腾讯、东财的板块指数（它们自己编的指数，不是成分股加权）。实际用的源和没用上的源为什么没用写在图下。回放时只画到回放的那一分钟。</BoardTip></span>}>
      <div className="wp-col">
        {target && <Head target={target} detail={detail.data} extra={minute && !wrongDay ? `${minute.date}${clock ? ` · 到 ${clock}` : ""}` : null}
          pct={replayDate ? (wrongDay || !minute ? snap?.pct ?? null : [...cutSeries(minute.points, clock)].reverse().find(x => x.pct != null)?.pct ?? null) : undefined} />}
        {snap && reason && <div className="wd-frame">
          <span>{clock} 题材快照</span><strong>{snap.grade_label}</strong>
          <span>涨停 <b className="text-up">{frameStat ? frameStat.limit_up ?? "—" : snap.limit_up}</b></span>
          <span>跌停 <b className="text-down">{frameStat ? frameStat.limit_down ?? "—" : snap.limit_down}</b></span>
        </div>}
        {reason ? <p className="wp-empty" role="status">{reason}。</p>
          : !target || detail.loading || !detail.data ? <p className="wp-empty" role="status">{target ? `在取${target.name}的分时…` : "题材名单还没取到。"}</p>
          : option ? <EChart option={option} height={200} /> : <p className="wp-empty" role="status">{clock ? `${clock} 之前还没有分时点。` : "没有分时点。"}</p>}
        {minute && !reason && <p className="watch-board-foot">来源：{minute.source}{fallbackNote(detail.data?.tried?.minute) ? `；${fallbackNote(detail.data?.tried?.minute)}` : ""}</p>}
      </div>
    </Panel>
  );
}

/** 候补里没用上的源为什么没用（不可用 / 冷却中），一行字；都正常时 null */
export function fallbackNote(tried: readonly TriedSource[] | undefined): string | null {
  const bad = (tried ?? []).filter(t => t.state === "failed" || t.state === "cooling");
  if (!bad.length) return null;
  const used = (tried ?? []).find(t => t.state === "used");
  return `${bad.map(t => `${t.label}${t.state === "cooling" ? "冷却中" : "不可用"}${t.reason ? `：${t.reason}` : ""}`).join("；")}${used ? `；已用${used.label}` : ""}`;
}

// ---------------------------------------------------------------- 日 K

export const KLINE_BARS = 120;

/** 回放那一天的涨跌幅：那天的收盘 ÷ 前一根的收盘 − 1；日线里没有那一天就是 null */
export function barPct(bars: readonly { date: string; close: number }[], day: string): number | null {
  const i = bars.findIndex(b => b.date === day);
  if (i < 1 || !(bars[i - 1]!.close > 0)) return null;
  return Math.round((bars[i]!.close / bars[i - 1]!.close - 1) * 10000) / 100;
}

export function visibleBars<T extends { date: string }>(bars: T[], day: string, clock: string) {
  return bars.filter(b => b.date < day || (clock >= "15:00" && b.date === day));
}

export function KlinePanel({ themes }: { themes: WatchThemes }) {
  const d = useWatchData();
  const { target, problem } = useChartTarget(themes);
  const detail = useDetailFor(target);
  const p = usePalette();
  const replayDate = d.mode === "replay" ? d.replay?.date ?? null : null;
  const raw = detail.data?.kline ?? null;
  // 盘中回放时日线只到前一个交易日，避免提前暴露当日收盘价。
  const clock = d.frame?.t ?? d.replay?.clock ?? "";
  const kline = useMemo(() => raw && replayDate
    ? { ...raw, bars: visibleBars(raw.bars, replayDate, clock) } : raw, [raw, replayDate, clock]);
  const lastDay = kline?.bars.at(-1)?.date;
  const option = useMemo(() => {
    if (!kline) return null;
    const bars = kline.bars.slice(-KLINE_BARS);
    if (!bars.length) return null;
    return {
      animation: false,
      grid: { left: 6, right: 15, top: 12, bottom: 5, containLabel: true },
      tooltip: { confine: true, axisPointer: { type: "cross" }, trigger: "axis" },
      xAxis: { type: "category", data: bars.map(b => b.date.slice(5)), boundaryGap: true, axisLabel: { interval: Math.max(0, Math.floor(bars.length / 4) - 1) } },
      yAxis: { type: "value", scale: true },
      series: [{ name: "日 K", type: "candlestick", data: bars.map(b => [b.open, b.close, b.low, b.high]),
        barMaxWidth: 10, itemStyle: { color: p.rise, color0: p.fall, borderColor: p.rise, borderColor0: p.fall } }],
    };
  }, [kline, p]);
  const reason = problem ?? (detail.error ? `没取到：${detail.error}` : detail.data && !kline ? detail.data.kline_reason ?? "没有日 K" : null);
  return (
    <Panel title="题材日 K" dense actions={<span className="watch-board-actions"><BoardTip label="题材日 K 的口径">{`点题材联动到这里；个股的日 K 点股票名在右侧抽屉里看。题材先用本机按回测面板逐日回算的成分股昨收流通市值加权指数（从 1000 点起连乘，高低点是近似），算不出来时依次用腾讯、东财的板块指数日线。实际用的源写在图下。近 ${KLINE_BARS} 根，涨红跌绿。回放时只画到回放的那一天。`}</BoardTip></span>}>
      <div className="wp-col">
        {target && <Head target={target} detail={detail.data} extra={kline && lastDay ? `近 ${Math.min(KLINE_BARS, kline.bars.length)} 根 · 到 ${lastDay}` : null}
          pct={replayDate ? (lastDay ? barPct(kline?.bars ?? [], lastDay) : null) : undefined} />}
        {reason ? <p className="wp-empty" role="status">{reason}。</p>
          : !target || detail.loading || !detail.data ? <p className="wp-empty" role="status">{target ? `在取${target.name}的日 K…` : "题材名单还没取到。"}</p>
          : option ? <EChart option={option} height={200} /> : <p className="wp-empty" role="status">回放日之前没有日线。</p>}
        {kline && !reason && <p className="watch-board-foot">来源：{kline.source}{fallbackNote(detail.data?.tried?.kline) ? `；${fallbackNote(detail.data?.tried?.kline)}` : ""}</p>}
      </div>
    </Panel>
  );
}
