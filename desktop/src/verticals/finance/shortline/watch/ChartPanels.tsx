/**
 * 分时图、日 K 图：跟着同编号联动选中的个股或题材画（两样都选过时按最近选的那一样）；没选时画涨停家数最多的二级题材，也可以输入代码。
 * 数据来自视图 shortline_watch_themes 的 detail 动作（个股：腾讯分时与前复权日 K；题材：本机按成分股流通市值加权聚合的分时，攒不够时用腾讯板块指数，日 K 是腾讯板块指数）。
 * 回放时分时只画到回放的那一分钟、日 K 只画到回放的那一天；源站只给最近一个交易日的分时，回放更早的日子时写明。
 */
import { useMemo, useState } from "react";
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

/** 画谁：联动选中的（按最近选的那一样）→ 自己输入的代码 → 涨停家数最多的二级题材 */
export function useChartTarget(themes: WatchThemes, own: string | null): { target: ChartTarget | null; problem: string | null } {
  const link = useWatchLink();
  const sel = link.group ? link.selection : null;
  const kind = sel?.last ?? (sel?.stock ? "stock" : sel?.theme ? "theme" : null);
  if (sel && kind === "stock" && sel.stock) return { target: { kind: "stock", code: sel.stock.code, name: sel.stock.name, why: `联动 ${link.group}` }, problem: null };
  if (sel && kind === "theme" && sel.theme) {
    const stat = findTheme(themes.view, sel.theme);
    return stat ? { target: { kind: "theme", code: stat.code, name: stat.name, why: `联动 ${link.group}` }, problem: null }
      : { target: null, problem: themes.view ? NOT_IN_UNIVERSE(sel.theme) : "题材名单还没取到" };
  }
  if (own) return { target: { kind: "stock", code: own, name: own, why: "手动输入" }, problem: null };
  const top: ThemeStat | undefined = [...(themes.view?.themes?.data?.level2 ?? [])].sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99))[0];
  return top ? { target: { kind: "theme", code: top.code, name: top.name, why: "没选中，默认涨停最多的题材" }, problem: null } : { target: null, problem: themes.view ? "题材名单里没有二级题材" : null };
}

function CodeInput({ onCode }: { onCode: (code: string | null) => void }) {
  const [v, setV] = useState("");
  return (
    <form className="inline-flex" onSubmit={e => { e.preventDefault(); onCode(/^\d{6}$/.test(v.trim()) ? v.trim() : null); }}>
      <input className="wp-select num" style={{ width: 84 }} aria-label="输入六位股票代码" placeholder="六位代码" value={v} maxLength={6} onChange={e => setV(e.target.value.replace(/\D/g, ""))} />
    </form>
  );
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
  return useWatchDetail(target?.kind ?? "stock", target?.code ?? null, Boolean(target), d.mode === "live");
}

// ---------------------------------------------------------------- 分时

export function MinutePanel({ themes }: { themes: WatchThemes }) {
  const d = useWatchData();
  const [own, setOwn] = useState<string | null>(null);
  const { target, problem } = useChartTarget(themes, own);
  const detail = useDetailFor(target);
  const p = usePalette();
  const replayDate = d.mode === "replay" ? d.replay?.date ?? null : null;
  const clock = d.mode === "replay" ? d.replay?.clock ?? null : null;
  const minute = detail.data?.minute ?? null;
  const wrongDay = Boolean(replayDate && minute && minute.date !== replayDate);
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
      grid: { left: 4, right: 8, top: 10, bottom: 4, containLabel: true },
      tooltip: { trigger: "axis", valueFormatter: (v: unknown) => (typeof v === "number" ? (usePrice ? v.toFixed(2) : `${v.toFixed(2)}%`) : "—") },
      xAxis: { type: "category", data: times, boundaryGap: false, axisLabel: { interval: (i: number) => ["09:30", "10:30", "11:30", "14:00", "15:00"].includes(times[i]!) }, axisTick: { show: false } },
      yAxis: { type: "value", scale: true, axisLabel: { formatter: (v: number) => (usePrice ? v.toFixed(2) : `${v.toFixed(1)}%`) } },
      series: [
        { name: usePrice ? "价格" : "涨跌幅", type: "line", showSymbol: false, data: times.map(t => y(at(t))), connectNulls: true, lineStyle: { color: p.strong, width: 1.4 }, itemStyle: { color: p.strong },
          markLine: { silent: true, symbol: "none", lineStyle: { color: p.axis, type: "dashed" }, label: { show: true, position: "insideStartTop", formatter: usePrice ? "昨收" : "0%", color: p.text, fontSize: 11 }, data: [{ yAxis: base }] } },
        ...(usePrice && pts.some(x => x.avg != null) ? [{ name: "均价", type: "line", showSymbol: false, data: times.map(t => at(t)?.avg ?? null), connectNulls: true, lineStyle: { color: p.benchmark, width: 1 }, itemStyle: { color: p.benchmark } }] : []),
      ],
    };
  }, [minute, wrongDay, clock, lastClose, p]);
  const reason = problem ?? (detail.error ? `没取到：${detail.error}` : detail.data && !minute ? detail.data.minute_reason ?? "没有分时" : wrongDay ? `源站只给最近一个交易日（${minute!.date}）的分时，回放的 ${replayDate} 没有逐分钟线` : null);
  return (
    <Panel title="分时图" dense actions={<span className="watch-board-actions"><CodeInput onCode={setOwn} /><BoardTip label="分时图的口径">个股取腾讯分钟行情（价格、均价线，虚线是昨收），腾讯取不到换东财；题材取本机每分钟按成分股流通市值加权聚合的涨跌幅，攒不够 30 个点时依次用腾讯、东财的板块指数（它们自己编的指数，不是成分股加权）。实际用的源和没用上的源为什么没用写在图下。回放时只画到回放的那一分钟。</BoardTip></span>}>
      <div className="wp-col">
        {target && <Head target={target} detail={detail.data} extra={minute && !wrongDay ? `${minute.date}${clock ? ` · 到 ${clock}` : ""}` : null}
          pct={replayDate ? (wrongDay || !minute ? null : [...cutSeries(minute.points, clock)].reverse().find(x => x.pct != null)?.pct ?? null) : undefined} />}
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
  return `${bad.map(t => `${t.label}${t.state === "cooling" ? "冷却中" : "不可用"}${t.reason ? `（${t.reason}）` : ""}`).join("，")}${used ? `，已用${used.label}` : ""}`;
}

// ---------------------------------------------------------------- 日 K

export const KLINE_BARS = 120;

/** 回放那一天的涨跌幅：那天的收盘 ÷ 前一根的收盘 − 1；日线里没有那一天就是 null */
export function barPct(bars: readonly { date: string; close: number }[], day: string): number | null {
  const i = bars.findIndex(b => b.date === day);
  if (i < 1 || !(bars[i - 1]!.close > 0)) return null;
  return Math.round((bars[i]!.close / bars[i - 1]!.close - 1) * 10000) / 100;
}

export function KlinePanel({ themes }: { themes: WatchThemes }) {
  const d = useWatchData();
  const [own, setOwn] = useState<string | null>(null);
  const { target, problem } = useChartTarget(themes, own);
  const detail = useDetailFor(target);
  const p = usePalette();
  const replayDate = d.mode === "replay" ? d.replay?.date ?? null : null;
  const kline = detail.data?.kline ?? null;
  const option = useMemo(() => {
    if (!kline) return null;
    const bars = kline.bars.filter(b => !replayDate || b.date <= replayDate).slice(-KLINE_BARS);
    if (!bars.length) return null;
    return {
      animation: false,
      grid: { left: 4, right: 8, top: 10, bottom: 4, containLabel: true },
      tooltip: { trigger: "axis" },
      xAxis: { type: "category", data: bars.map(b => b.date.slice(5)), boundaryGap: true, axisLabel: { interval: Math.max(0, Math.floor(bars.length / 4) - 1) } },
      yAxis: { type: "value", scale: true },
      series: [{ name: "日 K", type: "candlestick", data: bars.map(b => [b.open, b.close, b.low, b.high]),
        itemStyle: { color: p.rise, color0: p.fall, borderColor: p.rise, borderColor0: p.fall } }],
    };
  }, [kline, replayDate, p]);
  const reason = problem ?? (detail.error ? `没取到：${detail.error}` : detail.data && !kline ? detail.data.kline_reason ?? "没有日 K" : null);
  return (
    <Panel title="日 K 图" dense actions={<span className="watch-board-actions"><CodeInput onCode={setOwn} /><BoardTip label="日 K 图的口径">个股取腾讯前复权日线，腾讯取不到换东财；题材先用本机按回测面板逐日回算的成分股昨收流通市值加权指数（从 1000 点起连乘，高低点是近似），算不出来时依次用腾讯、东财的板块指数日线。实际用的源写在图下。近 {KLINE_BARS} 根，涨红跌绿。回放时只画到回放的那一天。</BoardTip></span>}>
      <div className="wp-col">
        {target && <Head target={target} detail={detail.data} extra={kline ? `近 ${Math.min(KLINE_BARS, kline.bars.length)} 根${replayDate ? ` · 到 ${replayDate}` : ""}` : null}
          pct={replayDate ? barPct(kline?.bars ?? [], replayDate) : undefined} />}
        {reason ? <p className="wp-empty" role="status">{reason}。</p>
          : !target || detail.loading || !detail.data ? <p className="wp-empty" role="status">{target ? `在取${target.name}的日 K…` : "题材名单还没取到。"}</p>
          : option ? <EChart option={option} height={200} /> : <p className="wp-empty" role="status">回放日之前没有日线。</p>}
        {kline && !reason && <p className="watch-board-foot">来源：{kline.source}{fallbackNote(detail.data?.tried?.kline) ? `；${fallbackNote(detail.data?.tried?.kline)}` : ""}</p>}
      </div>
    </Panel>
  );
}
