/**
 * 信息流的一章：先是「一句话读数 + 2–4 个关键读数」（规则挂在面板注册表的章节上），再按优先级排面板：
 *   整行的核心面板 → 两列瀑布（主列 + 窄侧列；主列里「half」两两并排）→ 明细（默认折成一行摘要）。
 * 「只看变化」开着时只留核心面板和有显著变化的面板，读数也只留变化的那几项。
 */
import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { changedStats, readingChange, type FeedReadings, type FeedSectionId } from "../readingRules";
import { panelVisible, sectionMeta, sectionReadout, type FeedPanelMeta } from "../panelRegistry";
import { InfoTip } from "../blocks/InfoTip";
import { FeedPanel } from "./FeedPanel";

export interface FeedItem { meta: FeedPanelMeta; node: ReactNode }

const TONE = { up: "text-up", down: "text-down", flat: "text-2" } as const;

/** 主列里相邻的 half 两两并排，其余整行 */
function MainColumn({ items, readings }: { items: FeedItem[]; readings: FeedReadings }) {
  const rows: (FeedItem | FeedItem[])[] = [];
  for (const item of items) {
    const last = rows[rows.length - 1];
    if (item.meta.place === "half" && Array.isArray(last) && last.length < 2) last.push(item);
    else rows.push(item.meta.place === "half" ? [item] : item);
  }
  return <>{rows.map((row, i) => Array.isArray(row)
    ? <div key={i} className="feed-halves" data-count={row.length}>{row.map(it => <FeedPanel key={it.meta.id} meta={it.meta} readings={readings}>{it.node}</FeedPanel>)}</div>
    : <FeedPanel key={row.meta.id} meta={row.meta} readings={readings}>{row.node}</FeedPanel>)}</>;
}

export function FeedChapter({ id, index, title, items, readings, onlyChanges, pending }: {
  id: FeedSectionId; index: number; title: string; items: FeedItem[]; readings: FeedReadings; onlyChanges: boolean;
  /** 这一章的读数还有来源没回来 */
  pending: boolean;
}) {
  const readout = sectionReadout(id, readings);
  const stats = onlyChanges ? changedStats(readout.stats, readings) : readout.stats.slice(0, 4);
  const visible = items.filter(it => panelVisible(it.meta, readings, onlyChanges));
  const hidden = items.length - visible.length;
  const top = visible.filter(it => !it.meta.fold && it.meta.place === "full");
  const main = visible.filter(it => !it.meta.fold && (it.meta.place === "main" || it.meta.place === "half"));
  const side = visible.filter(it => !it.meta.fold && it.meta.place === "side");
  const folds = visible.filter(it => it.meta.fold);
  const panel = (it: FeedItem) => <FeedPanel key={it.meta.id} meta={it.meta} readings={readings}>{it.node}</FeedPanel>;
  return (
    <section id={`review-${id}`} tabIndex={-1} aria-labelledby={`review-heading-${id}`} className="feed-chapter" data-chapter={id}>
      <header className="feed-chapter-head">
        <div className="feed-chapter-title">
          <span className="feed-chapter-no num" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
          <h2 id={`review-heading-${id}`}>{title}</h2>
          <p className="feed-chapter-sentence">
            {readout.sentence
              ? <span className="num">{readout.sentence}</span>
              : pending ? <span className="skeleton inline-block h-3 w-56 align-middle" aria-label="这一章的读数还在取" />
              : <span className="text-3">这一章的读数没取到，面板里有各自的原因</span>}
            <InfoTip label={`${title}这句话的规则`}>按固定规则拼出来的一句，不是判断。{sectionMeta(id).rule}缺数的段不写。</InfoTip>
          </p>
        </div>
        {stats.length > 0 && <dl className="feed-chapter-stats">
          {stats.map(s => {
            const change = s.change ? readingChange(s.change, readings) : null;
            return <div key={s.label} className="feed-stat">
              <dt>{s.label}</dt>
              <dd className={cn("num", s.tone ? TONE[s.tone] : "text-1")}>
                {s.text}
                {change?.significant && <span className={cn("feed-stat-delta", change.hotter == null ? "text-2" : change.hotter ? "text-up" : "text-down")}
                  title={`较前一交易日 ${change.text}`}>{change.text}</span>}
              </dd>
            </div>;
          })}
        </dl>}
      </header>
      {top.map(panel)}
      {(main.length > 0 || side.length > 0) && <div className="feed-cols" data-side={side.length > 0 && main.length > 0 ? "1" : undefined}>
        {main.length > 0 && <div className="feed-main"><MainColumn items={main} readings={readings} /></div>}
        {side.length > 0 && <div className={main.length ? "feed-side" : "feed-side feed-side-only"}>{side.map(panel)}</div>}
      </div>}
      {folds.length > 0 && <div className="feed-folds">{folds.map(it => <Fragment key={it.meta.id}>{panel(it)}</Fragment>)}</div>}
      {onlyChanges && hidden > 0 && <p className="feed-chapter-hidden">只看变化：这一章另有 {hidden} 块面板较昨日没有显著变化，已收起。</p>}
    </section>
  );
}
