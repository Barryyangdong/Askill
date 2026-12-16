import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, ArrowRight, X } from "lucide-react";
import { CHANGE_DEFS, EMPTY_READINGS, readingChange, type ChangeKey, type FeedReadings, type ReadingChange } from "./readingRules";
import "./dayComparison.css";

interface ComparisonProps { readings: FeedReadings; day: string | null; live: boolean; loading: boolean }
const keys = Object.keys(CHANGE_DEFS) as ChangeKey[];
const labels: Partial<Record<ChangeKey, string>> = {
  highest: "最高连板", promotion12: "1进2 晋级率", amount: "沪深成交额",
  moneyMedian: "昨涨停涨幅中位数", deepLoss: "昨涨停跌幅 ≥ 5%",
};

function comparison({ readings, day, live, loading }: ComparisonProps) {
  // 换日过程中不把上次渲染的读数挂在新日期下面。盘中累计额不和全天量比较。
  const ready = day && (!readings.day || readings.day === day);
  const source = !ready ? EMPTY_READINGS : live ? { ...readings, amountCmp: null } : readings;
  const rows = keys.map(key => readingChange(key, source))
    .sort((a, b) => Number(b.significant) - Number(a.significant) || Number(a.delta == null) - Number(b.delta == null));
  const comparable = rows.filter(row => row.delta != null).length;
  const hits = rows.filter(row => row.significant);
  const status = !ready && !loading ? "暂无所选交易日的读数"
    : !comparable ? loading ? "正在读取两个交易日的数据" : "数据不足，暂无可比指标"
    : hits.length ? `${comparable} 项可比，${hits.length} 项显著变化`
    : loading ? `已有 ${comparable} 项可比，其他数据读取中` : `${comparable} 项可比，暂无显著变化`;
  return { rows, hits, source, comparable, status };
}

function unit(key: ChangeKey) {
  return key === "highest" ? "板" : "家";
}

function value(key: ChangeKey, n: number | null) {
  if (n == null || !Number.isFinite(n)) return "—";
  switch (CHANGE_DEFS[key].kind) {
    case "count": return n + unit(key);
    case "rate": return (n * 100).toFixed(2) + "%";
    case "pct": return n.toFixed(2) + "%";
    case "relative": return n === 0 || Math.abs(n) >= 1e8
      ? (n / 1e8).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + "亿" : n.toLocaleString("zh-CN") + "元";
  }
}

function threshold(key: ChangeKey) {
  const { kind, eps } = CHANGE_DEFS[key];
  if (kind === "count") return eps + unit(key);
  if (kind === "relative") return eps * 100 + "%";
  return (kind === "rate" ? eps * 100 : eps) + "个百分点";
}

function difference(row: ReadingChange) {
  const { key, delta, text } = row;
  if (delta == null) return "—";
  const { kind, eps } = CHANGE_DEFS[key];
  if (kind === "count") return text + unit(key);
  // 接近阈值时，避免把低于阈值的实际差异舍入成达标值。
  const scale = kind === "pct" ? 1 : 100;
  const digits = kind === "pct" ? 2 : 1;
  const rounded = Number((Math.abs(delta) * scale).toFixed(digits));
  const direction = delta > 0 ? "↑" : "↓";
  if (!row.significant && rounded >= eps * scale) return direction + " <" + threshold(key);
  if (rounded === 0 && row.hotter != null) return direction + " <" + 10 ** -digits + (kind === "relative" ? "%" : "个百分点");
  return text.replace(/点$/, "个百分点");
}

function ComparisonRow({ row, source, live }: { row: ReadingChange; source: FeedReadings; live: boolean }) {
  const { key, significant, delta } = row;
  const def = CHANGE_DEFS[key];
  const old = def.prev(source), current = def.cur(source);
  const missing = key === "amount" && live ? "盘中暂不比"
    : key === "amount" && old === 0 ? "前值为零"
    : !Number.isFinite(old) && !Number.isFinite(current) ? "缺两日读数"
    : !Number.isFinite(old) ? "缺可比前值" : "缺当日值";
  return <tr data-hit={significant || undefined}>
    <th scope="row">{labels[key] ?? row.label}{significant && <span className="dc-mark">显著</span>}</th>
    <td>{value(key, old)}</td>
    <td>{value(key, current)}</td>
    <td data-tone={row.hotter == null ? undefined : row.hotter ? "up" : "down"}>
      {delta == null ? <span className="dc-missing">{missing}</span> : difference(row)}
    </td>
    <td className="dc-threshold"><span>阈值 </span>{threshold(key)}</td>
  </tr>;
}

export function DayComparisonDialog({ readings, day, live, loading, close }: ComparisonProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [focus, setFocus] = useState(false);
  const { rows, hits, status, source } = comparison({ readings, day, live, loading });
  const focused = focus && hits.length > 0;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const previous = source.previousDay;
  return <dialog ref={dialog} aria-labelledby={title} className="day-compare" data-overlay-open="" data-capture-skip=""
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="dc-frame">
      <header>
        <h2 id={title}>较前日变化</h2>
        {live && <span className="dc-live">盘中未定稿</span>}
        <button type="button" aria-label="关闭较前日变化" onClick={close}><X size={17} aria-hidden /></button>
      </header>
      <div className="dc-days">
        <div>前一交易日<strong>{previous ?? "日期待确认"}</strong></div>
        <ArrowRight aria-hidden size={18} />
        <div>所选交易日<strong>{day ?? "日期待确认"}</strong></div>
      </div>
      <div className="dc-summary">
        <p role="status">{status}</p>
        <div role="group" aria-label="筛选比较指标">
          <button type="button" aria-pressed={!focused} onClick={() => setFocus(false)}>全部 {rows.length}</button>
          <button type="button" aria-pressed={focused} disabled={!hits.length} onClick={() => setFocus(true)}>重点 {hits.length}</button>
        </div>
      </div>
      <div className="dc-scroll">
        <table aria-label="前一交易日与所选交易日的读数对比">
          <thead><tr><th scope="col">指标</th><th scope="col">前一交易日</th><th scope="col">所选日</th>
            <th scope="col">变化</th><th scope="col">显著阈值</th></tr></thead>
          <tbody>{(focused ? hits : rows).map(row => <ComparisonRow key={row.key} row={row} source={source} live={live} />)}</tbody>
        </table>
        <footer>
          <p>变化的绝对值达到阈值时标为显著。涨色表示情绪转热，跌色表示转冷。</p>
          <p>昨涨停按各自前一交易日的涨停股统计。沪深成交额只比较两日收盘总额的相对变化。</p>
          <p>缺少同口径读数的项目不参与比较。</p>
        </footer>
      </div>
    </div>
  </dialog>;
}

export function DayComparison(props: ComparisonProps) {
  const [open, setOpen] = useState(false);
  const { comparable, hits, status } = comparison(props);
  return <>
    <button className="day-compare-open" type="button" aria-haspopup="dialog" aria-expanded={open}
      title={status} aria-description={status} onClick={() => setOpen(true)}>
      <ArrowLeftRight size={14} aria-hidden />较前日变化
      <span aria-hidden data-hit={hits.length > 0 || undefined}>{comparable ? hits.length : props.loading ? "…" : "—"}</span>
    </button>
    {open && createPortal(<DayComparisonDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}
