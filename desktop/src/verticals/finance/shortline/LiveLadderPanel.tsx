/**
 * 实时连板天梯图：昨日梯队按「晋级几板」分赛道（高板在左），纵轴是此刻涨跌幅（+10% 到 -10%，2% 一格），
 * 每只票一个小标签按涨跌幅浮动；已封板的在顶部一栏，跌停的在底部一栏；缺价的不画，只在表头计数。
 * 布局（分赛道、定高度、错开、折叠）在 liveLadder.ts；这里只管画。点标签打开全站个股抽屉（StockLink）。
 * 标签只用 1px 描边和文字色分涨跌，不铺底色。
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { StockLink } from "@/components/StockLink";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { cn } from "@/lib/utils";
import { BoardTip } from "./watchBoardBits";
import { LADDER_AXIS_PX, LADDER_TICKS, fitLiveLadder, ladderTickLabels, ladderY, liveLadderLayout, type LadderItem, type LadderLane, type LiveLadderLayout } from "./liveLadder";
import type { WatchView } from "./watchTypes";

/** 还没量到容器时（首屏、服务端渲染）先按这个宽度和图高排 */
const DEFAULT_BOX = { width: 1000, plot: 320 };
/** 封板 / 跌停栏每条赛道先列几行，多的收进「另有 N 只」 */
const ZONE_ROWS = 3;

const signedPct = (pct: number) => `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`;
/** 图上标签里的涨跌幅：一位小数、不带百分号（刻度已经写了单位），省出位置给名称 */
const shortPct = (pct: number) => `${pct > 0 ? "+" : ""}${pct.toFixed(1)}`;
const toneOf = (pct: number) => (pct > 0 ? "up" : pct < 0 ? "down" : "flat");

export function ladderCaliber(layout: LiveLadderLayout | null, v: WatchView | null): string {
  const now = layout?.sealedBy === "field" ? "这一刻的已封板取自后端按涨停价的判断。"
    : layout?.sealedBy === "inferred" ? `这一刻（${v?.phase_label ?? "当前时段"}）后端不判封板，已封板是按涨跌停幅度推算的。`
    : layout?.sealedBy === "mixed" ? "这一刻部分票后端没给封板判断，那几只是按涨跌停幅度推算的。" : "";
  return "昨日涨停股按昨日板位分赛道：昨日 N 板的在「晋级 N+1 板」，最高几档并成一条；高度是此刻涨跌幅，跟着行情刷新。"
    + "已封板：连续竞价和收盘后用后端按涨停价判的结果；集合竞价、午休等后端不判的时段按涨跌停幅度和现价推算。"
    + "跌停没有现成字段，一律推算。推算用的幅度：主板 10%、创业板和科创板 20%、北交所 30%（主板 ST 在 2026-07-06 之前 5%）；"
    + "新股上市头几天不设涨跌幅等特殊情形可能不准。" + now
    + "超出 ±10% 的贴在刻度顶部或底部并标真实涨幅。没有今天报价的票不画，记在「缺价」，不当成 0%。"
    + "同高度放不下的收成「另有 N 只」，翻绿多的收成「另有 N 只翻绿」，都能点开。客观读数，不是买卖建议。";
}

function Tag({ item, showBoards }: { item: LadderItem; showBoards: boolean }) {
  return <>
    {item.tag && <sup className="live-ladder-tag" title={item.tag === "创" ? "创业板" : item.tag === "科" ? "科创板" : "北交所"}>{item.tag}</sup>}
    {showBoards && <span className="num text-micro text-3">{item.boards}板</span>}
  </>;
}

function ZoneChip({ item, lane, tone }: { item: LadderItem; lane: LadderLane; tone: "up" | "down" }) {
  return <li className="live-ladder-chip" data-tone={tone} data-zone="true">
    <StockLink code={item.code} name={item.name} meta={{ boards: item.boards }} className="live-ladder-name" />
    <Tag item={item} showBoards={lane.merged} />
  </li>;
}

function Zone({ lane, items, tone, label, onMore }: { lane: LadderLane; items: LadderItem[]; tone: "up" | "down"; label: string; onMore: () => void }) {
  const room = lane.cols * ZONE_ROWS;
  const shown = items.length > room ? items.slice(0, room - 1) : items;
  const rest = items.length - shown.length;
  return <ul className="live-ladder-zone" aria-label={`${lane.title} ${label}`}>
    {shown.map(it => <ZoneChip key={it.code} item={it} lane={lane} tone={tone} />)}
    {rest > 0 && <li><button type="button" className="live-ladder-more-btn" onClick={onMore}>另有 <span className="num">{rest}</span> 只</button></li>}
  </ul>;
}

function LaneDetail({ lane, onClose }: { lane: LadderLane; onClose: () => void }) {
  const groups: [string, LadderItem[]][] = [
    ["已封板", lane.sealed], ["未封板", [...lane.chips, ...lane.more.flatMap(m => m.items), ...lane.greens].sort((a, b) => b.pct - a.pct)], ["跌停", lane.down],
  ];
  return <div className="live-ladder-detail" role="region" aria-label={`${lane.title}全部个股`}>
    <div className="flex items-center gap-2">
      <span className="text-caption font-medium text-1">{lane.title}</span>
      <span className="num text-caption text-3">{lane.from} · {lane.total} 只{lane.missing ? ` · 缺价 ${lane.missing} 只` : ""}</span>
      <button type="button" onClick={onClose} aria-label="收起" className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-2 hover:bg-layer hover:text-1"><X size={14} strokeWidth={1.75} /></button>
    </div>
    {groups.filter(([, items]) => items.length).map(([name, items]) => <div key={name} className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="w-12 shrink-0 text-micro text-3">{name} <span className="num">{items.length}</span></span>
      {items.map(it => <span key={it.code} className="inline-flex items-baseline gap-1 text-caption">
        <StockLink code={it.code} name={it.name} meta={{ boards: it.boards }} className="live-ladder-name" />
        <Tag item={it} showBoards={lane.merged} />
        <span className={cn("num text-micro", it.pct > 0 ? "text-up" : it.pct < 0 ? "text-down" : "text-3")}>{signedPct(it.pct)}</span>
      </span>)}
    </div>)}
  </div>;
}

/**
 * 图本身（数据当 props 传进来，测试直接渲染它）。各赛道的宽度、列数按容器实际宽度分，防重叠间隔按图区实际高度算
 * （ResizeObserver 量；box 是量到之前的初值，测试里用它指定宽高）。
 */
export function LiveLadderChart({ v, initialExpanded = [], box: initialBox = DEFAULT_BOX }: { v: WatchView; initialExpanded?: string[]; box?: { width: number; plot: number } }) {
  const [expanded, setExpanded] = useState<string[]>(initialExpanded);
  const [detail, setDetail] = useState<string | null>(null);
  const [box, setBox] = useState(initialBox);
  const wrapRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrap = wrapRef.current, axis = axisRef.current;
    if (!wrap || !axis) return;
    const read = () => {
      const width = wrap.clientWidth, plot = axis.clientHeight;
      if (width > 0 && plot > 0) setBox(prev => prev.width === width && prev.plot === plot ? prev : { width, plot });
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(wrap);
    observer.observe(axis);
    return () => observer.disconnect();
  }, []);
  const rows = v.ladder?.rows;
  const fit = useMemo(() => rows ? fitLiveLadder(rows, { date: v.date, expanded, width: box.width, plotHeight: box.plot }) : null, [rows, v.date, expanded, box]);
  if (!fit) return null;
  const { layout, sizes } = fit;
  const { lanes } = layout;
  const gutterPx = (lane: LadderLane) => sizes[lanes.indexOf(lane)]?.gutter ?? 0;
  // 面板窄、赛道被压窄时：标签里不写涨幅（高度就是涨幅，悬停有全文），把宽度让给名称，四个字的名称写得全
  const compact = (lane: LadderLane) => sizes[lanes.indexOf(lane)]?.compact === true;
  const sealedLabel = layout.sealedBy === "field" ? "已封板" : "涨停价";
  const columns = `${LADDER_AXIS_PX}px ${sizes.map(s => `${s.width}px`).join(" ")}`;
  const anySealed = layout.sealed > 0, anyDown = layout.down > 0;
  const opened = lanes.find(l => l.key === detail);
  const toggleGreen = (key: string) => setExpanded(list => list.includes(key) ? list.filter(k => k !== key) : [...list, key]);
  return (
    <div className="live-ladder-wrap" ref={wrapRef}>
      <div className="live-ladder" role="group" aria-label="实时连板天梯" style={{ gridTemplateColumns: columns }}>
        <div className="live-ladder-corner" style={{ gridColumn: 1, gridRow: 1 }} />
        {lanes.map((l, i) => <div key={l.key} className="live-ladder-head" style={{ gridColumn: i + 2, gridRow: 1 }}>
          <p className="truncate text-caption font-semibold text-1">{l.title}</p>
          <p className="num text-micro text-3">
            {l.from} · {l.total} 只 · {sealedLabel} <span className={l.sealed.length ? "text-up" : undefined}>{l.sealed.length}</span>
            {l.missing > 0 && <span className="text-warn"> · 缺价 {l.missing} 只</span>}
          </p>
        </div>)}

        {anySealed && <>
          <div className="live-ladder-side" style={{ gridColumn: 1, gridRow: 2 }}>{layout.sealedBy === "field" ? "封板" : "涨停"}</div>
          {lanes.map((l, i) => <div key={l.key} className="live-ladder-cell" data-compact={compact(l) ? "true" : undefined} data-zone="sealed" style={{ gridColumn: i + 2, gridRow: 2 }}>
            <Zone lane={l} items={l.sealed} tone="up" label={sealedLabel} onMore={() => setDetail(l.key)} />
          </div>)}
        </>}

        <div className="live-ladder-axis" ref={axisRef} style={{ gridColumn: 1, gridRow: 3 }} aria-hidden="true">
          <div className="live-ladder-plot-in">
            {ladderTickLabels(box.plot).map(t => <span key={t} className="num" style={{ top: `${ladderY(t) * 100}%` }}>{t > 0 ? `+${t}` : t}%</span>)}
          </div>
        </div>
        {lanes.map((l, i) => <div key={l.key} className="live-ladder-plot" style={{ gridColumn: i + 2, gridRow: 3 }}>
          <div className="live-ladder-plot-in">
            {LADDER_TICKS.map(t => <i key={t} className="live-ladder-grid" data-zero={t === 0 ? "true" : undefined} style={{ top: `${ladderY(t) * 100}%` }} aria-hidden="true" />)}
            {l.chips.map(c => <span key={c.code} className="live-ladder-chip" data-tone={toneOf(c.pct)} data-compact={compact(l) ? "true" : undefined}
              title={`${c.name} ${c.code} ${signedPct(c.pct)}${c.clamped ? "（超出刻度，贴在边上）" : ""}`}
              style={{ top: `${c.y * 100}%`, left: `calc((100% - ${gutterPx(l)}px) * ${c.col} / ${l.cols})`, width: `calc((100% - ${gutterPx(l)}px) / ${l.cols} - 4px)` }}>
              <StockLink code={c.code} name={c.name} meta={{ boards: c.boards }} className="live-ladder-name" />
              <Tag item={c} showBoards={l.merged} />
              {!compact(l) && <span className="live-ladder-pct num">{shortPct(c.pct)}</span>}
            </span>)}
            {l.more.map(m => <button key={m.y} type="button" className="live-ladder-more" aria-label={`另有 ${m.items.length} 只，展开${l.title}`} style={{ top: `${m.y * 100}%` }} onClick={() => setDetail(l.key)}
              title={`同一高度放不下：${m.items.map(it => `${it.name} ${signedPct(it.pct)}`).join("、")}`}>+<span className="num">{m.items.length}</span></button>)}
          </div>
        </div>)}

        <div className="live-ladder-side" style={{ gridColumn: 1, gridRow: 4 }}>{anyDown ? "跌停" : ""}</div>
        {lanes.map((l, i) => {
          const open = expanded.includes(l.key);
          return <div key={l.key} className="live-ladder-cell" data-compact={compact(l) ? "true" : undefined} data-zone="down" style={{ gridColumn: i + 2, gridRow: 4 }}>
            {(l.greens.length > 0 || open) && <button type="button" className="live-ladder-more-btn" aria-expanded={open} onClick={() => toggleGreen(l.key)}>
              {open ? "收起翻绿" : <>另有 <span className="num">{l.greens.length}</span> 只翻绿</>}
            </button>}
            {l.down.length > 0 && <Zone lane={l} items={l.down} tone="down" label="跌停" onMore={() => setDetail(l.key)} />}
          </div>;
        })}
      </div>
      {opened && <LaneDetail lane={opened} onClose={() => setDetail(null)} />}
    </div>
  );
}

/** 面板：标题行写总数（已封板 / 跌停 / 缺价），ⓘ 里是口径 */
export function LiveLadder({ v }: { v: WatchView | null }) {
  const rows = v?.ladder?.rows;
  const layout = useMemo(() => v && rows ? liveLadderLayout(rows, { date: v.date }) : null, [v, rows]);
  const title = "实时连板天梯";
  const tip = <BoardTip label={title + "的口径"}>{ladderCaliber(layout, v)}</BoardTip>;
  if (!v) return <Panel title={title}><DataState loading skeleton="chart" /></Panel>;
  if (!v.ladder || !layout) return <Panel title={title} actions={tip}><DataState status="empty" emptyText="昨日梯队这次没取到。" /></Panel>;
  const sealedLabel = layout.sealedBy === "field" ? "已封板" : "涨停价";
  return (
    <Panel title={title} dense actions={tip} className="live-ladder-panel"
      meta={<span className="num">{v.ladder.sample_date} 涨停 {layout.total} 只
        {layout.priced > 0 && <> · {sealedLabel} {layout.sealed}{layout.sealedBy !== "field" && "（推算）"} · 跌停 {layout.down}</>}
        {layout.missing > 0 && <span className="text-warn"> · 缺价 {layout.missing} 只</span>}</span>}>
      {layout.priced === 0
        ? <p className="p-3 text-body text-3">今天还没取到这 {layout.total} 只的行情；有了今天的报价就按涨跌幅画上来。</p>
        : <LiveLadderChart v={v} />}
    </Panel>
  );
}
