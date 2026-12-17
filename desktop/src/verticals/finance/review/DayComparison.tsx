import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openStock, useStockDrawer } from "@/lib/stockDrawer";
import type { ShortTerm } from "@/lib/marketReview";
import type { BoardLadderResult } from "@/shortline/types";
import { ArrowLeft, ArrowLeftRight, ArrowRight, X } from "lucide-react";
import { CHANGE_DEFS, EMPTY_READINGS, readingChange, type ChangeKey, type FeedReadings, type ReadingChange } from "./readingRules";
import "./dayComparison.css";

interface ComparisonProps {
  pool?: ShortTerm | null;
  ladder?: BoardLadderResult | null;
  readings: FeedReadings; day: string | null; live: boolean; loading: boolean;
}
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

type Member = { code: string; name: string; boards: number | null; firstSeal: string | null };
type Roster = { members: Member[]; note?: never } | { members?: never; note: string };

/** 只核对东财当日涨停池。没有完整池的历史页，天梯须包含全部涨停股（含首板），且采用同一天的原始家数。 */
export function dailyLimitRoster({ day, readings, pool, ladder, live }: ComparisonProps): Roster {
  const count = readings.limitUp;
  if (live) return { note: "盘中读数尚未定稿，暂不展示收盘名单。" };
  if (!day || readings.day !== day || count == null || count <= 0) return { note: "暂无可核对的当日涨停名单。" };
  let members: Member[];
  if (pool?.zt != null) {
    if (pool.date !== day || pool.dates.zt !== day || pool.zt !== count || pool.completePoolCount !== count) {
      return { note: "涨停池日期、口径或完整性未核实，暂不展示名单。" };
    }
    members = pool.stocks;
  } else if (ladder?.date === day && ladder.settled !== false && ladder.ladder.available && ladder.ladder.total_limit_up === count) {
    members = (ladder.ladder.levels ?? []).flatMap(level => level.stocks.map(stock => ({
      code: stock.code, name: stock.name, boards: level.boards, firstSeal: stock.first_seal,
    })));
  } else return { note: "暂未取得同日、同口径的完整涨停池。" };
  if (members.length !== count || members.some(s => !/^\d{6}$/.test(s.code)) || new Set(members.map(s => s.code)).size !== count) {
    return { note: "涨停明细和汇总未对齐，暂不展示名单。" };
  }
  return { members };
}

function ComparisonRow({ row, source, live, showRoster }: {
  row: ReadingChange; source: FeedReadings; live: boolean; showRoster?: () => void;
}) {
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
    <td>{showRoster ? <button type="button" className="dc-list-open" onClick={showRoster}
      aria-label={"查看当日涨停名单 · " + value(key, current)}>{value(key, current)}<span>看名单</span></button> : value(key, current)}</td>
    <td data-tone={row.hotter == null ? undefined : row.hotter ? "up" : "down"}>
      {delta == null ? <span className="dc-missing">{missing}</span> : difference(row)}
    </td>
    <td className="dc-threshold"><span>阈值 </span>{threshold(key)}</td>
  </tr>;
}

export function DayComparisonDialog(props: ComparisonProps & { close: () => void }) {
  const { readings, day, live, loading, close } = props;
  const roster = dailyLimitRoster(props);
  const [details, setDetails] = useState(false);
  const listing = !!roster.members && details;
  const [checking, setChecking] = useState(false);
  const drawerOpen = useStockDrawer(state => !!state.current);
  const suspended = checking && drawerOpen;
  const restore = useRef<HTMLButtonElement | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [focus, setFocus] = useState(false);
  const { rows, hits, status, source } = comparison({ readings, day, live, loading });
  const focused = focus && hits.length > 0;
  useLayoutEffect(() => {
    const el = dialog.current!;
    if (suspended) return;
    el.showModal();
    if (restore.current?.isConnected) restore.current.focus({ preventScroll: true });
    return () => el.close();
  }, [suspended]);
  useLayoutEffect(() => {
    if (checking && !drawerOpen) setChecking(false);
  }, [checking, drawerOpen]);
  useLayoutEffect(() => {
    if (details && !listing) setDetails(false);
    if (listing) dialog.current?.querySelector<HTMLButtonElement>(".dc-back")?.focus({ preventScroll: true });
    else if (restore.current) dialog.current?.querySelector<HTMLButtonElement>(".dc-list-open")?.focus({ preventScroll: true });
  }, [details, listing]);
  const previous = source.previousDay;
  return <dialog ref={dialog} aria-labelledby={title} className="day-compare" data-overlay-open={suspended ? undefined : ""} data-capture-skip=""
    onCancel={e => { e.preventDefault(); if (listing) setDetails(false); else close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    {listing && <div className="dc-frame">
      <header>
        <button type="button" className="dc-back" aria-label="返回两日对比" onClick={() => setDetails(false)}><ArrowLeft size={17}/></button>
        <h2 id={title}>当日涨停名单</h2>
        <button type="button" aria-label="关闭较前日变化" onClick={close}><X size={17}/></button>
      </header>
      <div className="dc-roster-intro">{day} · 含首板，共 {roster.members.length} 家。点个股查看详情。</div>
      <div className="dc-scroll dc-roster">
        {roster.members.map(s => <button key={s.code} type="button" data-stock-keep="" onClick={e => {
          restore.current = e.currentTarget;
          setChecking(true);
          openStock(s.code, { name: s.name, boards: s.boards, date: day });
        }}>
          <strong>{s.name || s.code}</strong><span>{s.name && s.code}</span>
          <span>{s.boards == null ? "板数待核" : s.boards === 1 ? "首板" : s.boards + "板"}</span>
          <span>{s.firstSeal ? "首封 " + s.firstSeal.slice(0, 5) : "首封待核"}</span>
        </button>)}
      </div>
    </div>}
    <div className="dc-frame" hidden={listing}>
      <header>
        <h2 id={listing ? undefined : title}>较前日变化</h2>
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
          <tbody>{(focused ? hits : rows).map(row => <ComparisonRow key={row.key} row={row} source={source} live={live}
            showRoster={row.key === "limitUp" && roster.members ? () => {
              restore.current = dialog.current?.querySelector<HTMLButtonElement>(".dc-list-open") ?? null;
              setDetails(true);
            } : undefined} />)}</tbody>
        </table>
        <footer>
          <p>变化的绝对值达到阈值时标为显著。涨色表示情绪转热，跌色表示转冷。</p>
          <p>昨涨停按各自前一交易日的涨停股统计。沪深成交额只比较两日收盘总额的相对变化。</p>
          <p>缺少同口径读数的项目不参与比较。{roster.note ?? "仅涨停家数提供已核对的当日完整名单。"}</p>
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
