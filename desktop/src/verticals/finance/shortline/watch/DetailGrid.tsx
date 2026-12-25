import { ArrowUp, ArrowUpDown, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { replaySupport, useDeckSelection, useWatchData } from "./WatchData";
import type { BoardPanelItem } from "./templates";
import "./detailGrid.css";

/** 内置看板的阅读顺序。每行宽度按比例布局，回放缺失的模块单独列出，不改动用户模板。 */
type Row = [string, ...string[]];
const groups: { title: string; rows: Row[] }[] = [
  { title: "盘中结构", rows: [["liveLadder", "boardFeedback", "breadth"], ["path", "vaneMarket", "alerts"]] },
  { title: "题材跟踪", rows: [["themes"], ["allThemes", "members", "minute", "kline"], ["flow", "themeLadder"]] },
  { title: "强弱对照", rows: [["dragon", "vaneToday", "vane"], ["pool", "ranks"]] },
  { title: "自选监测", rows: [["watchStocks", "themeOverview", "watchThemes"], ["gate", "positions"]] },
  { title: "竞价反馈", rows: [["auction", "auctionTop", "auctionRank"], ["yesterday", "ladderNames", "voice"]] },
  { title: "计划验证", rows: [["plan", "checks", "planLive"], ["slots"], ["close"]] },
];
/**
 * 交易日开盘前，有内容的只有上一交易日的复盘、梯队、风向标和自己的计划、自选，其余面板都在等 09:15 的报价：
 * 这几块单独成一组排到最前，开盘后回到平时的顺序。只调内置看板的阅读顺序，不动用户自己的模版。
 */
const preOpenGroup: { title: string; rows: Row[] } = { title: "盘前准备", rows: [["yesterday", "ladderNames", "vane"], ["plan", "watchStocks", "voice"]] };
const widths: Record<string,number> = {
  liveLadder: 1.37, flow: 1.45, dragon: 1.3, themeOverview: 1.5,
  auction:1.25, auctionTop:.82, gate:.86, minute:.93, kline:.93, members:1.2,
};

export function DetailGrid({ items, label, renderItem, lead }: {
  items: BoardPanelItem[]; label: string; renderItem: (item: BoardPanelItem) => ReactNode;
  /** 排在指标带之后、分组目录之前的内容（盯盘页的资讯条和总览卡）：涨停、炸板、跌停那一排先看 */
  lead?: ReactNode;
}) {
  const data = useWatchData();
  const v = data.poll.data;
  // 盘前首屏由时段说明和上日样本接替空指标带，不触碰用户自定义的网格。
  const preOpen = !data.replay && v?.phase === "pre_open" && v.trading_day === true;
  const deck = useDeckSelection();
  const selected = [deck.selection.theme, deck.selection.stock?.name].filter(Boolean).join(" · ");
  const rail = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const channels = data.replay?.channels.join(",");
  const parts = useMemo(() => {
    const rest = new Set(items);
    const available = items.filter(it => replaySupport(it.panel, data).supported);
    const result = (preOpen ? [preOpenGroup, ...groups] : groups).map(g => ({
      title:g.title,
      rows:g.rows.map(row => row.flatMap(name => available.filter(it => it.panel === name && rest.delete(it)))).filter(row => row.length),
    })).filter(g=>g.rows.length);
    const extra = available.filter(it => rest.has(it) && it.panel !== "band");
    if(extra.length) result.push({ title:"更多读数", rows:extra.map(it=>[it]) });
    const missing = items.filter(it => !available.includes(it) && it.panel !== "band");
    if(missing.length) result.push({title:"未留档", rows:[missing]});
    return result;
  }, [items, channels, data.mode, preOpen]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const sections = [...el.querySelectorAll<HTMLElement>("[data-watch-section]")];
    let pending=0;
    const read = () => {
      pending=0;
      const line=(rail.current?.getBoundingClientRect().bottom ?? 40) + 45;
      let index=0;
      sections.forEach((sec,i) => { if(sec.getBoundingClientRect().top<=line) index=i; });
      // 最后一组可能只有一行，滚到底时它的标题也到不了目录下沿。
      const last = sections.at(-1);
      const bottom = Math.min(window.innerHeight, el.closest("main")?.getBoundingClientRect().bottom ?? Infinity);
      if (last && last.getBoundingClientRect().bottom <= bottom + 2) index = sections.length - 1;
      setActive(index);
    };
    const onScroll = () => { if(!pending) pending=requestAnimationFrame(read); };
    read();
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(pending);
    };
  },[parts]);
  // 只平移目录，避免 scrollIntoView 意外带动正文。
  useEffect(() => {
    const current = rail.current?.querySelector<HTMLElement>('[aria-current="location"]');
    const nav = current?.parentElement;
    if (!current || !nav || nav.scrollWidth <= nav.clientWidth) return;
    const offset = current.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    nav.scrollLeft += offset - (nav.clientWidth - current.offsetWidth) / 2;
  }, [active, selected, parts]);
  const jump = (i:number) => {
    const node = root.current?.querySelector<HTMLElement>('[data-watch-section="'+i+'"]');
    node?.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  };
  const card = (item:BoardPanelItem) =>
    <div key={item.i} className="watch-grid-item" data-item={item.i} data-detail={item.panel}
      style={{"--weight":widths[item.panel] ?? 1} as CSSProperties}>{renderItem(item)}</div>;
  const band = items.find(it=>it.panel==="band");
  return <div className="watch-grid wd-detail" role="group" aria-label={label} ref={root} data-preopen={preOpen || undefined}>
    {band && !preOpen && card(band)}
    {lead && <div className="wd-lead">{lead}</div>}
    <nav className="watch-detail-nav" aria-label="盯盘明细" data-capture-skip ref={rail}>
      <ArrowUpDown size={14} aria-hidden />
      <div className="wd-section-links">{parts.map((g,i)=><button key={g.title} type="button" onClick={()=>jump(i)} aria-current={active===i?"location":undefined}>{g.title}</button>)}</div>
      {selected && <button type="button" className="wd-reset" aria-label={"清除本页联动 "+selected} title={selected} onClick={deck.clear}><span>{selected}</span><X size={13}/></button>}
      <button type="button" aria-label="返回首屏" title="返回首屏" className="wd-return" onClick={()=>root.current?.closest(".watch-shell")?.scrollIntoView({block:"start"})}><ArrowUp size={15}/></button>
    </nav>
    {parts.map((g,i)=><section key={g.title} aria-label={g.title} data-watch-section={i} className="wd-section">
      {g.rows.map(row=><div key={row[0]!.i} className="wd-row" data-row={g.title==="未留档"?"unavailable":row[0]!.panel}>{row.map(card)}</div>)}
    </section>)}
  </div>;
}
