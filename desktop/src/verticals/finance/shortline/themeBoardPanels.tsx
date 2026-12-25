/**
 * 题材页面板里信息流和看板共用的几块：格局条、题材强度、题材读数条、梯队、驱动线索。
 * 轮动矩阵、成分股、走势对照、消息、预期与实测直接用原组件（ThemeRotationSection / ThemeMembers / ThemePriceChart / ThemeNews / ThemeExpectations）。
 */
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { cn } from "@/lib/utils";
import { InfoTip } from "../review/blocks/InfoTip";
import { LANDSCAPE_RULE, percent, sealClock, shortStatus, type Landscape, type StrengthRow } from "./themeReadings";
import { LINE_RULE, type LineRow } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import { hhmm } from "./format";
import type { MemberSample, ThemeDesk } from "./themeDeskData";

type Variant = "feed" | "board";
const RULE = <>
  <span className="block">按固定规则拼出来的，不是判断。{LANDSCAPE_RULE}缺数的段不写。</span>
  <span className="mt-1 block">{LINE_RULE}</span>
</>;
/** 格局条里「其次」「退下」各列几条（手机上四条，见样式），前面写共几条，全部的在矩阵里 */
const SHOWN = 6;

/**
 * 页头格局条。信息流：第一行主线（几只、占多少、昨天几只、状态、最高标是谁），第二行其次和退下的线，名字都能点；
 * 看板：一句话加几个大读数。
 */
export function LandscapeBand({ readout, loading, variant = "feed", day, settled, selected, onSelect }: {
  readout: Landscape; loading: boolean; variant?: Variant;
  /** 当天的涨停池定稿了没有；false 时写明只数还会变 */
  settled?: boolean;
  /** 复盘日（写在这一条最前面） */
  day?: string; selected?: string; onSelect?: (tag: string) => void;
}) {
  const { main, rest, gone } = readout;
  if (!readout.sentence) return (
    <section className="tb-landscape" data-variant={variant} aria-label="题材格局">
      <p className="tb-landscape-sentence">{loading
        ? <span className="skeleton inline-block h-3 w-72 max-w-full align-middle" aria-label="题材格局还在取" />
        : <span className="text-3">题材格局没取到：当天的连板天梯或涨停原因还没有数据。</span>}</p>
    </section>
  );
  const unsettled = <span className="text-warn" title="涨停池 17:00 定稿，涨停原因收盘后陆续补齐">未定稿，17:00 前只数还会变</span>;
  if (variant === "board") return (
    <section className="tb-landscape" data-variant="board" aria-label="题材格局">
      <div className="tb-landscape-text">
        <span className="tb-landscape-label">题材格局{settled === false && <> · {unsettled}</>}</span>
        <p className="tb-landscape-sentence"><span className="num">{readout.sentence}</span><InfoTip label="题材格局怎么算">{RULE}</InfoTip></p>
      </div>
      <dl className="tb-landscape-stats">
        {readout.stats.map(s => <div key={s.label} title={s.title}>
          <dt>{s.label}</dt><dd className={cn("num", s.tone === "up" ? "text-up" : s.tone === "down" ? "text-down" : "text-1")}>{s.text}</dd>
        </div>)}
      </dl>
    </section>
  );
  const lead = main?.leaders[0];
  const pick = (r: LineRow, count: ReactNode, title: string) => (
    <button type="button" key={r.tag} className="tb-line" aria-pressed={r.tag === selected} onClick={() => onSelect?.(r.tag)} title={title}>
      <span className="truncate">{r.tag}</span>{count}
    </button>
  );
  const more = (label: string, items: LineRow[], draw: (r: LineRow) => ReactNode) => <div role="group" aria-label={label}>
    <span className="tb-landscape-label num">{label} {items.length} 条</span>
    <span>{items.slice(0, SHOWN).map(draw)}</span>
  </div>;
  return (
    <section className="tb-landscape" data-variant="feed" aria-label="题材格局">
      <div className="tb-lead">
        <span className="tb-landscape-label num">{day ? `${day.slice(5)} ` : ""}主线</span>
        {main ? <>
          <button type="button" className="tb-lead-name" aria-pressed={main.tag === selected} onClick={() => onSelect?.(main.tag)} title={`看「${main.tag}」的梯队`}>{main.tag}<ChevronRight size={16} aria-hidden /></button>
          <strong className="num text-up">{main.today} 只</strong>
          <span className="tb-lead-note num">{[main.share != null ? `占当天涨停 ${percent(main.share)}` : "", main.prev != null ? `昨天 ${main.prev} 只` : "", shortStatus(main.status)].filter(Boolean).join(" · ")}</span>
          {lead && <span className="tb-lead-note num">{lead.boards > 1 ? `最高 ${lead.boards} 板` : "最早封板"}{" "}
            <StockLink code={lead.code} name={lead.name} className="stock-name text-1" meta={{ boards: lead.boards, themes: [main.tag], date: day }} />
            {sealClock(lead.first) && <> {sealClock(lead.first)} 首封</>}</span>}
        </> : <span className="tb-landscape-sentence num">{readout.sentence.split("；")[0]!.replace(/。$/, "")}</span>}
        <InfoTip label="主线怎么定">{RULE}</InfoTip>
        {settled === false && <span className="tb-lead-note">{unsettled}</span>}
      </div>
      {(rest.length > 0 || gone.length > 0) && <div className="tb-rest">
        {rest.length > 0 && more(main ? "其次" : "2 只以上", rest, r => pick(r, <span className="num text-up">{r.today}</span>, `${r.tag} ${r.today} 只 · ${shortStatus(r.status)}`))}
        {gone.length > 0 && more("退下", gone, r => pick(r, <span className="num text-down">{r.prev}→{r.today}</span>, `${r.tag} 昨天 ${r.prev} 只，今天${r.today ? `只剩 ${r.today} 只` : "一只都没有"}`))}
      </div>}
    </section>
  );
}

/** 题材强度：当日涨停只数前几条线，条长按第一名归一；点一行切到那条线 */
export function StrengthBars({ rows, selected, onSelect, loading }: { rows: StrengthRow[]; selected?: string; onSelect?: (tag: string) => void; loading: boolean }) {
  if (!rows.length) return <p className="p-3 text-body text-3">{loading ? "正在读取当日题材…" : "当日没有可聚合的题材。"}</p>;
  const max = Math.max(1, ...rows.map(r => r.count));
  return (
    <ol className="tb-strength" aria-label="题材强度">
      {rows.map(r => (
        <li key={r.tag}>
          <button type="button" aria-pressed={r.tag === selected} onClick={() => onSelect?.(r.tag)} className="tb-strength-row">
            <span className="truncate text-1" title={r.tag}>{r.tag}</span>
            <span className="tb-track"><span style={{ width: `${Math.round(r.count / max * 100)}%`, opacity: 0.4 + 0.5 * (r.count / max) }} /></span>
            <span className="num text-right font-semibold text-1">{r.count}</span>
            <span className="truncate text-micro text-3" title={r.note}>{r.note}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** 所选题材在样本日的读数条 */
export function ThemeReadingsBand({ desk }: { desk: ThemeDesk }) {
  const { facts, total, follow } = desk;
  const share = facts?.count && total ? percent(facts.count / total) : null;
  const readings: { label: string; value: ReactNode; tone?: "up" | "down"; title?: string }[] = [
    { label: "涨停", value: facts ? <>{facts.count}{share && <small>占 {share}</small>}</> : "—", tone: facts?.count ? "up" : undefined, title: total ? `当天全部涨停 ${total} 只` : undefined },
    { label: "首板", value: facts?.firstBoards ?? "—" }, { label: "连板", value: facts?.consecBoards ?? "—" },
    { label: "最高板", value: facts?.count ? facts.highest : "—", title: facts?.leaders.map(s => s.name).join("、") || undefined },
    { label: "昨日延续", value: follow ? follow.total ? `${follow.up}/${follow.total}` : <>—<small>昨天没有</small></> : "—", title: follow?.total ? `前一个交易日 ${follow.total} 只，今天接着涨停 ${follow.up} 只` : undefined },
    { label: "炸板", value: follow ? follow.broken.length : "—", tone: follow?.broken.length ? "down" : undefined,
      title: `前一个交易日涨停、今天冲板没封住的${follow?.broken.length ? `：${follow.broken.map(s => s.name).join("、")}` : ""}` },
    { label: "最早首封", value: sealClock(facts?.first) ?? "—" },
  ];
  return (
    <dl className="theme-readings" aria-label="当日题材读数">
      {readings.map(r => <div key={r.label} title={r.title}><dt>{r.label}</dt><dd className={cn("num", r.tone === "up" && "text-up", r.tone === "down" && "text-down")}>{r.value}</dd></div>)}
    </dl>
  );
}

/** 首板先列早封的几只，其余点「全部」去成分股看 */
const FIRST_SHOWN = 10, BRANCH_SHOWN = 8;

/**
 * 梯队：从最高板往下一层一行，同一层先封板的在前；再看昨天的票今天怎样、这条线由哪几个分支撑着。
 * 一眼看清谁是龙头、断层在哪、是接力还是一日游。
 */
export function ThemeTiers({ desk, variant = "feed", onAll, onPick }: { desk: ThemeDesk; variant?: Variant; onAll?: () => void; onPick?: (tag: string) => void }) {
  const { detail: { members, reasons }, follow, branches, ladder, name, date } = desk;
  const [allBranches, setAllBranches] = useState(false);
  if (ladder.state === "loading") return <div className="tb-tiers" role="status" aria-label="梯队还在取">{[0, 1, 2].map(i => <span key={i} className="skeleton block h-4 w-4/5" />)}</div>;
  const levels = new Map<number, MemberSample[]>();
  for (const s of members) { const b = Math.max(1, s.boards), list = levels.get(b); if (list) list.push(s); else levels.set(b, [s]); }
  const link = (code: string, label: string | null, boards?: number) =>
    <StockLink code={code} name={label} className="stock-name" meta={{ boards, reason: reasons.get(code) ?? null, themes: [name], date }} />;
  const wide = branches.filter(b => b.count >= 2), shown = allBranches ? branches : wide.slice(0, BRANCH_SHOWN);
  return (
    <dl className="tb-tiers" aria-label="梯队">
      {!members.length && <div><dt>梯队</dt><dd className="text-3">这天没有涨停{ladder.result ? "" : "名单（连板天梯没取到）"}。</dd></div>}
      {[...levels].sort((a, b) => b[0] - a[0]).map(([boards, stocks]) => {
        const list = boards === 1 && variant === "feed" ? stocks.slice(0, FIRST_SHOWN) : stocks;
        return <div key={boards}>
          <dt>{boards > 1 ? `${boards} 板` : "首板"}<small className="num">{stocks.length} 只</small></dt>
          <dd>{list.map(s => <span key={s.code} className="tb-tier-stock">{link(s.code, s.name, s.boards)}
            <small className="num">{s.label && s.label.includes("天") ? `${s.label} ` : ""}{hhmm(s.first_seal)}{s.broken_times ? ` 开${s.broken_times}次` : ""}</small></span>)}
            {list.length < stocks.length && <button type="button" className="tb-more" onClick={onAll}>全部 {stocks.length} 只</button>}</dd>
        </div>;
      })}
      {follow && follow.total > 0 && <div>
        <dt>昨天的票<small className="num">{follow.total} 只</small></dt>
        <dd className="num">
          <span>接着涨停 <b className={follow.up ? "text-up" : undefined}>{follow.up}</b> 只</span>
          {follow.broken.length > 0 && <span>炸板 {follow.broken.map((s, i) => <span key={s.code}>{i > 0 && "、"}{link(s.code, s.name)}</span>)}</span>}
          {follow.down.length > 0 && <span>跌停 {follow.down.map((s, i) => <span key={s.code}>{i > 0 && "、"}{link(s.code, s.name)}</span>)}</span>}
          {follow.ret != null && <span>没接上的 {follow.total - follow.up - follow.unknown} 只平均 <Num value={follow.ret} unit="%" signed colorBy="sign" /></span>}
          {follow.unknown > 0 && <span className="text-3">{follow.unknown} 只去向没取到</span>}
        </dd>
      </div>}
      {shown.length > 0 && <div>
        <dt>分支</dt>
        <dd>{shown.map(b => <button type="button" key={b.tag} className="tb-line" onClick={() => onPick?.(b.tag)} title={`只看「${b.tag}」这几只`}><span className="truncate">{b.tag}</span><span className="num">{b.count}</span></button>)}
          {shown.length < branches.length && <button type="button" className="tb-more" onClick={() => setAllBranches(true)}>还有 {branches.length - shown.length} 个</button>}</dd>
      </div>}
    </dl>
  );
}

/** 驱动线索：当日涨停原因原文，按板位排；默认先列 8 条 */
export function DriversList({ desk, limit = 8, variant = "feed" }: { desk: ThemeDesk; limit?: number; variant?: Variant }) {
  const { detail: { members, reasons }, name, date, ladder } = desk;
  const [all, setAll] = useState(false);
  const rows = members.filter(s => reasons.get(s.code));
  if (!rows.length) return <p className="tb-empty">{ladder.state === "loading" ? "正在读取当日涨停原因…" : members.length ? "当日涨停原因原文没取到。" : "这个题材当日没有涨停样本。"}</p>;
  const shown = all || variant === "board" ? rows : rows.slice(0, limit);
  return (
    <div className="tb-drivers">
      <ul>{shown.map(s => <li key={s.code}>
        <StockLink code={s.code} name={s.name} className="stock-name" meta={{ boards: s.boards, reason: reasons.get(s.code) ?? null, themes: [name], date }} />
        <span className="num text-3">{s.label || `${s.boards}板`}</span>
        <span className="text-2">{reasons.get(s.code)}</span>
      </li>)}</ul>
      {shown.length < rows.length && <button type="button" className="tb-more" onClick={() => setAll(true)}>展开全部 {rows.length} 条</button>}
      <p className="text-caption text-3">来自当日涨停原因标签，属于公开行情归因。</p>
    </div>
  );
}
