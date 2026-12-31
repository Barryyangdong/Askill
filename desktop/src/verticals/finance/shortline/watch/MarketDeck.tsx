import { useMemo, useState, type ReactNode } from "react";
import { Activity, ArrowDownRight, Clock3, ChartColumn, ChartNoAxesCombined, Coins, Flame, Layers, LayoutGrid, Rows3, type LucideIcon } from "lucide-react";
import { StockLink } from "@/components/StockLink";
import { MarketSelection } from "@/components/MarketSelection";
import { hasLadderChange, ladderSession } from "../liveLadder";
import { useDeckSelection, type WatchData } from "./WatchData";
import { sortItems } from "./grid";
import type { BoardPanelItem } from "./templates";
import type { RankRow, ReplayStockRow } from "../watchTypes";
import { reasonRows } from "../watchBoard";
import { sectorName } from "../sectorName";
import "./marketDeck.css";

const tone = (n?: number | null) => n == null || !n ? "text-2" : n > 0 ? "up" : "down";
const ink = (n?: number | null) => "hsl(var(--" + tone(n) + "))";
const signed = (n?: number | null, suffix = "%") => n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + suffix;
const maxAbs = (values: (number | null)[]) => Math.max(.001, ...values.map(v => Math.abs(v ?? 0)));
const pctDesc = (a: { pct: number | null }, b: { pct: number | null }) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity);

function Tile({ title, icon: Icon, to, detail, children, stale }: {
  title: string; icon: LucideIcon; to?: string; detail: ReactNode; children: ReactNode; stale?: boolean;
}) {
  return <section aria-label={title} className="wd-tile">
    <header>
      {to ? <button type="button" title={"查看完整面板 · " + title} onClick={e => {
        const target = e.currentTarget.closest(".watch-capture")?.querySelector<HTMLElement>(`[data-watch-panel="${CSS.escape(to)}"]`);
        if (!target) return;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start" });
      }}><Icon size={15} />{title}<ArrowDownRight size={12} /></button>
        : <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-1"><Icon size={15} className="text-accent" />{title}</h3>}
      <span>{stale ? <strong className="text-warn">上次读数</strong> : detail}</span>
    </header>
    <div className="wd-body">{children}</div>
  </section>;
}

function Meter({ value, max, color = ink(value) }: { value: number | null; max: number; color?: string }) {
  return <span className="wd-meter"><i style={{ width: Math.abs(value ?? 0) * 100 / max + "%", background: color }} /></span>;
}

function Quote({ row }: { row: ReplayStockRow }) {
  return <><StockLink code={row.code} name={row.name} /><b style={{ color: ink(row.pct) }}>{signed(row.pct)}</b></>;
}

function VolumeRows({ rows }: { rows: (ReplayStockRow | RankRow)[] }) {
  return rows.slice(0, 6).map((row, i) => <div className="wd-line" key={row.code}>
    <small>{String(i + 1).padStart(2, "0")}</small>
    <Quote row={row} />
    <span className="wd-tail">{"amount_yuan" in row && row.amount_yuan != null ? (row.amount_yuan / 1e8).toFixed(2) + " 亿" : row.code}</span>
  </div>);
}

// 只读数据源已经裁到当前分钟的公开数据。缺少分钟帧时让原看板的时点快照和缺口说明直接上移。
export function MarketDeck({ data, items = [] }: { data: WatchData; items?: readonly BoardPanelItem[] }) {
  // 速览仍可独立取数。跳转只指向当前版面确实有的面板，同类多张时选阅读顺序最靠前的那张。
  const order = useMemo(() => sortItems(items), [items]);
  const target = (panel: string) => order.find(it => it.panel === panel)?.i;
  const { selection, pickTheme, pickStock, clear } = useDeckSelection();
  const [side, setSide] = useState<"gainers" | "losers" | "speed">("gainers");
  const board = data.board.view;
  const themes = data.themes.view;
  const dist = board?.breadth.data?.dist;
  const frame = data.frame;
  const bins = dist?.bins.map(b => [b.key, b.count] as const) ?? frame?.breadth?.bins ?? [];
  const labels: Record<string, string> = { limit_up: "涨停", up7: "7+", up5: "5~7", up2: "2~5", up0: "0~2", flat: "平", down0: "0~2", down2: "2~5", down5: "5~7", down7: "7+", limit_down: "跌停" };
  const sum = (prefix: string) => bins.reduce((n, [key, count]) => n + (key.startsWith(prefix) || key === "limit_" + prefix ? count : 0), 0);
  const up = sum("up"), flat = sum("flat"), down = sum("down"), total = up + flat + down;
  const peak = maxAbs(bins.map(b => b[1]));
  const industries = (themes?.themes?.data?.level1 ?? []).filter(t => t.pct != null).sort(pctDesc);
  const sectors = industries.length > 12 ? [...industries.slice(0, 6), ...industries.slice(-6)] : industries;
  const secondary = (frame?.themes?.filter(t => t.level === 2) ?? themes?.themes?.data?.level2 ?? []).filter(t => t.pct != null).sort(pctDesc).slice(0, 6);
  const flow = themes?.flow?.data;
  const cash = flow ? [...flow.net_in.slice(0, 3), ...flow.net_out.slice(0, 3)] : [];
  const netPeak = maxAbs(cash.map(row => row.net_yuan));
  const pool = board?.themes.data, limits = reasonRows(pool, 6);
  const unwritten = pool && !pool.lite && !pool.settled ? pool.total_limit_up - pool.reason_covered : 0;
  const ladder = data.poll.data?.ladder;
  const session = ladderSession(data.poll.data);
  const feedback = ladder && session ? ladder.rows.filter(row => hasLadderChange(row, session)).sort(pctDesc) : [];
  const tiers = feedback.slice().sort((a, b) => b.boards - a.boards || pctDesc(a, b)).slice(0, 6);
  const full = board?.ranks.data?.boards.all;
  const ranks = full ?? frame?.ranks;
  const speed = full?.speed;
  const key = side === "speed" && !speed?.length ? "gainers" : side;
  const movers = (key === "speed" ? speed : ranks?.[key])?.slice(0, 6) ?? [];
  const values = key === "speed" ? speed?.slice(0, 6).map(row => row.speed_pct) ?? [] : movers.map(row => row.pct);
  const strength = maxAbs(values);
  // 休市时排名和板块全量扫描可能未留档。直接从同一交易日留存的公开读数补位。
  const volume = board?.breadth.data?.volume;
  const stocks = [...new Map((board?.themes.data?.themes ?? []).flatMap(t => t.stocks.map(r => [r.code, r] as const))).values()];
  const first = stocks.filter(t => t.first_seal && (!frame || t.first_seal.replaceAll(":", "").slice(0, 4) <= frame.t.replace(":", ""))).sort((a, b) => a.first_seal!.localeCompare(b.first_seal!)).slice(0, 6);
  const sample = feedback.length > 12 ? [...feedback.slice(0, 6), ...feedback.slice(-6)] : feedback;
  const levels = [...new Set(stocks.map(t => t.boards))].sort((a, b) => b - a).slice(0, 6);
  const indices = frame?.indices ?? themes?.vane?.data?.market.indices;
  if (!total && !industries.length && !cash.length && !ranks && !tiers.length && !limits.length && !indices?.length) return null;

  const activeTheme = selection.theme;
  const related = new Set(board?.themes.data?.themes.find(t => t.tag === activeTheme)?.stocks.map(s => s.code));
  const topic = (name: string) => ({
    "aria-pressed": activeTheme === name,
    title: name + (activeTheme === name ? " · 清除联动" : " · 联动下方面板"),
    onClick: () => activeTheme === name ? clear() : pickTheme(name),
  });
  return <MarketSelection.Provider value={{
    day: data.replay?.date ?? board?.quote_day ?? undefined,
    stock: selection.stock, theme: activeTheme, topics: new Set(activeTheme ? [activeTheme] : []), related, chooseStock: pickStock, chooseTheme: pickTheme, clear,
  }}><div className="wd-deck">
    {total > 0 && <Tile title="涨跌分布" icon={ChartColumn} to={target("breadth")} detail={<span title="这里按涨跌幅分档数家数，上面那排数的是涨停、跌停名单，两边范围不同，差几只是正常的。柱高是家数，横轴是涨跌幅。">{dist ? "东财分档 " : "分档 "}{total} 家 · %</span>} stale={board?.breadth.stale}>
      <div className="wd-hist">
        <div className="wd-split"><b className="text-up">涨 {up}</b><span>平 {flat}</span><b className="text-down">跌 {down}</b></div>
        <div className="wd-ratio">{[up, flat, down].map((n, i) => <i key={i} style={{ flex: n, background: ink(1 - i) }} />)}</div>
        <div className="wd-plot">{bins.map(([id, count]) => <div key={id} style={{ color: ink(id === "flat" ? 0 : id.includes("up") ? 1 : -1) }}>
          <span>{count}</span><i style={{ height: count * 77 / peak + "%", minHeight: count ? 2 : 0 }} /><small>{labels[id] ?? id}</small>
        </div>)}</div>
      </div>
    </Tile>}
    {!!sectors.length && <Tile title="行业温度" icon={LayoutGrid} to={target("allThemes")} detail={industries.length > 12 ? "一级 · 首尾各 6" : "一级行业"} stale={themes?.themes?.stale}>
      <div className="wd-map">{sectors.map(t => <button type="button" key={t.code} {...topic(t.name)} style={{ backgroundColor: "hsl(var(--" + tone(t.pct) + ") / " + Math.min(.38, .07 + Math.abs(t.pct!) * .105) + ")" }}>
        <span>{t.name}</span><b style={{ color: ink(t.pct) }}>{signed(t.pct)}</b>
      </button>)}</div>
    </Tile>}
    {!sectors.length && !!sample.length && <Tile title="昨板分化" icon={LayoutGrid} to={target("liveLadder")} detail={ladder?.quote_date.slice(5) + " · 涨跌两端"}>
      <div className="wd-map">{sample.map(t => <div key={t.code} style={{ backgroundColor: "hsl(var(--" + tone(t.pct) + ") / " + Math.min(.35, .06 + Math.abs(t.pct!) * .025) + ")" }}>
        <StockLink name={t.name} code={t.code} /><b style={{ color: ink(t.pct) }}>{signed(t.pct)}</b>
      </div>)}</div>
    </Tile>}
    {!!cash.length && <Tile title="资金流向" icon={Coins} to={target("flow")} detail={<span title={frame ? "取自当前快照的资金榜，净流入和净流出各取前三" : flow?.basis}>{frame ? "快照" : flow?.source_label} · 净额 / 亿</span>} stale={themes?.flow?.stale}>
      {cash.map((r, i) => <div className="wd-line" key={r.code + i}>
        <button className="wd-name" type="button" {...topic(r.name)} >{r.name}</button>
        <span className="wd-zero"><i style={{ width: Math.abs(r.net_yuan ?? 0) * 50 / netPeak + "%", background: ink(r.net_yuan), [(r.net_yuan ?? 0) > 0 ? "left" : "right"]: "50%" }} /></span>
        <b style={{ color: ink(r.net_yuan) }}>{signed(r.net_yuan == null ? null : r.net_yuan / 1e8, "")}</b>
      </div>)}
    </Tile>}
    {!!tiers.length && <Tile title="昨板反馈" icon={Layers} to={target("liveLadder")} detail={ladder?.sample_date.slice(5) + " 样本 · " + ladder?.quote_date.slice(5) + " 报价"}>
      {tiers.map(r => <div key={r.code} className="wd-line"><small className="wd-level">{r.boards}板</small>
        <Quote row={r} /><span className="wd-tail" title={sectorName(r.sector)}>{sectorName(r.sector) || r.code}</span>
      </div>)}
    </Tile>}
    {!!limits.length && <Tile title="涨停归因" icon={Flame} to={target("themes")} detail={<span title={pool?.reason_note || "统计当前涨停池内的归因样本，个股可重复归因。"}>涨停池 · 家数 / 最高板</span>} stale={board?.themes.stale}>
      {limits.map(r => <div className="wd-line" key={r.tag}>
        <button className="wd-name" type="button" {...topic(r.tag)} >{r.tag}</button>
        <Meter value={r.limit_up} max={maxAbs(limits.map(t => t.limit_up))} color="hsl(var(--warn))" />
        <b>{r.limit_up}</b><span className="wd-level">{r.highest ? r.highest + "板" : "—"}</span>
      </div>)}
      {limits.length < 6 && unwritten > 0 && <p className="wd-note">另有 {unwritten} 只还没写涨停原因</p>}
    </Tile>}
    {!!secondary.length && <Tile title="题材强度" icon={Activity} to={target("allThemes")} detail="涨幅 / 涨停家数" stale={themes?.themes?.stale}>
      {secondary.map(r => <div className="wd-line" key={r.code}>
        <button className="wd-name" type="button" {...topic(r.name)} >{r.name}</button><Meter value={r.pct} max={maxAbs(secondary.map(t => t.pct))} />
        <b style={{ color: ink(r.pct) }}>{signed(r.pct)}</b><small>{r.limit_up ?? "—"}</small>
      </div>)}
    </Tile>}
    {!!ranks && <Tile title="个股动量" icon={ChartNoAxesCombined} to={target("ranks")} stale={board?.ranks.stale}
      detail={<span className="wd-switch">{(["gainers", "losers", "speed"] as const).map(k => (k !== "speed" || !!speed?.length) && <button key={k} type="button" aria-pressed={key === k} onClick={() => setSide(k)}>
        {k === "speed" ? "涨速" : k === "gainers" ? "涨幅" : "跌幅"}</button>)}</span>}>
      {movers.map((r, i) => <div className="wd-line" key={r.code}>
        <small>{String(i + 1).padStart(2, "0")}</small><StockLink code={r.code} name={r.name} />
        <Meter value={values[i] ?? null} max={strength} /><b style={{ color: ink(values[i]) }}>{signed(values[i])}</b>
      </div>)}
    </Tile>}
    {!!ranks?.amount.length && <Tile title="成交活跃" icon={Rows3} to={target("ranks")} detail={full ? "涨幅 / 成交额" : "涨幅 / 代码"} stale={board?.ranks.stale}>
      <VolumeRows rows={ranks.amount} />
    </Tile>}
    {!secondary.length && !!first.length && <Tile title="首封次序" icon={Clock3} to={target("themes")} detail="归因样本 · 首封 / 开板" stale={board?.themes.stale}>
      {first.map(r => <div className="wd-line" key={r.code}><span className="wd-level">{r.boards}板</span><StockLink code={r.code} name={r.name} />
        <span>{r.first_seal!.replace(/^(\d\d)(\d\d)(\d\d)$/, "$1:$2:$3")}</span><small>{r.broken_times ?? "—"}</small></div>)}
    </Tile>}
    {!ranks && !!levels.length && <Tile title="连板结构" icon={Layers} to={target("themes")} detail={"归因样本 · 去重 " + stocks.length + " 家"} stale={board?.themes.stale}>
      <div className="wd-tiers">{levels.map(k => {
        const group = stocks.filter(r => r.boards === k);
        return <div key={k} title={group.map(r => r.name).join("、")}><strong>{k === 1 ? "首板" : k + " 板"}</strong>
          <span className="wd-dots">{group.map(r => <i key={r.code} title={r.name} />)}</span><b>{group.length} 家</b>
        </div>;
      })}</div>
    </Tile>}
    {!ranks?.amount.length && volume?.amount_yuan != null && <Tile title="成交量能" icon={ChartColumn} to={target("breadth")} detail={board?.breadth.data?.date.slice(5) + " · 亿元"} stale={board?.breadth.stale}>
      <div className="wd-volume">{[[volume.closed ? "当日全天" : "当前成交", volume.amount_yuan],["昨日全天", volume.prev_full_yuan], [volume.closed ? "其中 · 北交所" : "昨日同时估算", volume.closed ? volume.bj_amount_yuan : volume.prev_same_time_yuan]].map(([label, value]) =>
        <div key={label}><div className="wd-split"><span>{label}</span><b>{typeof value === "number" ? (value / 1e8).toFixed(2) : "—"}</b></div>
          <Meter value={typeof value === "number" ? value : null} max={maxAbs([volume.amount_yuan, volume.prev_full_yuan, volume.prev_same_time_yuan])} color="hsl(var(--accent))" /></div>
      )}</div>
    </Tile>}
    {!!indices?.length && (!tiers.length || !limits.length || !cash.length || !total) &&
      <Tile title="指数强弱" icon={Activity} to={target("vaneMarket")} detail="点位 / 涨幅">
        {indices.slice(0, 6).map(r => <div className="wd-line" key={r.symbol}><span>{r.name}</span><Meter value={r.pct} max={maxAbs(indices.map(t => t.pct))} /><span>{r.price ?? "—"}</span><b style={{ color: ink(r.pct) }}>{signed(r.pct)}</b></div>)}
      </Tile>}
  </div></MarketSelection.Provider>;
}
