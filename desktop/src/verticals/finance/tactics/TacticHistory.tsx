/** 系统固定区间的单战法回测。和个人最近一次回测分开，不替换或补齐用户报告。 */
import { useId, useMemo, useState } from "react";
import { fmtPct, listedPresets, LOW_SAMPLE_N, toneOf, type PresetTactic, type RunSettings, type StrategyRef } from "@/lib/tactics";
import { dailyAllowance } from "./allocation";
import archive from "./tacticHistory.json";
import "./tacticHistory.css";

type Result = (typeof archive.presets)[keyof typeof archive.presets];
const fixed = new Map(Object.entries(archive.presets));
export const comparisonPeriod = `${archive.start} 至 ${archive.end}`;
export const comparisonSettings: RunSettings = {
  range: { start: archive.start, end: archive.end },
  execution: "strict", ex_right: "adjust",
  commission_bps: archive.commission_bps, slippage_pct: archive.slippage_pct, oos_ratio: archive.oos_ratio,
};

export function canCompare(first?: string | null, end?: string | null) {
  return !!first && !!end && first <= archive.start && end >= archive.end;
}

export function alignedSettings(settings?: RunSettings) {
  return !!settings && "start" in settings.range && settings.range.start === archive.start && settings.range.end === archive.end
    && settings.commission_bps === archive.commission_bps && settings.slippage_pct === archive.slippage_pct
    && settings.oos_ratio === archive.oos_ratio && settings.execution !== "explore" && settings.ex_right !== "drop";
}

// 预设没有版本号。即使名称和 ID 未变，也要和回测时的完整参数一致。
function signature(ast: unknown) {
  return JSON.stringify(ast, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))
    : value);
}
const signatures = new Map([...fixed].map(([id, result]) => [id, signature(result.tactic)]));

export function presetResult(p: PresetTactic): Result | undefined {
  const r = fixed.get(p.id);
  if (!p.valid || !r || signatures.get(p.id) !== signature(p.tactic)) return;
  if (r.curve.length !== archive.dates.length || !r.curve.length || !r.curve.every(Number.isFinite)) return;
  return r;
}

/** 同一条规则的独立年度、固定区间及滑点复测。近期表现单列，不参与排序复核。 */
export function comparisonRows(presets: readonly PresetTactic[], refs?: readonly StrategyRef[]) {
  return listedPresets(presets, refs).map(preset => {
    const result = presetResult(preset);
    const positive = !!result && result.return_pct > 0;
    const checks = result?.checks;
    const reviewed = !!(preset.experimental && positive && checks &&
      [checks.previous, checks.current, checks.stress].every(c => c.return_pct > 0 && c.closed > 0));
    // 优先展示不依赖个别成交、有完整数据的跨期实验，不按单年最高收益推荐。
    const order = !result ? 6 : reviewed ? Number(!!historyCaution(result) || result.checks.previous.partial)
      : (positive ? 2 : 4) + Number(result.partial || result.closed < LOW_SAMPLE_N);
    return { preset, result, positive, reviewed, order };
  }).sort((a, b) => a.order - b.order || Number(!!b.result?.baseline_id) - Number(!!a.result?.baseline_id));
}

export function historyCaution(r: Result) {
  if (r.partial) return r.checks.recent.return_pct < 0 ? "部分缺数 · 近 3 月亏损" : "部分缺数";
  if (r.closed < LOW_SAMPLE_N) return "样本少";
  if (r.return_pct > 0 && r.top_trade_pp >= r.return_pct / 2) return "盈利集中";
  if (Math.min(r.checks.previous.signal_days, r.checks.current.signal_days) < 10) return "信号日少";
  if (r.checks.recent.return_pct < 0) return "近 3 月亏损";
  return "";
}

// 开启原版对照后，两条净值路径共用纵轴和同一个交易日游标。
function geometry(curve: number[], reference: number[] = []) {
  const lo = Math.min(0, ...curve, ...reference), hi = Math.max(0, ...curve, ...reference);
  const x = (i: number) => 1000 * i / Math.max(1, curve.length - 1);
  const y = (v: number) => hi === lo ? 50 : 4 + 92 * (hi - v) / (hi - lo);
  const path = (values: number[]) => values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(2)}`).join("");
  return { x, y, line: path(curve), reference: path(reference), lo, hi, zero: y(0) };
}

export function HistorySpark({ result }: { result: Result }) {
  const g = useMemo(() => geometry(result.curve), [result]);
  return <span className={`tch-spark num ${toneOf(result.return_pct)}`}>
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M0,${g.zero}H1000`} className="tch-base"/>
      <path d={g.line} className="tch-line"/>
    </svg>
    <b>{fmtPct(result.return_pct, 2, true)}</b>
  </span>;
}

function HistoryCurve({ result }: { result: Result }) {
  const uid = useId().replace(/:/g, "");
  const [index, setIndex] = useState<number | null>(null);
  const [compare, setCompare] = useState(true);
  const original = result.baseline_id ? fixed.get(result.baseline_id) : undefined;
  const g = useMemo(() => geometry(result.curve, compare ? original?.curve : undefined), [result, original, compare]);
  const i = index ?? result.curve.length - 1;
  const value = result.curve[i]!;
  const date = archive.dates[i];
  const split = archive.dates.indexOf(archive.split_date);
  return <div className="tch-curve num">
    <div className="tch-range">
      <span>累计收益曲线</span>
      <span>{date} {!original && <b className={toneOf(value)}>{fmtPct(value, 2, true)}</b>}</span>
    </div>
    {original && <div className="tch-pair">
      <span>{result.name} <b className={toneOf(value)}>{fmtPct(value, 2, true)}</b></span>
      <button type="button" aria-pressed={compare} onClick={() => setCompare(c => !c)}>
        {compare ? <>原版 · {original.name} <b className={toneOf(original.curve[i])}>{fmtPct(original.curve[i], 2, true)}</b></>
          : "对照原版 · " + original.name}
      </button>
    </div>}
    <div className="tch-frame">
      <div className="tch-scale" aria-hidden="true">
        <span>{fmtPct(g.hi, 1)}</span>
        {g.zero > 22 && g.zero < 78 && <span style={{top: g.zero + "%"}}>0%</span>}
        <span>{fmtPct(g.lo, 1)}</span>
      </div>
      <div className="tch-plot">
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={uid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity=".16"/>
              <stop offset="1" stopColor="currentColor" stopOpacity=".01"/>
            </linearGradient>
          </defs>
          <path d="M0,4H1000M0,50H1000M0,96H1000" className="tch-grid"/>
          <path d={`${g.line}V100H0Z`} fill={`url(#${uid})`}/>
          <path d={`M0,${g.zero}H1000`} className="tch-base"/>
          {split > 0 && <path d={`M${g.x(split)},0V100`} className="tch-base"/>}
          {g.reference && <path d={g.reference} className="tch-line tch-reference"/>}
          <path d={g.line} className="tch-line"/>
          {index !== null && <path d={`M${g.x(i)},0V100`} className="tch-guide"/>}
        </svg>
        <span className="tch-point" style={{left: g.x(i) / 10 + "%", top: g.y(value) + "%"}}/>
        <input type="range" min={0} max={result.curve.length - 1} value={i}
          aria-label="查看预设战法每日累计收益" aria-valuetext={`${date} 累计收益 ${fmtPct(value, 2, true)}` +
            (compare && original ? `，原版 ${fmtPct(original.curve[i], 2, true)}` : "")}
          onChange={e => setIndex(e.currentTarget.valueAsNumber)}
          onPointerMove={e => {
            if (e.pointerType !== "mouse" || e.buttons) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            setIndex(Math.round(ratio * (result.curve.length - 1)));
          }}
          onPointerLeave={e => { if (e.pointerType === "mouse") setIndex(null); }}
          onBlur={() => setIndex(null)}/>
      </div>
    </div>
    <div className="tch-dates">
      <span>{archive.start}</span>
      <span>{archive.end}</span>
    </div>
  </div>;
}

export function TacticHistory({ result: r, experimental, note, settings, onSettings, first, end }: {
  result: Result; experimental?: boolean; note?: string; settings?: RunSettings; onSettings?: (s: RunSettings) => void;
  first?: string | null; end?: string | null;
}) {
  const last = Math.round(archive.oos_ratio * 100);
  const aligned = alignedSettings(settings);
  return <section className="tch-history" aria-label="预设战法历史回测">
    <div className="tch-heading"><strong>系统回测</strong><span>固定区间 · {archive.dates.length} 个交易日</span></div>
    <dl className="tch-stats">
      <div><dt>累计收益</dt><dd className={toneOf(r.return_pct)}>{fmtPct(r.return_pct, 2, true)}</dd></div>
      <div><dt>最大回撤</dt><dd>{fmtPct(r.max_drawdown_pct)}</dd></div>
      <div><dt>已平仓</dt><dd>{r.closed} 笔</dd></div>
      <div><dt>平均仓位</dt><dd>{fmtPct(r.avg_position_pct, 1)}</dd></div>
    </dl>
    <HistoryCurve result={r} key={r.rules_hash}/>
    <dl className="tch-checks num" aria-label="分区间独立回测">
      {(["previous","current","recent","stress"] as const).map(key => {
        const c = r.checks[key], p = archive.periods[key];
        const label = { previous: p.start.slice(0,4) + " 年", current: p.start.slice(0,4) + " 至 " + p.end.slice(5).replace("-", "/"),
          recent: "近 3 个月", stress: "滑点 " + p.slippage_pct + "%" }[key];
        return <div key={key} title={p.start + " 至 " + p.end + " · 平仓 " + c.closed + " 笔"}>
          <dt>{label}</dt>
          <dd className={toneOf(c.return_pct)}>{fmtPct(c.return_pct, 2, true)}</dd>
          <small>{c.signal_days} 个信号日{c.partial && " · 缺数"}</small>
        </div>;
      })}
    </dl>
    {r.return_pct > 0 && r.top_trade_pp >= r.return_pct / 2 &&
      <p className="text-warn">盈利集中，最大一笔贡献 {r.top_trade_pp.toFixed(2)} 个百分点。</p>}
    <div className="tch-split num">
      <span>前 {100 - last}% 交易日 <b className={toneOf(r.first_pct)}>{fmtPct(r.first_pct, 2, true)}</b></span>
      <span>后 {last}% 交易日 <b className={toneOf(r.last_pct)}>{fmtPct(r.last_pct, 2, true)}</b></span>
    </div>
    {r.closed < LOW_SAMPLE_N && <p className="text-warn">平仓不足 {LOW_SAMPLE_N} 笔，样本少。</p>}
    {r.partial && <p className="text-warn">{r.missing ? `${r.missing} 条个股日数据不完整` : "部分条件或行情缺失"}，按可用数据模拟。</p>}
    <div className="tch-method">
      <details>
        <summary>严格执行 · 佣金万 {archive.commission_bps} · 滑点 {archive.slippage_pct}%</summary>
        <p>每天最多用前一日总资产的 {dailyAllowance(r.default_hold)} 新开仓，按委托数均分。模式会按你设置的仓位重新计算。</p>
        <p>年度和近 3 个月各自从空仓起算。双倍滑点沿用上方 12 个月。信号日只计实际买入对应的选股日。</p>
        <p>年度与近 12 个月区间有重叠，不能当作独立验证。</p>
        <p>后段从 {archive.split_date} 开始，持仓延续。{note}</p>
      </details>
      {canCompare(first, end) && onSettings && <button type="button" disabled={aligned} onClick={() => onSettings(comparisonSettings)}>{aligned ? "已沿用系统设置" : "沿用系统回测设置"}</button>}
    </div>
    {experimental && <p className="text-3">规则经过历史筛选，分段收益也可能受筛选影响。</p>}
  </section>;
}
