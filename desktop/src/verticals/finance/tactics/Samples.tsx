/**
 * 回测报告的样本明细（战法报告和模式报告各一张表，外框共用）。
 *
 * 明细是报告里最大的一块，不跟首屏一起取：筛选、排序、翻页都交给服务端，一页一页要；
 * 导出 CSV 也是服务端按当前筛选和排序一次生成全部行，这里只负责存成文件。
 * 键盘：焦点落在表里时 J / K（或 ↓ / ↑）换行，Home / End 到头尾，Enter 打开这只股票的抽屉。
 * 样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download } from "lucide-react";

import { cn } from "@/lib/utils";
import { openStock } from "@/lib/stockDrawer";
import { nextSort, type SortState } from "@/lib/tableSort";
import {
  fmtMoney, fmtPct, tacticsApi, toneOf,
  type CsvFile, type ModeRunRecord, type ModeSample, type RunRecord, type SamplePage, type SampleQuery, type TacticSample,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SortTh } from "@/components/ui/SortTh";
import { Tabs } from "@/components/ui/Tabs";
import { StockLink } from "@/components/StockLink";
import { useRowNav } from "../../../core/lib/useRowNav";

const TD = "px-2 py-1.5 text-right";
const KBD = "rounded-xs border border-line-strong px-1 font-sans text-micro text-3";
const price = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : v.toFixed(2));
const pctText = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? null : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);

export function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type OnSort = (key: string, first?: "asc" | "desc") => void;

interface FrameProps<T extends { code: string; name: string; event_date: string }> {
  runId: string;
  fetchPage: (q: SampleQuery, signal: AbortSignal) => Promise<SamplePage<T>>;
  fetchCsv: (q: Pick<SampleQuery, "filter" | "sort">) => Promise<CsvFile>;
  /** 已经拿到的第一页（测试直接给；页面上不给，进来就向服务端要） */
  first?: SamplePage<T> | null;
  meta: (total: number | null) => ReactNode;
  minWidth: number;
  csvTitle: string;
  head: (sort: SortState | null, onSort: OnSort) => ReactNode;
  cells: (row: T) => ReactNode;
  rowKey: (row: T) => string;
}

function SamplesFrame<T extends { code: string; name: string; event_date: string }>(p: FrameProps<T>) {
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<SortState | null>(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SamplePage<T> | null>(p.first ?? null);
  const [loading, setLoading] = useState(!p.first);
  const [error, setError] = useState("");
  const [csv, setCsv] = useState<{ busy: boolean; error: string }>({ busy: false, error: "" });
  const [tick, setTick] = useState(0);
  const fetchPage = useRef(p.fetchPage);
  fetchPage.current = p.fetchPage;

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    fetchPage.current({ filter, sort, page }, ctl.signal)
      .then((d) => { if (!ctl.signal.aborted) { setData(d); setError(""); setLoading(false); if (d.page !== page) setPage(d.page); } })
      .catch((e) => { if (!ctl.signal.aborted) { setError(e instanceof Error ? e.message : "没读到"); setLoading(false); } });
    return () => ctl.abort();
  }, [p.runId, filter, sort, page, tick]);

  const rows = data?.rows ?? [];
  const open = (s: T) => openStock(s.code, { name: s.name, date: s.event_date });
  const nav = useRowNav({ count: rows.length, onOpen: (i) => { const s = rows[i]; if (s) open(s); } });
  const onSort: OnSort = (key, firstDir) => { setSort((cur) => nextSort(cur, key, firstDir)); setPage(1); };
  const exportCsv = async () => {
    setCsv({ busy: true, error: "" });
    try { const f = await p.fetchCsv({ filter, sort }); downloadCsv(f.filename, f.csv); setCsv({ busy: false, error: "" }); }
    catch (e) { setCsv({ busy: false, error: e instanceof Error ? e.message : "没导出来" }); }
  };

  return (
    <Panel title="样本明细" dense id="tactic-samples"
      meta={p.meta(data ? data.total_all : null)}
      actions={<Button size="sm" variant="secondary" icon={<Download className="h-3.5 w-3.5" strokeWidth={1.75} />} loading={csv.busy} disabled={csv.busy || !data || data.total === 0}
        title={p.csvTitle} onClick={() => void exportCsv()}>导出 CSV</Button>}>
      {csv.error && <Notice tone="error" role="alert" className="px-3 pt-2 text-caption text-2">CSV 没导出来：{csv.error}</Notice>}
      {data && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <Tabs variant="chip" size="sm" label="按去向筛选" value={filter} onChange={(k) => { setFilter(k); setPage(1); }}
            options={[{ key: "all", label: "全部", badge: data.total_all }, ...data.counts.map((c) => ({ key: c.key, label: c.label, badge: c.count }))]} />
        </div>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-caption text-2"><Notice tone="error" as="span">样本明细没读到：{error}</Notice>
          <button type="button" className="ml-2 underline underline-offset-2 hover:text-1" onClick={() => setTick((n) => n + 1)}>再读一次</button></p>
      )}
      {!data ? (!error && <div className="p-3"><p role="status" className="text-caption text-3">正在读取样本明细…</p><div className="skeleton mt-2 h-4 w-2/3" /><div className="skeleton mt-2 h-4 w-1/2" /></div>)
        : !rows.length ? <p className="p-3 text-caption text-3">{data.total_all ? "这个去向下没有样本。" : "没有进入每天前几只的样本。"}</p> : (
          <div className={cn("overflow-x-auto", loading && "opacity-60")} aria-busy={loading}>
            <table className="num w-full text-caption" style={{ minWidth: p.minWidth }}>
              <thead><tr className="border-b border-line text-micro text-3 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-normal">{p.head(sort, onSort)}</tr></thead>
              <tbody {...nav.containerProps} aria-label="样本明细，J K 上下移动，回车打开这只股票">
                {rows.map((s, i) => (
                  <tr key={p.rowKey(s)} {...nav.rowProps(i)} data-stock-code={s.code} onClick={() => open(s)} title="点一行看这只股票" className="cursor-pointer border-b border-line last:border-0 hover:bg-layer">{p.cells(s)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2 text-caption text-3">
          <span className="num">第 {data.from}–{data.to} 条，共 {data.total} 条</span>
          <span className="text-micro">点一下表格后：<kbd className={KBD}>J</kbd> <kbd className={KBD}>K</kbd> 上下移动，<kbd className={KBD}>Enter</kbd> 打开这只股票</span>
          <span className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" disabled={loading || data.page <= 1} onClick={() => setPage(data.page - 1)}>上一页</Button>
            <span className="num text-2">{data.page} / {data.pages}</span>
            <Button size="sm" variant="ghost" disabled={loading || data.page >= data.pages} onClick={() => setPage(data.page + 1)}>下一页</Button>
          </span>
        </div>
      )}
    </Panel>
  );
}

/** 题材一格：长了截短，全文放悬停 */
function ThemeCell({ text }: { text: string | null }) {
  return <td className="max-w-[9rem] truncate px-2 py-1.5 text-2" title={text ?? undefined}>{text ?? <span className="text-3">—</span>}</td>;
}

// ------------------------------------------------------------------ 战法报告

/** 收益列显示的数：已了结用净收益，还在持有用浮动收益 */
export function shownReturn(s: Pick<TacticSample, "holding" | "float_return_pct" | "return_pct">): { value: number | null; floating: boolean } {
  return s.holding ? { value: s.float_return_pct, floating: true } : { value: s.return_pct, floating: false };
}

/** 买入时刻那一格：盘中买点写成交时刻，开盘、收盘买的写「开盘」「收盘」，没买进的写「—」 */
export function buyTimeText(s: { buy_date: string | null; buy_time_text?: string | null }, at: "open" | "close" | "intraday" | null | undefined): string {
  if (!s.buy_date) return "—";
  if (s.buy_time_text) return s.buy_time_text;
  return at === "close" ? "收盘" : at === "open" ? "开盘" : "—";
}

const fillOf = (t: unknown): "open" | "close" | "intraday" | null => {
  const at = t && typeof t === "object" ? (t as { fill?: { at?: unknown } }).fill?.at : null;
  return at === "open" || at === "close" || at === "intraday" ? at : null;
};

export function TacticSamples({ record, first }: { record: Pick<RunRecord, "run_id"> & { report?: RunRecord["report"] }; first?: SamplePage<TacticSample> | null }) {
  const at = fillOf(record.report?.tactic);
  const intraday = at === "intraday";
  return (
    <SamplesFrame<TacticSample> runId={record.run_id} first={first} minWidth={intraday ? 1180 : 1000}
      fetchPage={(q, signal) => tacticsApi.runSamples(record.run_id, q, signal)}
      fetchCsv={(q) => tacticsApi.runCsv(record.run_id, q)}
      csvTitle="按当前筛选和排序导出全部行；每个持有档各带一列"
      meta={(total) => <>排序后进了每天前几只的 <span className="num">{total ?? "…"}</span> 条；被挤掉、连续入选、缺数据的只有计数，见样本去向</>}
      rowKey={(s) => `${s.event_date}-${s.code}`}
      head={(sort, onSort) => <>
        <SortTh label="事件日" k="event_date" sort={sort} onSort={onSort} className="pl-3 text-left" />
        <SortTh label="股票" k="code" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="题材" k="theme" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="去向" k="status" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="买入" k="buy_date" sort={sort} onSort={onSort} right />
        <SortTh label="买入时间" k="buy_time" sort={sort} onSort={onSort} right />
        {intraday && <SortTh label="触发的买点组" k="buy_group" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />}
        <SortTh label="卖出" k="sell_date" sort={sort} onSort={onSort} right />
        <SortTh label="卖出原因" k="exit_reason" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="收益" k="return" sort={sort} onSort={onSort} right />
        <SortTh label="超额" k="excess" sort={sort} onSort={onSort} right className="pr-3" />
      </>}
      cells={(s) => {
        const ret = shownReturn(s);
        return <>
          <td className="whitespace-nowrap py-1.5 pl-3 pr-2 text-2">{s.event_date}</td>
          <td className="px-2 py-1.5"><StockLink code={s.code} name={s.name} showCode meta={{ date: s.event_date }} /></td>
          <ThemeCell text={s.theme_text ?? s.theme ?? null} />
          <td className={cn("whitespace-nowrap px-2 py-1.5", s.status === "counted" ? "text-2" : "text-1")}>{s.status_label}</td>
          <td className={cn(TD, "whitespace-nowrap")}>{s.buy_date ? <><span className="text-2">{s.buy_date}</span> <span className="text-1">{price(s.buy_price)}</span></> : <span className="text-3">没买进</span>}</td>
          <td className={cn(TD, "whitespace-nowrap", s.buy_time_text ? "text-1" : "text-3")}>{buyTimeText(s, at)}</td>
          {intraday && <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.buy_group_text ?? <span className="text-3">—</span>}</td>}
          <td className={cn(TD, "whitespace-nowrap")}>{s.sell_date ? <><span className="text-2">{s.sell_date}</span> <span className="text-1">{price(s.sell_price)}</span></> : <span className="text-3">{s.holding ? "还在持有" : "—"}</span>}</td>
          <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.exit_reason ?? <span className="text-3">—</span>}</td>
          <td className={cn(TD, "whitespace-nowrap", ret.value === null ? "text-3" : toneOf(ret.value))}>
            {pctText(ret.value) ?? (s.buy_date ? "没有数" : "—")}{ret.floating && ret.value !== null && <span className="ml-1 text-micro text-3">浮动</span>}
          </td>
          <td className={cn(TD, "whitespace-nowrap pr-3", s.excess_pct === null ? "text-3" : toneOf(s.excess_pct))}>{pctText(s.excess_pct) ?? "—"}</td>
        </>;
      }} />
  );
}

// ------------------------------------------------------------------ 模式报告

export function modeShownReturn(s: Pick<ModeSample, "holding" | "float_return_pct" | "return_pct">): { value: number | null; floating: boolean } {
  return s.holding ? { value: s.float_return_pct ?? null, floating: true } : { value: s.return_pct, floating: false };
}
export function modeShownPnl(s: Pick<ModeSample, "holding" | "float_pnl" | "pnl">): number | null {
  return s.holding ? (s.float_pnl ?? null) : s.pnl;
}

export function ModeSamples({ record, first }: { record: Pick<ModeRunRecord, "run_id"> & { report?: ModeRunRecord["report"] }; first?: SamplePage<ModeSample> | null }) {
  const fills = (record.report?.mode?.strategies ?? []).map((st) => fillOf(st.tactic));
  const intraday = fills.includes("intraday");
  return (
    <SamplesFrame<ModeSample> runId={record.run_id} first={first} minWidth={intraday ? 1320 : 1180}
      fetchPage={(q, signal) => tacticsApi.modeRunSamples(record.run_id, q, signal)}
      fetchCsv={(q) => tacticsApi.modeRunCsv(record.run_id, q)}
      csvTitle="按当前筛选和排序导出全部行"
      meta={(total) => <>进了各战法每天前几只的 <span className="num">{total ?? "…"}</span> 条；排序没进前几只、缺数据的只有计数，见样本去向</>}
      rowKey={(s) => `${s.event_date}-${s.code}-${s.strategy}`}
      head={(sort, onSort) => <>
        <SortTh label="事件日" k="event_date" sort={sort} onSort={onSort} className="pl-3 text-left" />
        <SortTh label="股票" k="code" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="题材" k="theme" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="战法" k="strategy" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="去向" k="status" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="买入" k="buy_date" sort={sort} onSort={onSort} right />
        <SortTh label="买入时间" k="buy_time" sort={sort} onSort={onSort} right />
        {intraday && <th className="text-left">触发的买点组</th>}
        <SortTh label="仓位" k="position" sort={sort} onSort={onSort} right />
        <SortTh label="卖出" k="sell_date" sort={sort} onSort={onSort} right />
        <SortTh label="卖出原因" k="exit_reason" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
        <SortTh label="收益" k="return" sort={sort} onSort={onSort} right />
        <SortTh label="盈亏" k="pnl" sort={sort} onSort={onSort} right className="pr-3" />
      </>}
      cells={(s) => {
        const ret = modeShownReturn(s);
        const pnl = modeShownPnl(s);
        const bought = !!s.buy_date;
        return <>
          <td className="whitespace-nowrap py-1.5 pl-3 pr-2 text-2">{s.event_date}</td>
          <td className="px-2 py-1.5"><StockLink code={s.code} name={s.name} showCode meta={{ date: s.event_date }} /></td>
          <ThemeCell text={s.theme_text ?? (s.themes?.length ? s.themes.join("、") : null)} />
          <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.strategy_name}</td>
          <td className={cn("max-w-[14rem] truncate px-2 py-1.5", s.status === "counted" ? "text-2" : "text-1")} title={s.status_label}>{s.status_label}</td>
          <td className={cn(TD, "whitespace-nowrap")}>{bought ? <><span className="text-2">{s.buy_date}</span> <span className="text-1">{price(s.buy_price)}</span></> : <span className="text-3">没买进</span>}</td>
          <td className={cn(TD, "whitespace-nowrap", s.buy_time_text ? "text-1" : "text-3")}>{buyTimeText(s, fills[s.strategy])}</td>
          {intraday && <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.buy_group_text ?? <span className="text-3">—</span>}</td>}
          <td className={cn(TD, bought ? "text-2" : "text-3")}>{bought ? fmtPct(s.position_pct, 1) : "—"}</td>
          <td className={cn(TD, "whitespace-nowrap")}>{s.sell_date ? <><span className="text-2">{s.sell_date}</span> <span className="text-1">{price(s.sell_price)}</span></> : <span className="text-3">{s.holding ? "还在持有" : "—"}</span>}</td>
          <td className="max-w-[12rem] truncate px-2 py-1.5 text-2" title={s.exit_reason ?? undefined}>{s.exit_reason ?? <span className="text-3">—</span>}</td>
          <td className={cn(TD, "whitespace-nowrap", ret.value === null ? "text-3" : toneOf(ret.value))}>
            {ret.value === null ? (bought ? "没有数" : "—") : fmtPct(ret.value, 2, true)}{ret.floating && ret.value !== null && <span className="ml-1 text-micro text-3">浮动</span>}
          </td>
          <td className={cn(TD, "whitespace-nowrap pr-3", pnl === null ? "text-3" : toneOf(pnl))}>{pnl === null ? "—" : fmtMoney(pnl, 0, true)}</td>
        </>;
      }} />
  );
}
