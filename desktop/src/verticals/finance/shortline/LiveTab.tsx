/**
 * 盯盘 · 实时动态:持仓与自选、昨日梯队、大票、昨日成交额前十的当下读数,和盘中异动流。
 * 移植自 Vibe AStock v2.0.0 的「实时动态」「昨日梯队」两页(合成一页);异动规则同 VA:
 * 3 分钟内涨跌 ≥ 1.5% 记急拉 / 急跌,碰到 / 离开涨停价记封板 / 开板,同一只同一类 5 分钟不重复。
 * 只列客观读数,不排序打分、不给买卖倾向。
 *
 * 2026-12 体检:股票名一律点开全站个股抽屉(原来的页内走势、双股对比、观察记录三件套删掉,抽屉里都有入口);
 * 表头可排序(记在本机),J/K 切行;不判断异动的时段不再占一整栏写「不判断」,一句话收进状态行;
 * 数据缺口、报价覆盖、时点快照收进「数据」抽屉(见 WatchDataDrawer.tsx)。
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { JourneyLink } from "@/components/JourneyLink";
import { SymbolSearch } from "@/components/SymbolSearch";
import { StockLink } from "@/components/StockLink";
import { Tabs } from "@/components/ui/Tabs";
import { StatusChip } from "@/components/ui/StatusChip";
import { Tooltip } from "@/components/ui/Tooltip";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { DataState } from "@/components/ui/DataState";
import { SortTh } from "@/components/ui/SortTh";
import { useTableSort } from "@/hooks/useTableSort";
import { sortRows, type SortValue } from "@/lib/tableSort";
import { addWatch } from "@/lib/watchlist";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { openStock, useStockDrawer } from "@/lib/stockDrawer";
import { storageGet, storageSet } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { useRowNav } from "../../../core/lib/useRowNav";
import { finite, signed, yi } from "./format";
import type { WatchPoll } from "./useWatchPoll";
import { BoardTip } from "./watchBoardBits";
import { quoteCoverage, quoteEpoch } from "./quoteCoverage";
import { sectorName } from "./sectorName";
import { marketShut, sessionView } from "./todayReadings";
import type { AlertKind, LadderWatchRow, WatchAlert, WatchEvent, WatchRow, WatchView } from "./watchTypes";
import { ALERT_THRESHOLDS } from "./voiceAlerts";
import { beijingText } from "../../../core/lib/beijingTime.ts";

/** 急拉急跌的幅度档位（和语音播报同一份） */
export const THRESHOLDS = ALERT_THRESHOLDS;
export type Scope = "all" | "mine";
export type LadderFilter = 1 | 2 | 3;

/** 急拉急跌按幅度筛;封板开板没有幅度,一直留着。「持仓与自选」只看来源里带这两样的 */
export function filterAlerts(alerts: WatchAlert[], threshold: number, scope: Scope): WatchAlert[] {
  return alerts.filter((a) => {
    const c = finite(a.change_pct);
    if (c !== null && Math.abs(c) < threshold - 1e-9) return false;
    return scope === "all" || a.sources.some(x => x === "持仓" || x === "自选" || x === "holdings" || x === "watchlist");
  });
}

/** 昨日涨停的票今天怎么样:只数行情时间是今天的;封住与否后端不说(午休、竞价、休市)时是 null,不当 0 */
export function ladderStats(rows: readonly LadderWatchRow[]) {
  const today = rows.filter((r) => r.today && finite(r.pct) !== null);
  return {
    total: rows.length, sample: today.length,
    up: today.filter((r) => r.pct! > 0).length,
    down: today.filter((r) => r.pct! < 0).length,
    sealed: rows.some((r) => r.at_limit !== null) ? rows.filter((r) => r.at_limit === true).length : null,
    // 老的回放帧里没有这一项：不知道，不写成 0
    atLimit: today.some((r) => r.limit !== undefined) ? today.filter((r) => r.limit === "up").length : null,
  };
}

/** 封住几只；竞价、午休没有封单（判不了封没封住），改写价格在涨停价上的有几只，不留一个「—」 */
const sealedParts = (ls: ReturnType<typeof ladderStats>): [string, number | null] => ls.sealed == null && ls.atLimit != null ? ["涨停价", ls.atLimit] : ["封住", ls.sealed];
export const sealedText = (ls: ReturnType<typeof ladderStats>): string => { const [label, n] = sealedParts(ls); return `${label} ${n ?? "—"}`; };

/** 取到的是哪一场的报价；休市日是上一个交易日收盘的 */
const ladderHead = (v: WatchView): string => (marketShut(v) && v.quote_day ? `取到 ${v.quote_day} 收盘价` : "取到今天行情");

/** 梯队统计那一行;一只都没取到时说清楚下面是哪天的读数,不写「上涨 0 · 下跌 0」 */
function ladderLine(ls: ReturnType<typeof ladderStats>, v: WatchView): string {
  if (ls.sample === 0) {
    if (marketShut(v)) return `这 ${ls.total} 只${v.quote_day ? ` ${v.quote_day} ` : ""}的收盘价还没取到`;
    const old = v.quote_day && v.quote_day !== v.date ? `,下面是 ${v.quote_day} 的读数(标「非今日」)` : "";
    return `今天还没取到这 ${ls.total} 只的行情${old}`;
  }
  return `${ladderHead(v)} ${ls.sample}/${ls.total} 只 · 上涨 ${ls.up} · 下跌 ${ls.down} · ${sealedText(ls)}`;
}

/** 这一轮回包里所有名单的行(未去重),报价覆盖和「最后报价」都按它算 */
export function allRows(v: WatchView): WatchRow[] {
  return [...v.watchlist, ...v.holdings, ...(v.ladder?.rows ?? []), ...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? []), ...(v.turnover?.rows ?? [])];
}

/** 异动类型：封板 = 涨停实底，开板 = 炸板描边，急拉 / 急跌 = 涨跌色文字 */
function KindTag({ kind }: { kind: AlertKind }) {
  if (kind === "封板") return <MarketBadge kind="limitUp">封板</MarketBadge>;
  if (kind === "开板") return <MarketBadge kind="broken">开板</MarketBadge>;
  return <span className={cn("text-micro font-medium", kind === "急拉" ? "text-up" : "text-down")}>{kind}</span>;
}

function Price({ r }: { r: WatchRow }) {
  if (finite(r.price) === null) return <span className="text-muted-foreground">没取到</span>;
  return (
    <span className="whitespace-nowrap">
      <Num value={r.price} grouping={false} digits={2} flash />
      {!r.today && <span className="ml-1 text-micro text-3" title={r.quote_time ? `行情时间 ${r.quote_time}` : undefined}>非今日</span>}
    </span>
  );
}

/** 股票名统一用 StockLink:点开个股抽屉(走势、公告、观察记录都从抽屉进),⌘ 点击开完整页 */
function Name({ r }: { r: WatchRow }) {
  const boards = "boards" in r && typeof r.boards === "number" ? r.boards : undefined;
  return <StockLink code={r.code} name={r.name} showCode meta={{ boards }} className="stock-name" />;
}

type Col = { key: string; head: string; cell: (r: never) => ReactNode; className?: string;
  /** 可排序的列给取值;文字列 firstDir 写 asc */
  sort?: (r: never) => SortValue; firstDir?: "asc" | "desc" };

const quoteClock = (r: WatchRow) => {
  const t = quoteEpoch(r.quote_time);
  return t === null ? "未知" : beijingText(t, "time-sec");
};

function StockTable<R extends WatchRow>({ rows, cols, empty, label }: { rows: R[]; cols: Col[]; empty: string; label: string }) {
  const [search, setSearch] = useState("");
  const keys = cols.filter(c => c.sort).map(c => c.key);
  const { sort, onSort } = useTableSort(`Askill-watch-sort-${label}`, keys);
  const q = search.trim().toLowerCase();
  const filtered = q ? rows.filter(r => `${r.name} ${r.code}`.toLowerCase().includes(q)) : rows;
  const shown = sortRows(filtered, sort, (r, key) => {
    const col = cols.find(c => c.key === key);
    return col?.sort ? (col.sort as (x: R) => SortValue)(r) : null;
  });
  // J/K 移动当前行，Enter 打开个股抽屉；抽屉开着时跟着当前行换股票
  const nav = useRowNav({ count: shown.length, onOpen: (i) => { const r = shown[i]; if (r) openStock(r.code, { name: r.name }); },
    onActiveChange: (i) => { const r = shown[i]; if (r) useStockDrawer.getState().follow(r.code, { name: r.name }); } });
  if (!rows.length) return <DataState status="empty" emptyText={empty} className="py-4"
    emptyAction={(label === "自选" || label === "持仓") && <JourneyLink className="inline-flex h-7 items-center rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer" to={`/my-stocks?tab=${label === "自选" ? "watch" : "hold"}`}>{label === "自选" ? "添加自选" : "管理持仓"}</JourneyLink>} />;
  return (
    <div className="overflow-x-auto">
      {rows.length > 8 && <div className="mb-1.5 flex items-center gap-2">
        <input aria-label={`筛选${label}`} placeholder="名称 / 代码" value={search} onChange={e => setSearch(e.target.value)} className="h-7 w-32 rounded border border-line-strong bg-selected px-2 text-caption" />
        {q && <span className="num text-caption text-3">{shown.length} / {rows.length} 只</span>}
      </div>}
      <table aria-label={label} className="data-table watch-table w-full text-left text-body">
        <thead className="text-caption text-3">
          <tr>{cols.map((c) => c.sort
            ? <SortTh key={c.key} label={c.head} k={c.key} sort={sort} onSort={onSort} firstDir={c.firstDir} right={c.className?.includes("text-right")} className="whitespace-nowrap px-2 py-1.5 font-medium" />
            : <th key={c.key} className={cn("whitespace-nowrap px-2 py-1.5 font-medium", c.className)}>{c.head}</th>)}
            <th className="px-2 py-1.5 text-right font-medium" title="行情来源给的报价时间；实际时效以它为准">报价时间</th></tr>
        </thead>
        <tbody {...nav.containerProps}>
          {shown.map((r, i) => (
            <tr key={r.code} className="border-t border-line" data-stock-code={r.code} {...nav.rowProps(i)}>
              {cols.map((c) => <td key={c.key} data-col={c.key} className={cn("whitespace-nowrap px-2 py-1.5", c.className)}>{(c.cell as (x: R) => ReactNode)(r)}</td>)}
              <td data-col="time" className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-caption text-3" title={r.quote_time ?? "来源未提供时间"}>{quoteClock(r)}{!r.today && " · 非今日"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!shown.length && <p className="py-4 text-caption text-3">没有匹配的股票</p>}
    </div>
  );
}

const NAME: Col = { key: "name", head: "名称", cell: (r: WatchRow) => <Name r={r} />, sort: (r: WatchRow) => r.name || r.code, firstDir: "asc" };
const PRICE: Col = { key: "price", head: "现价", cell: (r: WatchRow) => <Price r={r} />, className: "text-right" };
const PCT: Col = { key: "pct", head: "今日", cell: (r: WatchRow) => <span className="font-semibold"><Num value={r.pct} unit="%" signed colorBy="sign" flash /></span>, className: "text-right", sort: (r: WatchRow) => r.pct };
const AMOUNT: Col = { key: "amount", head: "成交额", cell: (r: WatchRow) => <span className="num text-2">{yi(r.amount_yuan)}</span>, className: "text-right", sort: (r: WatchRow) => r.amount_yuan };
const PNL: Col = { key: "pnl", head: "浮动盈亏", cell: (r: WatchRow & { pnl_pct: number | null }) => <Num value={r.pnl_pct} unit="%" signed colorBy="sign" />, className: "text-right", sort: (r: WatchRow & { pnl_pct: number | null }) => r.pnl_pct };
const BOARDS: Col = { key: "boards", head: "昨日", cell: (r: LadderWatchRow) => <span className="num font-semibold text-1">{r.label}</span>, sort: (r: LadderWatchRow) => r.boards };
const SECTOR: Col = { key: "sector", head: "行业", cell: (r: LadderWatchRow) => <span className="text-2">{sectorName(r.sector) || "—"}</span>, sort: (r: LadderWatchRow) => r.sector, firstDir: "asc" };
const SEAL: Col = { key: "seal", head: "", cell: (r: LadderWatchRow) => (r.at_limit ? <MarketBadge kind="limitUp">封住</MarketBadge> : null) };
const RANK: Col = { key: "rank", head: "#", cell: (r: WatchRow & { rank: number }) => <span className="num text-3">{r.rank || "—"}</span> };

function EmptyWatchlist({onPublic,onRefresh}: {onPublic:()=>void;onRefresh?:()=>void}) {
  const [input,setInput] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const save = async () => {
    const symbol = normalizeMarketSymbol(input);
    if (!symbol || !/^\d{6}$/.test(symbol) || /^[29]00/.test(symbol)) {
      setMessage("请先选中一只 A 股，或输入完整股票代码。");
      return;
    }
    if (busy) return;
    setBusy(true);
    try { await addWatch(symbol); setMessage(`${symbol} 已加入自选，正在更新行情。`); onRefresh?.(); }
    catch { setMessage("自选暂未保存，请重试。"); }
    finally { setBusy(false); }
  };
  return <div className="space-y-3 py-2 text-body">
    <p className="text-1">自选里还没有 A 股。</p>
    <ol className="space-y-0.5 text-caption text-3">
      <li>1. 搜一只票加进自选，盘中这里每 3 秒刷新它的现价和涨跌</li>
      <li>2. 它的急拉、急跌、封板、开板会进异动流</li>
      <li>3. 收盘后点「开始复盘」看全天</li>
    </ol>
    <div className="flex flex-wrap items-center gap-2">
      <SymbolSearch ariaLabel="搜索添加自选股" value={input} onChange={setInput} markets={["CN"]} placeholder="名称 / 代码 / 拼音" onEnter={()=>void save()} disabled={busy}/>
      <button type="button" disabled={busy} className="inline-flex h-8 items-center rounded border border-line-strong px-3 text-caption text-1 hover:bg-layer" onClick={()=>void save()}>{busy?"正在添加…":"添加自选"}</button>
      <button type="button" onClick={onPublic} className="inline-flex h-8 items-center rounded px-3 text-caption text-2 hover:bg-layer hover:text-1">查看公共样本 · 昨日梯队</button>
    </div>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}

const EVENT_TAG: Record<WatchEvent["kind"], string> = { market: "大盘", grade: "题材", new_theme: "题材", vane_limit: "风向标", position: "持仓" };

/** 事件的正文：类别写在左边了，句子开头不再重复；风向标那只票能点开 */
function EventLine({ e }: { e: WatchEvent }) {
  const vane = e.kind === "vane_limit" && e.code ? /^风向标 ([^（]+)(.*)$/.exec(e.msg) : null;
  if (vane) return <><StockLink code={e.code!} name={vane[1]!} className="stock-name" /><span className="text-caption text-2">{vane[2]}</span></>;
  return <>{(e.msg || e.title).replace(/^题材(?=「)/, "")}</>;
}

type FeedRow = { ts: string; a?: WatchAlert; e?: WatchEvent };

export function AlertFeed({ v, threshold, scope, onThreshold, onScope }: { v: WatchView; threshold: number; scope: Scope; onThreshold: (n: number) => void; onScope: (s: Scope) => void }) {
  const shown = filterAlerts(v.alerts, threshold, scope);
  const events = scope === "all" ? (v.events ?? []).filter(e => !e.personal && e.kind !== "position") : [];
  // 个股异动和大盘、题材事件按时间排成一条。分成两段放时，默认这一格只露得出事件那段，自己票的异动压在下面看不见
  const rows: FeedRow[] = [...shown.map(a => ({ ts: a.ts, a })), ...events.map(e => ({ ts: e.ts, e }))].sort((x, y) => y.ts.localeCompare(x.ts));
  // 没在看的时候发生的那一段（打开后补上的）标出来；再早的几段上次打开时已经看过，不再标
  const missed = rows.findIndex(r => r.a?.before), older = missed < 0 ? -1 : rows.findIndex((r, i) => i > missed && r.a && !r.a.before);
  return (
    <Panel title="盘中异动" meta={v.alerts.length + events.length ? `${v.alerts.length + events.length} 条` : undefined} dense className="watch-feed"
      actions={<BoardTip label="盘中异动的口径">{`急拉 / 急跌（${v.rules.window_min} 分钟内 ±${v.rules.surge_pct}%）· 封板 / 开板 · 同一只同一类 ${v.rules.cooldown_min} 分钟内不重复。封板 / 开板不受幅度筛选限制。客观行情事件，不是推荐也不是预测。`}</BoardTip>}>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2">
        <Tabs variant="chip" size="sm" label="急拉急跌的幅度" value={String(threshold)} onChange={k => onThreshold(Number(k))}
          options={THRESHOLDS.map(t => ({ key: String(t), label: `≥${t}%` }))} />
        <Tabs variant="chip" size="sm" label="异动显示范围" value={scope} onChange={onScope}
          options={[{ key: "all", label: "全部" }, { key: "mine", label: "持仓与自选" }]} />
      </div>
      {shown.length === 0 && (
        <p role="status" className="px-3 py-2 text-body text-3">
          {v.alerts.length ? `按当前筛选没有个股异动（今天共记下 ${v.alerts.length} 条）。`
            : v.detecting ? "还没有个股异动。急拉、急跌、封板、开板会实时出现在这里。"
            : idleLine(v)}
        </p>
      )}
      {rows.length > 0 && (
        <ol aria-label="异动列表" className="watch-feed-list">
          {rows.map(({ ts, a, e }, i) => <Fragment key={e ? e.id : `${ts}-${a!.code}-${a!.kind}-${i}`}>
            {i === missed && <li className="watch-feed-split">你没在看的时候 · {(older < 0 ? rows.length : older) - missed} 条</li>}
            {i === older && <li className="watch-feed-split">更早</li>}
            {a && <li>
              <span className="font-mono text-caption text-3">{ts}</span>
              <span className="watch-feed-kind"><KindTag kind={a.kind} /></span>
              <span className="min-w-0">
                <StockLink code={a.code} name={a.name} showCode className="stock-name" />
                <span className="block truncate text-caption text-2" title={a.msg}>{a.msg}</span>
              </span>
              <span className="text-micro text-3">{alertSourceText(a.sources)}</span>
            </li>}
            {e && <li data-event-id={e.id}>
              <span className="font-mono text-caption text-3">{ts}</span>
              <span className="watch-feed-kind text-micro text-3">{EVENT_TAG[e.kind]}</span>
              <span className="min-w-0 text-2" title={e.title}><EventLine e={e} /></span>
            </li>}
          </Fragment>)}
        </ol>
      )}
    </Panel>
  );
}

/** 异动的名单来源：后端有时给名单的英文键（旧的落盘记录），这里换成中文；认不出的原样显示 */
const ALERT_SOURCE_TEXT: Record<string, string> = { holdings: "持仓", watchlist: "自选", watch: "自选", ladder: "昨日梯队", turnover: "昨日成交额前十", bigcap: "大票" };
export const alertSourceText = (sources: readonly string[] | null | undefined): string =>
  [...new Set((sources ?? []).map(x => ALERT_SOURCE_TEXT[x] ?? x).filter(Boolean))].join(" · ");

/** 不判断异动时的一句话（收盘后、休市、盘前、午休） */
export function idleLine(v: WatchView): string {
  return `${v.phase_label}，不判断异动${v.trading_day === false ? "" : "；连续竞价时段（9:30–11:30、13:00–14:57）页面开着就会盯"}。`;
}

/** 一份名单空着时那一句：刚启动、还在路上的写正在取，取过没成的才写没取到 */
const listGap = (v: WatchView, list: string, where?: string): string =>
  v.preparing || v.notes.includes(`${list}正在取`) ? `${list}正在取。` : `${list}这次没取到${where ? `，${where}` : ""}。`;

/** 行情池的四个视图（segment）；以前的「成交额」并进「大票」下面 */
const POOLS = ["ladder", "watchlist", "holdings", "bigcap"] as const;
type Pool = typeof POOLS[number];

/** 这一轮回包的报价时效：最后报价的北京时间文字、超过一分钟或缺价的只数 */
export function quoteFreshness(v: WatchView, now: number): { latestText: string; stale: number } {
  const cov = quoteCoverage(allRows(v), now);
  return { latestText: cov.latest == null ? "未取得" : beijingText(new Date(cov.latest)), stale: cov.old + cov.missing + cov.unknown };
}

/**
 * 盯盘状态的完整说明（页头状态芯片点开看的那一块）：交易阶段、北京时间与刷新间隔、最后报价、后台暂停 / 没取到 / 快照更新中的原话、数据提示。
 * 原来这些是看板顶上常驻的一长行字；现在一条不少地收在这里。
 */
export function WatchStatusDetail({ v, paused = false, error = null, onRetry, onOpenData, headline }: {
  v: WatchView; paused?: boolean; error?: string | null; onRetry?: () => void; onOpenData?: () => void;
  /** 第一行的一句话（「最近交易日 … 收盘定格」「回放 …」） */
  headline?: string;
}) {
  const detecting = v.detecting && !paused;
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t); }, []);
  const { latestText, stale } = quoteFreshness(v, now);
  return <>
    {headline && <p><b>{headline}</b></p>}
    <dl className="detail-list">
      <dt>交易阶段</dt><dd>{detecting ? `盯盘中 · ${v.phase_label}` : v.phase_label}</dd>
      <dt>北京时间</dt><dd className="num">{v.clock}</dd>
      <dt>刷新</dt><dd>{paused ? "页面在后台，已暂停" : v.detecting ? "每 3 秒刷新" : `每 ${Math.round(v.poll_ms / 1000)} 秒刷新`}</dd>
      <dt>最后报价</dt><dd className="num">{latestText}</dd>
      {v.detecting && <><dt>报价时效</dt><dd>超过一分钟或缺价 <span className="num">{stale}</span> 只</dd></>}
    </dl>
    {paused && <p role="status" className="text-warn">页面在后台，已暂停刷新（北京时间 {v.clock} 的读数）；切回来就接着取</p>}
    {!v.detecting && !paused && <p>{idleLine(v)}</p>}
    {error && <p role="alert" className="text-warn">这次没取到：{error}。先显示上一次的内容，稍后自动重试 {onRetry && <button type="button" onClick={onRetry} className="underline">立即重试</button>}</p>}
    {v.updating && <p role="status" className="text-warn">显示 {v.snapshot_at ? beijingText(v.snapshot_at) : "时间未知"} 的快照，正在更新</p>}
    {v.notes.length > 0 && <ul className="space-y-0.5">{v.notes.map(n => <li key={n} className="text-warn">{n}</li>)}</ul>}
    <p className="text-3">实际时效以每只股票的行情时间为准。{onOpenData && <>数据缺口、报价覆盖、时点快照和口径在 <button type="button" onClick={onOpenData} className="text-1 underline underline-offset-2">数据与口径</button>。</>}</p>
  </>;
}

/**
 * 状态行（看板里的「交易阶段与报价」面板）：一行短读数 —— 阶段灯 · 北京时间 · 最后报价 · 一句短提示 · 数据入口。
 * 长说明（后台暂停、没取到、快照更新中的原话，不判断异动的原因）不常驻：点这一行左边的阶段看，和页头状态芯片是同一份详情。
 * 最后报价按这一轮回包里所有名单算（不随当前行情池变）。
 */
export function TodayStatusBar({ v, paused = false, error = null, onRetry, onOpenData, detailOpen }: {
  v: WatchView; paused?: boolean; error?: string | null; onRetry?: () => void;
  /** 打开「数据」抽屉;不给(单独渲染时)就把提示直接列在状态行下面 */
  onOpenData?: () => void;
  /** 一进来就打开详情（测试用） */
  detailOpen?: boolean;
}) {
  const detecting = v.detecting && !paused;
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t); }, []);
  const { latestText, stale } = quoteFreshness(v, now);
  return (
    <div className="today-status-wrap">
      <div aria-label="交易阶段与报价时间" className="today-status">
        <StatusChip tone={detecting ? "live" : paused || error ? "warn" : "idle"} detailLabel="盯盘状态" defaultOpen={detailOpen}
          text={paused ? "后台暂停中" : error ? "这次没取到" : v.updating ? "更新中" : detecting ? `盯盘中 · ${v.phase_label}` : v.phase_label}>
          <WatchStatusDetail v={v} paused={paused} error={error} onRetry={onRetry} onOpenData={onOpenData} />
        </StatusChip>
        <span className="text-3">北京时间 <b className="num font-medium text-1">{v.clock}</b></span>
        <span className="text-3">最后报价 <span className="num text-2">{latestText}</span></span>
        {onOpenData && <span className="ml-auto inline-flex"><Tooltip label="数据与口径" hint={`提示 ${v.notes.length} 条 · 报价超过一分钟或缺价 ${stale} 只`} align="end">
          <button type="button" onClick={onOpenData} className="today-data-btn" aria-haspopup="dialog">
            <span className={cn("status-dot", v.notes.length ? "bg-warn" : "bg-live")} aria-hidden="true" />
            {v.notes.length ? `数据 · ${v.notes.length} 条提示` : "数据与口径"}
          </button>
        </Tooltip></span>}
      </div>
      {!onOpenData && v.notes.length > 0 && <ul className="mt-1 space-y-0.5">{v.notes.map(n => <li key={n} className="text-caption text-warn">{n}</li>)}</ul>}
    </div>
  );
}

export function LiveView({ v: raw, threshold, scope, ladderMin, onThreshold, onScope, onLadderMin, error, paused = false, band, middle, onRetry, hideStatus = false, onOpenData, alerts = true }: {
  v: WatchView; threshold: number; scope: Scope; ladderMin: LadderFilter;
  onThreshold: (n: number) => void; onScope: (s: Scope) => void; onLadderMin: (n: LadderFilter) => void;
  error: string | null;
  /** 页面切到后台:不再取行情,异动也不判断 */
  paused?: boolean;
  /** 顶部指标带（盘中读数），由页面按交易阶段给 */
  band?: ReactNode;
  /** 中间栏（情绪路径、明日验证的盘中读数） */
  middle?: ReactNode;
  onRetry?: () => void;
  /** 状态行已经在上面画过时不再重复 */
  hideStatus?: boolean;
  onOpenData?: () => void;
  /** 异动流另放（看板里行情池、异动各占一格）时不画 */
  alerts?: boolean;
}) {
  const v = useMemo(() => sessionView(raw), [raw]);
  const [chosenPool, setPoolState] = useState<Pool | null>(() => {
    const saved = storageGet("Askill-watch-pool");
    return saved === "turnover" ? "bigcap" : saved && (POOLS as readonly string[]).includes(saved) ? saved as Pool : null;
  });
  const pool: Pool = chosenPool ?? (v.personal_unavailable ? "ladder" : "watchlist");
  const setPool = (next: Pool) => {
    setPoolState(next);
    storageSet("Askill-watch-pool", next);
  };
  const ls = v.ladder ? ladderStats(v.ladder.rows) : null;
  const ladderRows = (v.ladder?.rows ?? []).filter((r) => r.boards >= ladderMin);
  const poolRows = pool === "watchlist" ? v.watchlist : pool === "holdings" ? v.holdings : pool === "bigcap" ? [...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? []), ...(v.turnover?.rows ?? [])] : ladderRows;
  const [coverageNow, setCoverageNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setCoverageNow(Date.now()), 10000); return () => clearInterval(timer); }, []);
  const coverage = quoteCoverage(poolRows, coverageNow);
  // 只在有问题时才说覆盖;全是一分钟内的报价就只写只数。休市日本来就都是收盘价,不算「较早」
  const coverageNote = [!marketShut(v) && coverage.old && `较早报价 ${coverage.old}`, coverage.missing && `缺价 ${coverage.missing}`, coverage.unknown && `时间未知 ${coverage.unknown}`].filter(Boolean).join(" · ");
  // 不判断异动又没有记下异动(盘前、休市):异动栏不占位置,原因写在状态行
  const showFeed = alerts && (v.detecting || v.alerts.length > 0);
  const cols = (middle ? 1 : 0) + (showFeed ? 1 : 0);
  return (
    <div className="today-desk">
      {!hideStatus && <TodayStatusBar v={v} paused={paused} error={error} onRetry={onRetry} onOpenData={onOpenData} />}
      {band}

      <div className={cn("today-grid", cols === 2 ? "today-grid-3" : cols === 1 ? "today-grid-2" : "today-grid-1")}>
        <section className="watch-list panel min-w-0" aria-label="行情池">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <Tabs variant="segment" size="sm" label="行情池" value={pool} onChange={setPool} options={[
              { key: "ladder", label: "昨日梯队" }, { key: "watchlist", label: "自选" },
              { key: "holdings", label: "持仓" }, { key: "bigcap", label: "大票" },
            ]} />
            {poolRows.length > 0 && <span aria-label="当前池报价覆盖" className="num ml-auto text-micro text-3"
              title={`一分钟内 ${coverage.fresh} · 较早报价 ${coverage.old} · 缺价 ${coverage.missing} · 时间未知 ${coverage.unknown}`}>
              {coverage.total} 只{coverageNote && <span className="text-warn"> · {coverageNote}</span>}
            </span>}
          </div>
          <div className="px-3 pb-3">
          {v.personal_unavailable && <p role="status" className="my-2 text-caption text-warn">个人台账暂未读到。仍可查看昨日梯队、大票和成交额样本。</p>}

          <div hidden={pool !== "holdings"} className="pt-2"><h3 className="sr-only">持仓</h3>
            {!v.personal_unavailable && <StockTable label="持仓" rows={v.holdings} cols={[NAME, PRICE, PCT, PNL]} empty="还没有 A 股持仓（B 股、港美股不在这里盯）。" />}
          </div>
          <div hidden={pool !== "watchlist"} className="pt-2"><h3 className="sr-only">自选</h3>
            {!v.personal_unavailable && (v.watchlist.length ? <StockTable label="自选" rows={v.watchlist} cols={[NAME, PRICE, PCT, AMOUNT]} empty="自选里还没有 A 股。" />
              : <EmptyWatchlist onPublic={()=>setPool("ladder")} onRefresh={onRetry}/>)}
            {v.personal_unavailable && <button type="button" onClick={() => setPool("ladder")} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">查看公共样本 · 昨日梯队</button>}
          </div>

          <div hidden={pool !== "ladder"} className="pt-2">
            <h3 className="mb-1 text-caption font-medium text-2">{v.ladder ? `昨日梯队（${v.ladder.sample_date} 涨停 ${v.ladder.rows.length} 只，最高 ${v.ladder.highest} 板）` : "昨日梯队"}</h3>
            {!v.ladder ? <p className="text-body text-3">{listGap(v, "昨日梯队", "看「数据」里的说明")}</p> : (
              <>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  {ls && <p className="text-caption text-2">
                    {ls.sample === 0 ? ladderLine(ls, v) : (
                      <>{ladderHead(v)} <b className="num font-medium text-1">{ls.sample}/{ls.total}</b> 只 · 上涨 <Num value={ls.up} digits={0} colorBy="up" flash /> · 下跌 <Num value={ls.down} digits={0} colorBy="down" flash /> · {sealedParts(ls)[0]} <b className={cn("num font-medium", sealedParts(ls)[1] === null ? "text-2" : "text-up")}>{sealedParts(ls)[1] ?? "—"}</b></>
                    )}
                  </p>}
                  <Tabs variant="chip" size="sm" label="梯队按板位筛" value={String(ladderMin)} onChange={k => onLadderMin(Number(k) as LadderFilter)}
                    options={[{ key: "1", label: "全部" }, { key: "2", label: "2板以上" }, { key: "3", label: "3板以上" }]} />
                </div>
                <StockTable label="昨日梯队" rows={ladderRows} cols={[BOARDS, NAME, SECTOR, PRICE, PCT, SEAL]} empty="这个板位以上没有票。" />
              </>
            )}
          </div>

          <div hidden={pool !== "bigcap"} className="space-y-3 pt-2">
            <h3 className="text-caption font-medium text-2">{v.bigcap ? `大票涨幅前十（500 亿以上 ${v.bigcap.total} 只）` : "大票涨幅前十"}</h3>
            {!v.bigcap ? <p className="text-body text-3">{listGap(v, "大票名单")}</p> : (
              <>
                <StockTable label="大票涨幅前十" rows={v.bigcap.top} cols={[NAME, PRICE, PCT, AMOUNT]} empty="大票行情还没取到。" />
                {v.bigcap.bottom.length > 0 && <div className="border-t border-line pt-2">
                  <div className="mb-1 text-micro text-3">跌幅前五</div>
                  <StockTable label="大票跌幅前五" rows={v.bigcap.bottom} cols={[NAME, PRICE, PCT, AMOUNT]} empty="" />
                </div>}
              </>
            )}
            <div className="border-t border-line pt-2">
              <h3 className="mb-1 text-caption font-medium text-2">{v.turnover ? `昨日成交额前十（${v.turnover.date}）` : "昨日成交额前十"}</h3>
              {!v.turnover ? <p className="text-body text-3">{listGap(v, "昨日成交额前十")}</p>
                : <StockTable label="昨日成交额前十" rows={v.turnover.rows} cols={[RANK, NAME, PRICE, PCT, AMOUNT]} empty="没有数据。" />}
            </div>
          </div>
          </div>
        </section>
        {middle && <div className="today-middle min-w-0 space-y-2">{middle}</div>}
        {showFeed && <aside className="watch-events" aria-label="盘中异动"><AlertFeed v={v} threshold={threshold} scope={scope} onThreshold={onThreshold} onScope={onScope} /></aside>}
      </div>
    </div>
  );
}

/** 异动的名单标签里表示「在持仓里」的那个(后端 watch.ts sourcesOf) */
const HOLDING_TAG = "持仓";

/**
 * 给 AI 的页面上下文。🔴 持仓不发给 AI(沿用旧版「个人交易记录不接入任何 AI」):
 * 不列持仓和浮动盈亏;只因为在持仓里才进名单的异动整条不给,其余异动去掉「持仓」标签。
 */
export function liveSummary(raw: WatchView): string {
  const v = sessionView(raw);
  const row = (r: WatchRow) => `${r.name}(${r.code}) ${finite(r.price) === null ? "没取到" : `${r.price} ${signed(r.pct)}${r.today ? "" : "(非今日行情)"}`}`;
  const alerts = v.alerts.flatMap((a) => {
    if (!a.sources.includes(HOLDING_TAG)) return [a];
    const sources = a.sources.filter((s) => s !== HOLDING_TAG);
    return sources.length ? [{ ...a, sources }] : [];
  });
  const out = [`盯盘 · 实时动态,北京时间 ${v.date} ${v.clock},${v.phase_label}${v.detecting ? ",正在判断异动" : ",不判断异动"}。`];
  if (marketShut(v) && v.quote_day) out.push(`今天休市,以下都是 ${v.quote_day} 收盘的读数。`);
  out.push(`异动规则:${v.rules.window_min} 分钟内涨跌 ≥${v.rules.surge_pct}% 记急拉 / 急跌,碰到 / 离开涨停价记封板 / 开板,同一只同一类 ${v.rules.cooldown_min} 分钟不重复。`);
  out.push(alerts.length ? `今天记下的异动(新的在前,最多列 30 条):${alerts.slice(0, 30).map((a) => `${a.ts} ${a.kind} ${a.name}(${a.code}) ${a.msg}${a.sources.length ? ` [${a.sources.join("、")}]` : ""}`).join(";")}` : "今天还没记下异动。");
  out.push("用户的持仓按产品规则不发给 AI,这里不列;只因为在持仓里才盯的异动也不列。");
  if (v.watchlist.length) out.push(`自选:${v.watchlist.map(row).join(";")}`);
  if (v.ladder) {
    const s = ladderStats(v.ladder.rows);
    out.push(`昨日梯队(${v.ladder.sample_date} 涨停 ${s.total} 只,最高 ${v.ladder.highest} 板):${ladderLine(s, v)}。2 板以上:${v.ladder.rows.filter((r) => r.boards >= 2).map((r) => `${r.label} ${row(r)}${r.sector ? ` · ${sectorName(r.sector)}` : ""}${r.at_limit ? " 封住" : ""}`).join(";") || "无"}`);
  }
  if (v.bigcap) out.push(`大票(500 亿以上 ${v.bigcap.total} 只)涨幅前十:${v.bigcap.top.map(row).join(";") || "没取到"}`);
  if (v.turnover) out.push(`昨日成交额前十(${v.turnover.date}):${v.turnover.rows.map(row).join(";")}`);
  if (v.notes.length) out.push(`缺口:${v.notes.join(";")}`);
  return out.join("\n");
}

/** 看板里的行情池一格：和盯盘页同一个组件，只是异动流另占一格、状态行放在别处 */
export function PoolTile({ poll }: { poll: WatchPoll }) {
  const { data, error, live, refresh } = poll;
  const [ladderMin, setLadderMin] = useState<LadderFilter>(1);
  if (!data) return <TileWaiting poll={poll} />;
  return <LiveView v={data} threshold={THRESHOLDS[0]!} scope="all" ladderMin={ladderMin} onThreshold={() => {}} onScope={() => {}} onLadderMin={setLadderMin}
    error={error} paused={!live} onRetry={refresh} hideStatus alerts={false} />;
}

/** 看板里的异动流一格（阈值、范围自己记） */
export function AlertTile({ poll }: { poll: WatchPoll }) {
  const [threshold, setThreshold] = useState(THRESHOLDS[0]!);
  const [scope, setScope] = useState<Scope>("all");
  if (!poll.data) return <TileWaiting poll={poll} />;
  return <AlertFeed v={poll.data} threshold={threshold} scope={scope} onThreshold={setThreshold} onScope={setScope} />;
}

function TileWaiting({ poll }: { poll: WatchPoll }) {
  return !poll.live ? <DataState status="empty" emptyText="页面在后台，先不取行情；切回来就开始取。" />
    : poll.error ? <DataState error={`实时动态这次没取到：${poll.error}。稍后自动重试。`} errorTitle="实时动态没取到" onRetry={poll.refresh} />
    : <DataState loading skeleton="table" rows={6} source="行情池与报价" />;
}
