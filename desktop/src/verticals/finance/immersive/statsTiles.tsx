/**
 * 历史与统计看板格的画法：同一份数据，按「一屏看全」排成不换行的表。信息流和放大后的面板仍用 shortline/statsPanels.tsx 的完整组件，
 * 这里放不下的（逐日明细、打法说明、龙头行业……）都在放大后看得到。
 * 每张表用 FitRows 量高：放得下就把行撑匀，放不下写「还有 N 行，点开看全」。
 * rich = 场景里的大格子（多给一行补充、挂这一章的数据缺口）；总览里的摘要格不带。
 */
import { useContext, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { InPanelHead } from "@/components/ui/headSlot";
import { JourneyLink } from "@/components/JourneyLink";
import { StockLink } from "@/components/StockLink";
import { InfoTip } from "../review/blocks/InfoTip";
import { finite, pctColor, rate, reading, safeArray, signed } from "../shortline/format";
import { deltaText, seriesLines } from "../shortline/HistoryTab";
import { trendSegments } from "../shortline/HistoryTrends";
import { BASELINE } from "../shortline/SamplesTab";
import { GAPS_TILE, statsSlot } from "../shortline/statsPanels";
import type { StatsDesk } from "../shortline/statsDeskData";
import {
  REGIMES, type ContextItem, type DayRow, type DiffChange, type HistoryResult, type LineageItem, type MetricShift, type Reading,
  type SamplesResult, type SealBucket, type Stats, type StrategyResult, type StructureResult, type WeeklyDay, type WeeklyResult,
} from "../shortline/viewTypes";
import { FitRows, MoreButton, TileFitContext } from "./fitRows";
import { sectorName } from "@/shortline/sectorName";

const md = (day: string) => day.slice(5);
const SMALL_SAMPLE = 60;
/** 手机上这张表至少多宽：比格子宽的在格子里横着滑（immersive.css 的 .fit-scroll）；别的屏上跟着格子走 */
const minWidth = (px: number) => ({ "--fit-min": `${px}px` }) as CSSProperties;

/** 标题后的 ⓘ：一两句口径，整段说明在放大后的面板里 */
function Rule({ label, children }: { label: string; children: string }) {
  return <InPanelHead><InfoTip label={`${label}的口径`}>{children}</InfoTip></InPanelHead>;
}
function Reason({ children }: { children: ReactNode }) {
  return <p className="text-body text-3">{children}</p>;
}
function Foot({ children }: { children: ReactNode }) {
  return <p className="fit-foot">{children}</p>;
}
/** 这一章的数据缺口：一条常常很长，格子里只写几条，点开看原文 */
export function TileGaps({ desk, id }: { desk: StatsDesk; id: string }) {
  const { onMore } = useContext(TileFitContext);
  const chapter = GAPS_TILE[id];
  const n = chapter ? safeArray<string>(desk.data[chapter]?.gaps).length : 0;
  return n ? <MoreButton onClick={onMore}>数据缺口 {n} 条，点开看</MoreButton> : null;
}

// ---------------------------------------------------------------- 近 5 天
function leaders(d: WeeklyDay, rich: boolean): string {
  const list = safeArray<WeeklyDay["leaders"][number]>(d.leaders);
  if (!list.length) return "—";
  const total = Math.max(finite(d.leader_total) ?? 0, list.length);
  // 摘要格只写第一只和一共几只，不靠省略号截断
  if (!rich) return `${list[0]!.name}${total > 1 ? ` 等 ${total} 只` : ""}`;
  return list.map(l => `${l.name}${l.sector ? ` · ${sectorName(l.sector)}` : ""}`).join("；") + (total > list.length ? ` 等 ${total} 只` : "");
}

export function HeatTile({ r, rich = false }: { r: WeeklyResult; rich?: boolean }) {
  // 新的在前：放不下时先留最近的
  const days = [...safeArray<WeeklyDay>(r.days)].reverse();
  const top = Math.max(1, ...days.map(d => finite(d.limit_up) ?? 0));
  return <>
    <Rule label="近 5 天情绪热度">最近 5 个交易日，新的在前。最高标是当日涨停池里连板数最高的那只，并列的都算。没取到的留空，不当成 0。</Rule>
    <FitRows total={days.length} row={30} max={rich ? 96 : 44} rest={n => `还有 ${days.length - n} 天`}>{n =>
      <table className="fit-table" style={minWidth(440)}>
        <thead><tr><th>日期</th><th className="w-[28%]">涨停家数</th><th className="r">最高板</th><th className="r">炸板率</th><th>最高标</th></tr></thead>
        <tbody>{days.slice(0, n).map(d => {
          const lu = finite(d.limit_up);
          return <tr key={d.date} title={d.note || undefined}>
            <th scope="row" className="num">{md(d.date)}{d.settled === false && <small className="text-warn">未收盘</small>}</th>
            <td>{lu == null ? <span className="text-3">没取到</span>
              : <span className="fit-bar"><i style={{ width: `${(lu / top) * 100}%` }} /><b className="num">{lu}</b></span>}</td>
            <td className="num r text-up">{d.highest_board != null ? `${d.highest_board}板` : "—"}</td>
            <td className="num r">{rate(d.broken_rate)}</td>
            <td className={rich ? "fit-wrap" : undefined}>{leaders(d, rich)}{rich && d.note && <small className="text-warn">{d.note}</small>}</td>
          </tr>;
        })}</tbody>
      </table>}</FitRows>
  </>;
}

function Spark({ item }: { item: LineageItem }) {
  const v = safeArray<{ cum_ret: number }>(item.series).map(x => finite(x.cum_ret)).filter((x): x is number => x != null);
  if (v.length < 2) return <span className="text-3">—</span>;
  const lo = Math.min(0, ...v), span = Math.max(0, ...v) - lo || 1;
  const y = (n: number) => 22 - ((n - lo) / span) * 20;
  return <svg className={cn("fit-spark", pctColor(v.at(-1)))} viewBox="0 0 64 24" preserveAspectRatio="none" role="img" aria-label={`登顶以来累计 ${signed(v.at(-1))}`}>
    <path d={`M0 ${y(0)}H64`} stroke="hsl(var(--line-strong))" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
    <polyline points={v.map((n, i) => `${(i / (v.length - 1)) * 64},${y(n)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
  </svg>;
}

export function LineageTile({ r, rich = false }: { r: WeeklyResult; rich?: boolean }) {
  const list = safeArray<LineageItem>(r.lineage);
  return <>
    <Rule label="龙头谱系">这几天当过最高标的票，从登顶那天收盘价算起。「距高点」是距这段收盘价最高点的回撤，不是当日跌幅。</Rule>
    {!list.length ? <Reason>这几天没有可跟踪的最高标。</Reason>
      : <FitRows total={list.length} row={rich ? 44 : 30} max={rich ? 84 : 44} rest={n => `还有 ${list.length - n} 只`}>{n =>
        <table className="fit-table" style={minWidth(350)}>
          <thead><tr><th>股票</th><th>登顶</th><th className="r">登顶以来</th><th className="r">距高点</th><th className="fit-extra">走势</th></tr></thead>
          <tbody>{list.slice(0, n).map(l => {
            const dd = finite(l.drawdown_from_peak);
            return <tr key={l.code} title={l.series_warning || undefined}>
              <th scope="row"><StockLink code={l.code} name={l.name} />{rich
                ? <small>{l.is_current_top ? "当前最高标 · " : ""}{sectorName(l.sector) || "行业未知"}</small>
                : l.is_current_top && <span className="fit-tag">最高标</span>}</th>
              <td className="num">{md(l.appear_date)}{l.boards_then != null && (rich ? <small>{l.boards_then}板</small> : ` ${l.boards_then}板`)}</td>
              <td className={cn("num r", pctColor(l.cum_return_since))}>{signed(l.cum_return_since)}{rich && finite(l.peak_cum_ret) != null && <small>最高 {signed(l.peak_cum_ret)}</small>}</td>
              <td className={cn("num r", dd == null ? "text-3" : dd === 0 ? "text-up" : "text-down")}>{dd == null ? "—" : dd === 0 ? "在高点" : signed(dd)}</td>
              <td className="fit-extra w-[74px]"><Spark item={l} /></td>
            </tr>;
          })}</tbody>
        </table>}</FitRows>}
  </>;
}

// ---------------------------------------------------------------- 情绪历史
export function PositionTile({ r }: { r: HistoryResult }) {
  const c = r.context;
  const items = c.available ? safeArray<ContextItem>(c.items).filter(it => finite(it.value) != null) : [];
  return <>
    <Rule label="历史统计位置">分位 77% = 比 77% 的日子高，不是胜率；不低于 85% 或不高于 15% 才标偏热、偏冷。炸板率、跌超5%家数越高越冷，已按这个方向判过。</Rule>
    {!c.available ? <Reason>这一项没算出来：{c.reason || "原因不明"}</Reason> : <>
      <FitRows total={items.length} row={24} rest={n => `还有 ${items.length - n} 项`}>{n =>
        <table className="fit-table">
          <thead><tr><th>读数</th><th className="r">复盘日</th><th className="w-[22%]" aria-label="分位条" /><th>历史分位</th><th className="r">历史中位</th></tr></thead>
          <tbody>{items.slice(0, n).map(it => {
            const hue = it.extreme === "偏热" ? "text-up" : it.extreme === "偏冷" ? "text-down" : "";
            return <tr key={it.key}>
              <th scope="row">{it.label}</th>
              <td className="num r text-1">{reading(it.value, it.kind, it.unit)}</td>
              {it.percentile == null ? <td colSpan={3} className="text-3">样本不足 {c.min_samples} 天</td> : <>
                <td><span className={cn("fit-meter", hue)}><i style={{ width: `${Math.max(2, Math.min(100, it.percentile * 100))}%` }} /></span></td>
                <td className={cn("num", hue)}>{Math.round(it.percentile * 100)}%{it.extreme && ` ${it.extreme}`}</td>
                <td className="num r">{reading(it.hist_median, it.kind, it.unit)}</td>
              </>}
            </tr>;
          })}</tbody>
        </table>}</FitRows>
      <Foot>对比之前 {c.sample_days} 个交易日{c.sample_days < 30 && "，样本还短，只能粗看"}</Foot>
    </>}
  </>;
}

export function DiffTile({ r }: { r: HistoryResult }) {
  const d = r.diff;
  const list = d.available ? safeArray<DiffChange>(d.changes) : [];
  const rest = d.available ? [d.unchanged_count ? `${d.unchanged_count} 项变化在阈值内` : "", d.missing_count ? `${d.missing_count} 项缺少可比较读数` : ""].filter(Boolean).join("，") : "";
  return <>
    <Rule label="复盘日 vs 前一交易日">只列超过噪声阈值的变化。</Rule>
    {!d.available ? <Reason>这一项没算出来：{d.reason || "原因不明"}</Reason> : <>
      {list.length > 0 && <FitRows total={list.length} row={24} rest={n => `还有 ${list.length - n} 项`}>{n =>
        <table className="fit-table">
          <thead><tr><th>读数</th><th className="r">{md(d.prev_date)}</th><th className="r">{md(d.date)}</th><th>变化</th></tr></thead>
          <tbody>{list.slice(0, n).map(c => <tr key={c.key}>
            <th scope="row">{c.label}</th>
            <td className="num r">{reading(c.prev, c.kind, c.unit)}</td>
            <td className="num r text-1">{reading(c.cur, c.kind, c.unit)}</td>
            <td className={cn("num", c.hotter ? "text-up" : "text-down")}>{c.hotter ? "转热" : "转冷"}<span className="fit-delta">{deltaText(c.delta, c.kind, c.unit)}</span></td>
          </tr>)}</tbody>
        </table>}</FitRows>}
      {rest && <Foot>{rest}</Foot>}
    </>}
  </>;
}

/** 六项走势：图跟着格子的高度走，每张标最新值和区间 */
export function TrendsTile({ r }: { r: HistoryResult }) {
  const rows = safeArray<DayRow>(r.series);
  return <>
    <div className="fit-trends">{safeArray<Reading>(r.readings).map(m => {
      const t = trendSegments(rows, m);
      const last = t.points.filter(p => p != null).at(-1);
      return <figure key={m.key}>
        <figcaption><span>{m.label}</span>{last && <b className="num">{reading(last.value, m.kind, m.unit)}</b>}</figcaption>
        {last ? <svg viewBox="10 14 300 88" preserveAspectRatio="none" role="img" aria-label={`${m.label}走势，缺数据处断线`}>
          <path d="M10 98H310" stroke="hsl(var(--line))" vectorEffect="non-scaling-stroke" />
          {t.segments.map((points, i) => <polyline key={i} points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
          <path d={`M${last.x} ${last.y}h.01`} stroke="hsl(var(--accent))" strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg> : <p className="text-3">没有可画的读数</p>}
        {last && <small className="num">{reading(t.min, m.kind, m.unit)} 至 {reading(t.max, m.kind, m.unit)}{t.count < rows.length && ` · 取到 ${t.count}/${rows.length} 天`}</small>}
      </figure>;
    })}</div>
    {rows.length > 0 && <Foot>{md(rows[0]!.date)} 至 {md(rows.at(-1)!.date)}，每张图各用自己的刻度{rows.some(x => x.settled === false) && "，含未收盘"}</Foot>}
  </>;
}

export function SeriesTile({ r }: { r: HistoryResult }) {
  const readings = safeArray<Reading>(r.readings);
  const lines = seriesLines(safeArray<DayRow>(r.series));
  const days = (n: number) => lines.slice(n).reduce((sum, l) => sum + (l.kind === "gap" ? l.count : 1), 0);
  const guessed = lines.some(l => l.kind === "day" && l.row.origin === "tdx");
  return <>
    <Rule label="逐日读数">从新到旧。取不到的日子写原因，不填 0。标「推算」的日子东财已不提供，用通达信盘后包按收盘价推算。</Rule>
    <FitRows total={lines.length} row={24} max={32} head={40} cap={12} rest={n => `还有 ${days(n)} 天`}>{n =>
      <table className="fit-table fit-series">
        <thead><tr><th>日期</th>{readings.map(x => <th key={x.key} className="r">{x.label}</th>)}</tr></thead>
        <tbody>{lines.slice(0, n).map(l => l.kind === "gap"
          ? <tr key={`gap-${l.to}`}><th scope="row" className="num">{md(l.to)}</th>
              <td colSpan={readings.length} className="fit-cut text-3" title={l.note}>{l.count > 1 ? `到 ${md(l.from)} 共 ${l.count} 天` : ""}没取到{l.note ? `：${l.note}` : ""}</td></tr>
          : <tr key={l.row.date} data-on={l.row.date === r.date || undefined}>
              <th scope="row" className="num"><JourneyLink context={{ date: r.date }} to={`/shortline?date=${encodeURIComponent(l.row.date)}`} aria-label={`复盘 ${l.row.date}`}>{md(l.row.date)}</JourneyLink>
                {l.row.settled === false ? <span className="fit-mark text-warn">未收盘</span> : l.row.status === "partial" ? <span className="fit-mark text-warn" title={l.row.note}>部分</span>
                  : l.row.origin === "tdx" && <span className="fit-mark" title={r.estimated_note ?? l.row.note}>推算</span>}</th>
              {readings.map(x => { const v = finite(l.row.values?.[x.key]); return <td key={x.key} className={cn("num r", x.kind === "pct" && pctColor(v))}>{reading(v, x.kind, x.unit)}</td>; })}
            </tr>)}</tbody>
      </table>}</FitRows>
    {guessed && <Foot>标「推算」的日子按收盘价推算，和东财口径略有出入</Foot>}
  </>;
}

// ---------------------------------------------------------------- 涨停样本
function Unavailable({ r }: { r: SamplesResult }) { return <Reason>这个窗口统计不了：{r.reason || "原因不明"}</Reason>; }

export function SealTile({ r }: { r: SamplesResult }) {
  if (!r.available) return <Unavailable r={r} />;
  const rows = safeArray<SealBucket>(r.seal_curve).filter(b => b.sample > 0);
  const top = Math.max(0.01, ...rows.map(b => Math.abs(finite(b.avg) ?? 0)));
  return <>
    <Rule label="首板封板时间曲线">只统计首板，按最后封板时间分段。晚可能是封得晚，也可能是中途炸开又回封。柱长是次日均收益，以 0 为中轴，右红左绿。</Rule>
    {!rows.length ? <Reason>这个窗口里没有首板样本。</Reason>
      : <FitRows total={rows.length} row={24} rest={n => `还有 ${rows.length - n} 段`}>{n =>
        <table className="fit-table">
          <thead><tr><th>封板时间</th><th className="w-[26%]" aria-label="次日均收益的柱" /><th className="r">次日均</th><th className="r">收红</th><th className="r">再涨停</th><th className="r">只次</th></tr></thead>
          <tbody>{rows.slice(0, n).map(b => { const v = finite(b.avg) ?? 0; return <tr key={b.bucket}>
            <th scope="row" className="num">{b.bucket}</th>
            <td><span className="fit-axis"><i className={v < 0 ? "bg-down/60" : "bg-up/60"} style={{ width: `${(Math.abs(v) / top) * 50}%`, [v < 0 ? "right" : "left"]: "50%" }} /></span></td>
            <td className={cn("num r", pctColor(b.avg))}>{signed(b.avg)}</td>
            <td className="num r">{rate(b.win_rate)}</td><td className="num r">{rate(b.limit_up_rate)}</td><td className="num r">{b.sample}</td>
          </tr>; })}</tbody>
        </table>}</FitRows>}
    <Foot><span className="num">{r.date_from && md(r.date_from)} 至 {r.date_to && md(r.date_to)}</span>，请求 {r.days} 个交易日，可用 {r.days_used} 天</Foot>
  </>;
}

const pair = (a: ReactNode, b: ReactNode) => <>{a}<small>{b}</small></>;

/** 七种打法排成一张对照表：一眼看出谁比基准多赚、在哪种情绪环境里多赚 */
export function StrategiesTile({ r }: { r: SamplesResult }) {
  if (!r.available) return <Unavailable r={r} />;
  const list = safeArray<StrategyResult>(r.strategies);
  const base = finite(list.find(s => s.name === BASELINE)?.overall?.avg);
  // 「环境未覆盖」不单列，有样本时在表下说一句
  const regimes = REGIMES.filter(k => k !== "环境未覆盖");
  const uncovered = list.some(s => s.by_regime?.["环境未覆盖"]?.sample);
  const cuts = r.regime_cuts;
  const missing = safeArray<string>(r.missing_days).length, open = safeArray<string>(r.unsettled_days).length;
  const cell = (s?: Stats) => s?.sample ? pair(<span className={pctColor(s.avg)}>{signed(s.avg)}</span>, `${rate(s.win_rate)} · ${s.sample}`) : <span className="text-3">—</span>;
  return <>
    <Rule label="按打法分开看">{`「全体涨停」是基准。样本少于 ${SMALL_SAMPLE} 只次的标「样本偏小」。情绪环境按入场那天的情绪分三等分${cuts.low != null && cuts.high != null ? `：≤${cuts.low} 算弱，≥${cuts.high} 算强` : ""}；情绪分 = 涨停家数 ×(1 + 最高连板)×(1 − 炸板率)。`}</Rule>
    <FitRows total={list.length} row={42} max={84} head={32} rest={n => `还有 ${list.length - n} 种打法`}>{n =>
      <table className="fit-table fit-pairs" style={minWidth(640)}>
        <thead><tr><th>打法</th><th className="r">次日均 / 比基准</th><th className="r">中位</th><th className="r">收红 / 再涨停</th><th className="r">最好 / 最差</th>
          {regimes.map(k => <th key={k} className="r">{k}</th>)}</tr></thead>
        <tbody>{list.slice(0, n).map(s => {
          const o = s.overall, avg = finite(o?.avg), isBase = s.name === BASELINE;
          return <tr key={s.name} data-on={isBase || undefined} title={s.desc}>
            <th scope="row">{pair(s.name, o?.sample ? <>{isBase ? "基准 · " : ""}{o.sample} 只次{o.sample < SMALL_SAMPLE && <span className="text-warn"> · 样本偏小</span>}</> : "没有样本")}</th>
            {!o?.sample ? <td colSpan={4 + regimes.length} className="r text-3">这个窗口里没有样本</td> : <>
              <td className="num r">{pair(<b className={pctColor(avg)}>{signed(avg)}</b>, isBase || base == null || avg == null ? "—" : signed(avg - base))}</td>
              <td className={cn("num r", pctColor(o.median))}>{signed(o.median)}</td>
              <td className="num r">{pair(rate(o.win_rate), rate(o.limit_up_rate))}</td>
              <td className="num r">{pair(<span className={pctColor(o.best)}>{signed(o.best)}</span>, <span className={pctColor(o.worst)}>{signed(o.worst)}</span>)}</td>
              {regimes.map(k => <td key={k} className="num r">{cell(s.by_regime?.[k])}</td>)}
            </>}
          </tr>;
        })}</tbody>
      </table>}</FitRows>
    <Foot>情绪三列第二行是收红比例和只次；打法说明、逐日均收益点开看{uncovered && "；另有环境未覆盖的样本"}{missing > 0 && `；${missing} 天没取到，已剔除`}{open > 0 && `；${open} 天还没收盘，没算进去`}</Foot>
  </>;
}

// ---------------------------------------------------------------- 结构变化
export function ShiftTile({ r }: { r: StructureResult }) {
  const st = r.structure, th = r.thresholds;
  const list = safeArray<MetricShift>(st.metrics), skipped = safeArray<string>(st.skipped);
  const value = (m: MetricShift, v: number) => m.kind === "share" ? rate(v) : `${Number.isInteger(v) ? v : v.toFixed(1)} 家`;
  const change = (m: MetricShift) => m.kind === "share" ? deltaText(m.delta, "rate", "") : m.rel_change != null ? `${m.rel_change > 0 ? "+" : ""}${Math.round(m.rel_change * 100)}%` : "";
  return <>
    <Rule label="市场结构有没有移位">{`两个窗口各取逐日读数的中位数来比。占比变动超过 ${Math.round(th.share_abs * 100)} 个百分点、家数变动超过 ${Math.round(th.count_rel * 100)}% 才算明显移位。移位只说明结构变了，不说明为什么。`}</Rule>
    {!st.available ? <Reason>这一项没算出来：{st.reason || "原因不明"}</Reason> : <>
      <FitRows total={list.length} row={28} rest={n => `还有 ${list.length - n} 项`}>{n =>
        <table className="fit-table">
          <thead><tr><th>读数（日中位）</th><th className="r">最近</th><th className="r">之前</th><th>判断</th></tr></thead>
          <tbody>{list.slice(0, n).map(m => <tr key={m.metric}>
            <th scope="row">{m.label}</th>
            <td className="num r text-1">{value(m, m.recent)}</td><td className="num r">{value(m, m.prior)}</td>
            <td className={cn("num", m.shifted ? "text-warn" : "text-3")}>{m.shifted ? "明显移位" : "稳定"} {change(m)}</td>
          </tr>)}</tbody>
        </table>}</FitRows>
      <Foot>最近 {r.recent_window.used} 天对比之前 {r.prior_window.used} 天{skipped.length > 0 && `；没比的：${skipped.join("、")}`}</Foot>
    </>}
  </>;
}

/** 面板 id → 看板格里的画法；没列的（说明条、字段、制度事件）用完整组件，比格子高时由格子底部写明 */
export const STATS_TILES: Record<string, (desk: StatsDesk, rich: boolean) => ReactNode> = {
  heat: (desk, rich) => statsSlot<WeeklyResult>(desk, "weekly", r => <HeatTile r={r} rich={rich} />),
  lineage: (desk, rich) => statsSlot<WeeklyResult>(desk, "weekly", r => <LineageTile r={r} rich={rich} />),
  position: desk => statsSlot<HistoryResult>(desk, "history", r => <PositionTile r={r} />),
  diff: desk => statsSlot<HistoryResult>(desk, "history", r => <DiffTile r={r} />),
  trends: desk => statsSlot<HistoryResult>(desk, "history", r => <TrendsTile r={r} />),
  series: desk => statsSlot<HistoryResult>(desk, "history", r => <SeriesTile r={r} />),
  seal: desk => statsSlot<SamplesResult>(desk, "samples", r => <SealTile r={r} />),
  strategies: desk => statsSlot<SamplesResult>(desk, "samples", r => <StrategiesTile r={r} />),
  shift: desk => statsSlot<StructureResult>(desk, "structure", r => <ShiftTile r={r} />),
};
