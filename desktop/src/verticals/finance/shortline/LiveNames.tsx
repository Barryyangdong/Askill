/**
 * 盯盘指标带的一格，今日速览的读数格也用这份名单。炸板、跌停、最高板点一下，贴着格子弹出：家数后面到底是哪几只、昨天几板、集中在哪些行业。
 * 名单和家数是后台同一次取到的，对得上；点开那一刻的名单先定住，看着、挨个点股票时不会自己换行，关掉再点就是新的。
 */
import { useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ChevronRight } from "lucide-react";

import { StockLink } from "@/components/StockLink";
import { Floating } from "@/components/ui/Floating";
import { Num } from "@/components/ui/Num";
import { nameNote, namesSummary } from "./nameLists";
import { sectorName } from "./sectorName";
import type { LiveNameKind, LiveNames } from "./watchTypes";
import "./nameLists.css";

const TITLE: Record<LiveNameKind, string> = { broken: "炸板", limit_down: "跌停", consec: "连板" };

export function LiveNamesList({ kind, names, at }: { kind: LiveNameKind; names: LiveNames; at: string | null }) {
  const sum = namesSummary(kind, names);
  return <>
    <div className="live-names-head"><b>{TITLE[kind]} {names.total} 只</b>{at && <span className="num">{at} 的名单</span>}</div>
    {sum && <p className="live-names-sum">{sum}</p>}
    <ul className="live-names-list">
      {names.rows.map(r => <li key={r.code}>
        <span className="live-names-who"><StockLink code={r.code} name={r.name} meta={kind === "consec" && r.boards ? { boards: r.boards } : undefined} /><i>{nameNote(kind, r)}</i></span>
        <span className="live-names-sector">{sectorName(r.sector)}</span>
        <Num value={r.ret} unit="%" signed colorBy="sign" />
      </li>)}
    </ul>
    {names.total > names.rows.length && <p className="live-names-more">共 {names.total} 只，这里列前 {names.rows.length} 只</p>}
  </>;
}

/**
 * 能点开名单的标题：盖住整格的按钮，名单贴着这一格（anchor）弹出。格子自己要有 data-names（定位、悬停、点开时的底色都靠它，样式在 todayDesk.css）。
 */
export function NamesTitle({ label, kind, names, at, anchor }: { label: string; kind: LiveNameKind; names: LiveNames; at: string | null; anchor: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState<{ names: LiveNames; at: string | null } | null>(null);
  // 窄屏上个股抽屉铺满整屏：名单让开，不盖在抽屉上面；宽屏留着，好挨个点。
  // 股票名自己拦了冒泡，只能在捕获阶段接；要等这一下点完再收，不然股票名先被卸掉，抽屉打不开
  const pick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-stock-link]") && window.matchMedia("(max-width: 900px)").matches) window.setTimeout(() => setOpen(null));
  };
  return <>
    <button type="button" className="band-names-btn" aria-label={`${label}，看是哪几只`} aria-haspopup="dialog" aria-expanded={Boolean(open)}
      onClick={() => setOpen(now => (now ? null : { names, at }))}>{label}<ChevronRight aria-hidden="true" /></button>
    {open && <Floating anchor={anchor} align="start" role="dialog" aria-label={`${TITLE[kind]}名单`} className="floating live-names" onDismiss={() => setOpen(null)} onClickCapture={pick}>
      <LiveNamesList kind={kind} names={open.names} at={open.at} />
    </Floating>}
  </>;
}

export function BandCell({ label, value, sub, kind, names, at = null }: {
  label: string; value: ReactNode; sub?: ReactNode;
  /** 给了 kind 又有名单才能点 */
  kind?: LiveNameKind; names?: LiveNames | null; at?: string | null;
}) {
  const cell = useRef<HTMLDivElement>(null);
  const can = kind && names?.rows.length;
  return (
    <div ref={cell} className="metric-strip-cell" data-names={can ? "" : undefined}>
      <p className="truncate text-micro text-2">{can ? <NamesTitle label={label} kind={kind} names={names} at={at} anchor={cell} /> : label}</p>
      <p className="mt-1 truncate text-metric font-semibold leading-tight text-1">{value}</p>
      {sub && <p className="mt-0.5 truncate text-caption text-3">{sub}</p>}
    </div>
  );
}
