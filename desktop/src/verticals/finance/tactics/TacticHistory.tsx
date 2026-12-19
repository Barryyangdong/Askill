/** 系统固定区间的单战法回测。和个人最近一次回测分开，不替换或补齐用户报告。 */
import { useId, useMemo, useState } from "react";
import { fmtPct, LOW_SAMPLE_N, toneOf, type PresetTactic, type RunSettings } from "@/lib/tactics";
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

/** 正收益优先展示，同组沿用模板顺序。数据不足或有缺口的放在各组末尾。 */
export function comparisonRows(presets: readonly PresetTactic[]) {
  return presets.map(preset => {
    const result = presetResult(preset);
    const positive = !!result && result.return_pct > 0;
    const order = !result ? 4 : (positive ? 0 : 2) + Number(result.partial || result.closed < LOW_SAMPLE_N);
    return { preset, result, positive, order };
  }).sort((a, b) => a.order - b.order);
}

// 按交易日等距，零收益始终在图内。迷你图和详情直接使用同一条真实净值路径。
function geometry(curve: number[]) {
  const lo = Math.min(0, ...curve), hi = Math.max(0, ...curve);
  const x = (i: number) => 1000 * i / Math.max(1, curve.length - 1);
  const y = (v: number) => hi === lo ? 50 : 4 + 92 * (hi - v) / (hi - lo);
  const line = curve.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(2)}`).join("");
  return { x, y, line, lo, hi, zero: y(0) };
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
  const g = useMemo(() => geometry(result.curve), [result]);
  const i = index ?? result.curve.length - 1;
  const value = result.curve[i]!;
  const date = archive.dates[i];
  const split = archive.dates.indexOf(archive.split_date);
  return <div className="tch-curve num">
    <div className="tch-range">
      <span>累计收益曲线</span>
      <span>{date} <b className={toneOf(value)}>{fmtPct(value, 2, true)}</b></span>
    </div>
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
          <path d={g.line} className="tch-line"/>
          {index !== null && <path d={`M${g.x(i)},0V100`} className="tch-guide"/>}
        </svg>
        <span className="tch-point" style={{left: g.x(i) / 10 + "%", top: g.y(value) + "%"}}/>
        <input type="range" min={0} max={result.curve.length - 1} value={i}
          aria-label="查看预设战法每日累计收益" aria-valuetext={`${date} 累计收益 ${fmtPct(value, 2, true)}`}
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
    <HistoryCurve result={r}/>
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
        <p>后段从 {archive.split_date} 开始，持仓延续。{note}</p>
      </details>
      {canCompare(first, end) && onSettings && <button type="button" disabled={aligned} onClick={() => onSettings(comparisonSettings)}>{aligned ? "已沿用系统设置" : "沿用系统回测设置"}</button>}
    </div>
    {experimental && <p className="text-3">规则经过历史筛选，分段收益也可能受筛选影响。</p>}
  </section>;
}
