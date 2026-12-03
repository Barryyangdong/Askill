/**
 * 信息流的通用小件（今日、历史与统计用；盘面有自己的 FeedHero / FeedChapter，读数规则绑在盘面注册表上）：
 *   FlowHero    页头结论卡（一句话 + 日期与状态），id = review-hero，吸顶条按它判断要不要出摘要行；
 *   FlowChapter 一章：编号 · 标题 · 一句话读数（规则在 ⓘ 里）· 2–4 个关键读数，然后才是面板；
 *   FlowPanel   一块面板：核心 / 重要的直接画（组件自带外框），明细（priority 3）默认折成一行摘要，展开状态记在本机。
 * 章节的 DOM id 是 `review-<id>`：吸顶条的滚动联动、退出沉浸式时回到原章节都按它找。
 */
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { InfoTip } from "../blocks/InfoTip";
import { useFold } from "../useFold";
import "../review.css";
import "./flow.css";

export interface FlowStat { label: string; text: string; tone?: "up" | "down"; title?: string }
export interface FlowReadout { sentence: string; short: string; stats: FlowStat[] }
export const EMPTY_READOUT: FlowReadout = { sentence: "", short: "", stats: [] };

const TONE = { up: "text-up", down: "text-down" } as const;

export function FlowHero({ kicker, rule, meta, line, sub, loading, mood, children }: {
  kicker: string; rule: string; meta?: ReactNode;
  /** 结论一句话（空 = 还没有可写的） */
  line: string; sub?: ReactNode; loading: boolean;
  /** 光晕颜色：hot = 涨色、cold = 跌色，其余中性 */
  mood?: "hot" | "cold" | null;
  children?: ReactNode;
}) {
  return (
    <div id="review-hero" className="feed-hero">
      <div className="feed-hero-card" data-mood={mood ?? undefined} aria-label={kicker}>
        <div className="feed-hero-top">
          <span className="feed-kicker">{kicker} · 程序按规则生成<InfoTip label={`${kicker}的规则`}>{rule}</InfoTip></span>
          {meta && <span className="feed-hero-meta">{meta}</span>}
        </div>
        <p className="feed-hero-line">
          {line ? <span className="num">{line}</span>
            : loading ? <span className="skeleton inline-block h-6 w-80 max-w-full align-middle" aria-label="加载中" />
            : <span className="text-3">还没有可以下结论的读数</span>}
        </p>
        {sub != null && sub !== "" && <p className="feed-hero-sub num">{sub}</p>}
      </div>
      {children}
    </div>
  );
}

export function FlowChapter({ id, index, title, readout, rule, pending, tools, children }: {
  id: string; index: number; title: string; readout: FlowReadout; rule: string;
  /** 这一章的读数还在取 */
  pending: boolean;
  /** 章节头右侧的控件（窗口选择之类） */
  tools?: ReactNode;
  children: ReactNode;
}) {
  const stats = readout.stats.slice(0, 4);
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
            <InfoTip label={`${title}这句话的规则`}>按固定规则拼出来的一句，不是判断。{rule}缺数的段不写。</InfoTip>
          </p>
        </div>
        {(stats.length > 0 || tools) && <div className="flow-chapter-side">
          {stats.length > 0 && <dl className="feed-chapter-stats">
            {stats.map(s => <div key={s.label} className="feed-stat" title={s.title}>
              <dt>{s.label}</dt>
              <dd className={cn("num", s.tone ? TONE[s.tone] : "text-1")}>{s.text}</dd>
            </div>)}
          </dl>}
          {tools && <div className="flow-chapter-tools">{tools}</div>}
        </div>}
      </header>
      <div className="flow-chapter-body">{children}</div>
    </section>
  );
}

/** priority 3 = 明细：默认折成一行「标题 · 摘要 · 展开」，展开状态记在本机 */
export function FlowPanel({ id, title, priority, summary, children, className }: {
  id: string; title: string; priority: 1 | 2 | 3; summary?: string; children: ReactNode; className?: string;
}) {
  const [open, setOpen] = useFold(`flow:${id}`, priority < 3, "local");
  if (priority < 3) return <div className={cn("feed-group flow-panel", className)} data-panel={id} data-priority={priority}>{children}</div>;
  return (
    <section className={cn("feed-panel flow-panel", className)} data-panel={id} data-priority={priority} data-chrome="own" data-open={open || undefined} aria-label={title}>
      <header className="feed-panel-head">
        <button type="button" className="feed-panel-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} strokeWidth={1.75} className="feed-panel-chevron" aria-hidden="true" />
          <span className="feed-panel-title">{title}</span>
          {!open && summary && <span className="feed-panel-summary num">{summary}</span>}
        </button>
        {!open && <span className="feed-panel-hint" aria-hidden="true">展开</span>}
      </header>
      {open && <div className="feed-panel-body">{children}</div>}
    </section>
  );
}
