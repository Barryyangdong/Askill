/** 下钻区以同一问题相关的读数为一行。过滤或缺项时相邻面板自动补足空间。 */
import { useId, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useFold } from "../useFold";
import { chapterIcons } from "./depthIcons";
import "./depth.css";
import { cn } from "@/lib/utils";
import { changedStats, readingChange, type FeedReadings, type FeedSectionId } from "../readingRules";
import { panelVisible, sectionMeta, sectionReadout, type FeedPanelMeta } from "../panelRegistry";
import { InfoTip } from "../blocks/InfoTip";
import { feedRows } from "../../shortline/customize/feedLayout";
import { FeedPanel } from "./FeedPanel";

/** eager = 本机已有这块的数据（内存缓存、浏览器记住的），懒挂载的块直接画、不等滚到附近 */
export interface FeedItem { meta: FeedPanelMeta; node: ReactNode; eager?: boolean }

/** 章末的去处：这一章往深处看在哪（历史与统计的某一章、题材页） */
export interface ChapterMore { label: string; hint: string; onOpen: () => void }

const TONE = { up: "text-up", down: "text-down", flat: "text-2" } as const;

export function FeedChapter({ id, anchor = id, wide, index, title, items, readings, onlyChanges, pending, more }: {
  id: FeedSectionId; anchor?: string; wide?: string[]; index: number; title: string; items: FeedItem[]; readings: FeedReadings; onlyChanges: boolean;
  /** 这一章的读数还有来源没回来 */
  pending: boolean;
  more?: ChapterMore | null;
}) {
  const readout = sectionReadout(id, readings);
  const stats = onlyChanges ? changedStats(readout.stats, readings) : readout.stats.slice(0, 4);
  const visible = items.filter(it => panelVisible(it.meta, readings, onlyChanges));
  const hidden = items.length - visible.length;
  const [expanded, setExpanded] = useFold("review-section:" + anchor, true);
  const contentId = useId();
  const rows = feedRows("market", visible, it => it.meta.id, wide);
  const ChapterIcon = chapterIcons[id]!;
  const panel = (it: FeedItem) => <FeedPanel key={it.meta.id} meta={it.meta} readings={readings} eager={it.eager}>{it.node}</FeedPanel>;
  return (
    <section id={`review-${anchor}`} tabIndex={-1} aria-labelledby={`review-heading-${anchor}`} className="feed-chapter feed-depth" data-chapter={id}>
      <header className="feed-chapter-head">
        <div className="feed-chapter-title">
          <span className="feed-chapter-no num" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
          <h2 id={`review-heading-${anchor}`}>
            <button type="button" aria-expanded={expanded} aria-controls={contentId} disabled={!visible.length}
              onClick={() => setExpanded(!expanded)} title={(expanded ? "收起" : "展开") + title}>
              <ChapterIcon size={16} aria-hidden="true" />{title}<ChevronDown size={13} aria-hidden="true" />
            </button>
          </h2>
          <p className="feed-chapter-sentence">
            {readout.sentence
              ? <span className="num" title={readout.sentence}>{readout.sentence}</span>
              : pending ? <span className="skeleton inline-block h-3 w-56 align-middle" aria-label="这一章的读数还在取" />
              : <span className="text-3">本章读数暂缺</span>}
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
      <div className="feed-depth-grid" id={contentId} hidden={!expanded}>
        {rows.map(row => <div className="feed-depth-row" key={row[0]!.meta.id}>{row.map(panel)}</div>)}
      </div>
      {onlyChanges && hidden > 0 && <p className="feed-chapter-hidden">已收起 {hidden} 个无显著变化的面板</p>}
      {more && expanded && <p className="feed-chapter-more">
        <span>接着看</span>
        <button type="button" onClick={more.onOpen}>{more.label}<ArrowUpRight size={13} aria-hidden="true" /></button>
        <span>{more.hint}</span>
      </p>}
    </section>
  );
}
