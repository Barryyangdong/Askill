/**
 * 题材页面板里信息流和看板共用的几块：格局条、题材强度、题材读数条、驱动线索。
 * 轮动矩阵、成分股、走势对照、消息、预期与实测直接用原组件（ThemeRotationSection / ThemeMembers / ThemePriceChart / ThemeNews / ThemeExpectations）。
 */
import { useState } from "react";
import { StockLink } from "@/components/StockLink";
import { cn } from "@/lib/utils";
import { InfoTip } from "../review/blocks/InfoTip";
import { LANDSCAPE_RULE, type StrengthRow, type ThemeReadout } from "./themeReadings";
import { hhmm } from "./format";
import type { ThemeDesk } from "./themeDeskData";

type Variant = "feed" | "board";

/** 页头格局条（信息流：一句话 + 前几名题材，读数已在句子里；看板：大号结论 + 读数） */
export function LandscapeBand({ readout, loading, variant = "feed", strength, selected, onSelect }: {
  readout: ThemeReadout; loading: boolean; variant?: Variant;
  /** 信息流里格局条右侧顺带列前几名（题材强度在信息流里的位置） */
  strength?: StrengthRow[]; selected?: string; onSelect?: (tag: string) => void;
}) {
  const sentence = readout.sentence
    ? <span className="num">{readout.sentence}</span>
    : loading ? <span className="skeleton inline-block h-3 w-72 align-middle" aria-label="题材格局还在取" />
    : <span className="text-3">题材格局没取到：轮动矩阵和题材事件树都还没有当日数据。</span>;
  return (
    <section className="tb-landscape" data-variant={variant} aria-label="题材格局">
      <div className="tb-landscape-text">
        <span className="tb-landscape-label">题材格局</span>
        <p className="tb-landscape-sentence">{sentence}<InfoTip label="题材格局这句话的规则">按固定规则拼出来的一句，不是判断。{LANDSCAPE_RULE}缺数的段不写。</InfoTip></p>
      </div>
      {variant === "board" && readout.stats.length > 0 && <dl className="tb-landscape-stats">
        {readout.stats.map(s => <div key={s.label} title={s.title}>
          <dt>{s.label}</dt><dd className={cn("num", s.tone === "up" ? "text-up" : s.tone === "down" ? "text-down" : "text-1")}>{s.text}</dd>
        </div>)}
      </dl>}
      {variant === "feed" && strength && strength.length > 0 && (
        <ol className="tb-landscape-top" aria-label="当日涨停只数前几名的题材">
          {strength.slice(0, 5).map(r => <li key={r.tag}>
            <button type="button" aria-pressed={r.tag === selected} onClick={() => onSelect?.(r.tag)} title={`${r.tag} ${r.count} 只 · ${r.note}`}>
              <span className="truncate">{r.tag}</span><span className="num">{r.count}</span>
            </button>
          </li>)}
        </ol>
      )}
    </section>
  );
}

/** 题材强度：当日涨停只数前几名，条长按第一名归一；点一行切到那个题材 */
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
            <span className="truncate text-micro text-3">{r.note}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** 所选题材在样本日的读数条 */
export function ThemeReadingsBand({ desk }: { desk: ThemeDesk }) {
  const { detail: { node }, trend, index, managed, identity } = desk;
  const readings: [string, number | string | null | undefined, string?][] = [
    ["涨停", node?.limit_up ?? trend?.series[index], "up"], ["首板", node?.first_boards], ["连板", node?.consec_boards],
    ["最高板", node?.highest ?? trend?.highest[index]], ["炸板", node?.broken], ["跌停", node?.limit_down, "down"], ["最早首封", node?.first_seal ? hhmm(node.first_seal) : null],
  ];
  return (
    <dl className="theme-readings" aria-label="当日题材读数">
      {readings.map(([label, v, tone]) => <div key={label}><dt>{label}</dt><dd className={cn("num", v != null && v !== 0 && tone === "up" && "text-up", v != null && v !== 0 && tone === "down" && "text-down")}>{v ?? "—"}</dd></div>)}
      <div className="theme-readings-note"><dt>口径</dt><dd>{!managed || /^source:(?:同花顺|东财)/.test(identity ?? "") ? "涨停归因" : identity?.startsWith("source:") ? "标准行业成分" : "自管名单"}</dd></div>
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
