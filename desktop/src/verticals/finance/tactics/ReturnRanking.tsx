import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { SortTh } from "@/components/ui/SortTh";
import { Tabs } from "@/components/ui/Tabs";
import { fmtNum, fmtPct, toneOf } from "@/lib/tactics";
import { nextSort, sortRows, type SortDir, type SortState } from "@/lib/tableSort";
import { formatPoints, type ReturnTrade } from "./returnPath";
import "./returnRanking.css";

type View = "trades" | "stock" | "theme";
type Props = {
  hide?: boolean;
  trades: ReturnTrade[];
  asOf: string;
  onDate: (date: string, stockCode: string) => void;
  filterCode: string | null;
  onCode: (code: string | null) => void;
};
const PAGE_SIZE = 10;
const themeOf = (trade: ReturnTrade) => trade.theme?.trim() || "未归类";

type Contribution = {
  id: string;
  name: string;
  count: number;
  open: number;
  wins: number;
  losses: number;
  positive: number;
  negative: number;
  contribution_pp: number;
};
type Row = ReturnTrade | Contribution;

// 一笔交易只归入一个题材。相同代码按交易合并，净值贡献可加，逐笔收益率不可加。
function contributions(trades: ReturnTrade[], by: "stock" | "theme") {
  const groups = new Map<string, Contribution>();
  for (const trade of trades) {
    const id = by === "stock" ? trade.code : themeOf(trade);
    const group = groups.get(id) ?? {
      id, name: by === "stock" ? trade.name : id,
      count: 0, open: 0, wins: 0, losses: 0, positive: 0, negative: 0, contribution_pp: 0,
    };
    group.count++;
    if (!trade.sell_date) group.open++;
    if (trade.return_pct > 0) group.wins++;
    if (trade.return_pct < 0) group.losses++;
    group.positive += Math.max(0, trade.contribution_pp);
    group.negative += Math.min(0, trade.contribution_pp);
    group.contribution_pp += trade.contribution_pp;
    groups.set(id, group);
  }
  return [...groups.values()];
}

// 开盘、收盘是成交时点，不能与盘中 HH:mm 一起按中文拼音排。
function tradeTime(date: string, time: string | null) {
  const hhmm = time === "收盘" ? 2400 : !time || time === "开盘" ? 0 : Number(time.replace(":", ""));
  return Number(date.replaceAll("-", "")) * 10000 + hhmm;
}

function sortValue(row: Row, key: string) {
  if (key === "net") return row.contribution_pp;
  if ("code" in row) {
    if (key === "buy") return tradeTime(row.buy_date, row.buy_time);
    if (key === "sell") return row.sell_date && tradeTime(row.sell_date, row.sell_time);
    if (key === "weight") return row.weight_pct;
    return row.return_pct;
  }
  if (key === "count") return row.count;
  if (key === "open") return row.open;
  if (key === "positive") return row.positive;
  return row.negative;
}

function NetPoints({ points, scale }: { points: number; scale: number }) {
  const width = scale ? Math.abs(points) * 50 / scale : 0;
  return <td className="trr-points" data-label="贡献（百分点）">
    <div className={toneOf(points)}>
      <span aria-hidden className="trr-bar">
        <i style={{ width: `${width}%`, left: `${points < 0 ? 50 - width : 50}%` }} />
      </span>
      <strong>{formatPoints(points)}</strong>
    </div>
  </td>;
}

function TradeDate({ trade, side, asOf, onDate, hide }: Pick<Props, "asOf" | "onDate" | "hide"> & {
  trade: ReturnTrade; side: "buy" | "sell";
}) {
  const entry = side === "buy";
  const date = entry ? trade.buy_date : trade.sell_date ?? asOf;
  const time = entry ? trade.buy_time : trade.sell_time;
  const price = entry ? trade.buy_price : trade.sell_price;
  const held = !entry && !trade.sell_date;
  const label = entry ? "买入" : held ? "期末" : "卖出";
  const title = `${hide ? "查看当日明细" : "定位曲线至"} ${trade.name} ${label}日 ${date}`;
  return <td className="trr-date" data-label={label}>
    <button type="button" title={title} aria-label={title} onClick={() => onDate(date, trade.code)}>
      {date}{time && <span> {time}</span>}
    </button>
    <div>{held ? <span className="text-2">期末持有</span> : <>
      <b>{fmtNum(price)}</b>
      {!entry && trade.exit_reason && <span title={trade.exit_reason}>{trade.exit_reason}</span>}
    </>}</div>
  </td>;
}

export function ReturnRanking(props: Props) {
  const [view, setView] = useState<View>("trades");
  const [theme, setTheme] = useState<string | null>(null);
  // 从上方当日持仓进入时，始终显示该股的完整交易，重置局部搜索、排序与页码。
  const active = props.filterCode ? "trades" : view;
  const topic = props.filterCode ? null : theme;
  function show(next: View, nextTheme: string | null = null, code: string | null = null) {
    setView(next);
    setTheme(nextTheme);
    if (code !== props.filterCode) props.onCode(code);
  }
  return <section className="tc-return-ranking" aria-label="区间交易及收益贡献">
    <div className="trr-heading">
      <Tabs<View> size="sm" label="交易与贡献" value={active} onChange={tab => show(tab)}
        options={[{ key: "trades", label: "逐笔交易" }, { key: "stock", label: "个股贡献" }, { key: "theme", label: "题材贡献" }]} />
      <span>{active === "trades" ? (props.hide ? "点日期查看当日明细，点股票或题材筛选" : "点日期定位曲线，点股票或题材筛选") : "点名称查看逐笔交易"}</span>
    </div>
    <ReturnRows key={JSON.stringify([active, topic, props.filterCode])} {...props} view={active} topic={topic}
      onTheme={t => show("trades", t)} onCode={code => show("trades", null, code)} />
  </section>;
}

export function ReturnRows({ trades, asOf, onDate, view, filterCode, topic, onCode, onTheme, hide }: Props & {
  view: View; topic: string | null; onTheme: (theme: string) => void;
}) {
  const detail = view === "trades";
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState | null>({ key: detail ? "buy" : "net", dir: "desc" });
  const rows = useMemo<Row[]>(() => {
    if (view !== "trades") return contributions(trades, view);
    if (filterCode) return trades.filter(t => t.code === filterCode);
    if (topic) return trades.filter(t => themeOf(t) === topic);
    return trades;
  }, [view, filterCode, topic, trades]);
  const needle = query.trim().toLowerCase();
  const result = useMemo(() => {
    const matches = needle ? rows.filter(row => {
      const text = "code" in row ? `${row.name} ${row.code} ${themeOf(row)}` : `${row.name} ${row.id}`;
      return text.toLowerCase().includes(needle);
    }) : rows;
    let scale = 0, total = 0, count = 0;
    for (const row of matches) {
      scale = Math.max(scale, Math.abs(row.contribution_pp));
      total += row.contribution_pp;
      count += "code" in row ? 1 : row.count;
    }
    return { data: sortRows(matches, sort, sortValue), scale, total, count };
  }, [rows, needle, sort]);
  const pages = Math.ceil(result.data.length / PAGE_SIZE);
  const index = Math.max(0, Math.min(page, pages - 1));
  const first = index * PAGE_SIZE;
  const selected = filterCode ? [rows[0]?.name, filterCode].filter(Boolean).join(" ") : topic;
  const search = detail ? "搜索股票、代码或题材" : view === "stock" ? "搜索股票或代码" : "搜索题材";
  function onSort(key: string, dir?: SortDir) {
    setPage(0);
    setSort(nextSort(sort, key, dir));
  }
  const header = { sort, onSort };
  return <>
    <div className="trr-tools">
      {selected && <button type="button" className="trr-filter" aria-label={`清除筛选 ${selected}`}
        onClick={() => onCode(null)}><span>{selected}</span><X size={13} aria-hidden /></button>}
      <input className="ts-control" type="search" aria-label={search} placeholder={search} value={query}
        onChange={e => { setPage(0); setQuery(e.target.value); }} />
      <select className="trr-sort ts-control" aria-label="排序" value={sort ? `${sort.key}-${sort.dir}` : ""}
        onChange={e => {
          const [key, dir] = e.target.value.split("-");
          setPage(0);
          setSort(key ? { key, dir: dir === "asc" ? "asc" : "desc" } : null);
        }}>
        <option value="">原始顺序</option>
        <option value="net-desc">贡献最多</option><option value="net-asc">拖累最多</option>
        {detail ? <>
          <option value="buy-desc">最近买入</option><option value="buy-asc">最早买入</option>
          <option value="sell-desc">最近卖出</option><option value="sell-asc">最早卖出</option>
          <option value="return-desc">收益率最高</option><option value="return-asc">收益率最低</option>
          <option value="weight-desc">占比最高</option><option value="weight-asc">占比最低</option>
        </> : <>
          <option value="count-desc">交易最多</option><option value="count-asc">交易最少</option>
          <option value="open-desc">持有最多</option><option value="open-asc">持有最少</option>
          <option value="positive-desc">盈利最多</option><option value="positive-asc">盈利最少</option>
          <option value="negative-asc">亏损最多</option><option value="negative-desc">亏损最少</option>
        </>}
      </select>
      {result.count > 0 && <span className="trr-total" role="status">
        {result.count} 笔 · 合计贡献 <b className={toneOf(result.total)}>{formatPoints(result.total)}</b> 个百分点
      </span>}
      {pages > 1 && <div className="trr-pages">
        <button type="button" aria-label="上一页" disabled={!index} onClick={() => setPage(index - 1)}><ChevronLeft size={15} /></button>
        <span>{index + 1} / {pages}</span>
        <button type="button" aria-label="下一页" disabled={index === pages - 1} onClick={() => setPage(index + 1)}><ChevronRight size={15} /></button>
      </div>}
    </div>
    {!result.count ? <p role="status" className="trr-empty">{needle || selected ? "没有匹配的交易" : "区间内没有成交"}</p> :
      <table className={detail ? "trr-table trr-detail" : "trr-table"} aria-label={detail ? "逐笔交易" : view === "stock" ? "个股贡献" : "题材贡献"}>
        <thead><tr>
          {detail ? <>
            <th>股票 / 题材</th>
            <SortTh {...header} k="buy" label="买入" />
            <SortTh {...header} k="sell" label="卖出 / 期末" />
            <SortTh {...header} k="weight" label="开仓占比" right />
            <SortTh {...header} k="return" label="单笔收益" right />
          </> : <>
            <th>{view === "stock" ? "股票" : "题材"}</th>
            <SortTh {...header} k="count" label="交易笔数" right />
            <th className="text-right">盈 / 平 / 亏</th>
            <SortTh {...header} k="open" label="期末持有" right />
            <SortTh {...header} k="positive" label="盈利贡献" right />
            <SortTh {...header} k="negative" firstDir="asc" label="亏损拖累" right />
          </>}
          <SortTh {...header} k="net" label="净贡献（百分点）" right />
        </tr></thead>
        <tbody>{result.data.slice(first, first + PAGE_SIZE).map((row, i) => "code" in row ?
          <tr key={`${row.code}-${row.event_date}-${i}`} className="trr-trade">
            <td className="trr-name">
              <button type="button" onClick={() => onCode(row.code)} title="查看该股全部交易">
                <b>{row.name}</b> <span>{row.code}</span>
              </button>
              <button type="button" onClick={() => onTheme(themeOf(row))} title={`查看题材 ${themeOf(row)} 的交易`}>
                {themeOf(row)}
              </button>
            </td>
            <TradeDate trade={row} side="buy" asOf={asOf} onDate={onDate} hide={hide} />
            <TradeDate trade={row} side="sell" asOf={asOf} onDate={onDate} hide={hide} />
            <td data-label="开仓占比">{fmtPct(row.weight_pct)}</td>
            <td data-label={row.sell_date ? "单笔收益" : "浮动收益"}>
              <b className={toneOf(row.return_pct)}>{fmtPct(row.return_pct, 2, true)}</b>
              {!row.sell_date && <small>浮动</small>}
            </td>
            <NetPoints points={row.contribution_pp} scale={result.scale} />
          </tr> :
          <tr key={row.id} className="trr-group">
            <td className="trr-name">
              <button type="button" onClick={() => view === "stock" ? onCode(row.id) : onTheme(row.id)} title={`查看 ${row.name} 的逐笔交易`}>
                <b>{row.name}</b>{view === "stock" && <span> {row.id}</span>}
              </button>
            </td>
            <td data-label="交易笔数">{row.count}</td>
            <td data-label="盈 / 平 / 亏"><span className="text-up">{row.wins}</span> / {row.count - row.wins - row.losses} / <span className="text-down">{row.losses}</span></td>
            <td data-label="期末持有">{row.open}</td>
            <td data-label="盈利贡献" className={toneOf(row.positive)}>{formatPoints(row.positive)}</td>
            <td data-label="亏损拖累" className={toneOf(row.negative)}>{formatPoints(row.negative)}</td>
            <NetPoints points={row.contribution_pp} scale={result.scale} />
          </tr>
        )}</tbody>
      </table>}
    {!!result.count && <p className="trr-note">{detail ? "开仓占比 = 买入成本 ÷ 前一日净值。" : "盈利贡献与亏损拖累均以百分点计。"}全部交易的净贡献之和等于区间总收益，含期末浮动盈亏。</p>}
  </>;
}
