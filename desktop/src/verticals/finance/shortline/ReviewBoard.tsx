/**
 * 盘面复盘（/shortline）：先结论，再细节。
 * ┌ 结论行（程序按规则拼）· 日期 · 收盘定稿
 * ├ 章节锚点（吸顶，当前项下划线）
 * └ 6 段版面（review/sections.tsx 一份配置），今日情绪那几块作为插槽塞进对应段落
 *
 * 接线：日期（date / recentDay）和时段（mode）都从 props 进来，换日期不需要整树重挂。
 */
import { useEffect, useRef, useState } from "react";
import { useMarketReview } from "../pages/DailyReview";
import type { ReviewMode } from "@/lib/dailyReviewData";
import { REVIEW_SECTIONS, ReviewSections, type ReviewSectionId, type SectionDef, type SectionSlots } from "../review/sections";
import { ConclusionLine } from "../review/blocks/ConclusionLine";
import { LadderBoard } from "../review/blocks/LadderBoard";
import { useFold } from "../review/useFold";
import { Slot, TodayTab, type TodayPanels, type TodaySection } from "./TodayTab";
import { FirstBoardPanel } from "./FirstBoardPanel";
import { ReviewCheckSummary } from "./ReviewCheckSummary";
import "../review/review.css";

const order = REVIEW_SECTIONS.map(s => s.id);
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
export const weekdayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : WEEKDAY[d.getUTCDay()]!;
};

function ChapterNav() {
  const nav = useRef<HTMLElement>(null);
  const [active, setActive] = useState<ReviewSectionId>("market");
  useEffect(() => {
    const bar = nav.current;
    const main = bar?.closest("main");
    if (!bar || !main) return;
    let frame = 0;
    const readPosition = () => {
      frame = 0;
      const threshold = main.getBoundingClientRect().top + bar.offsetHeight + 28;
      let current: ReviewSectionId = "market";
      for (const id of order) {
        const element = document.getElementById(`review-${id}`);
        if (element && element.getBoundingClientRect().top <= threshold) current = id;
      }
      if (main.scrollHeight > main.clientHeight && main.scrollTop + main.clientHeight >= main.scrollHeight - 2) current = "background";
      setActive(current);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(readPosition); };
    main.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(main);
    if (bar.parentElement) observer?.observe(bar.parentElement);
    schedule();
    return () => { main.removeEventListener("scroll", schedule); observer?.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => {
    const bar = nav.current;
    const item = bar?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!bar || !item || bar.scrollWidth <= bar.clientWidth) return;
    const delta = item.getBoundingClientRect().left - bar.getBoundingClientRect().left;
    if (delta < 0 || delta + item.offsetWidth > bar.clientWidth) bar.scrollLeft += delta - (bar.clientWidth - item.offsetWidth) / 2;
  }, [active]);

  return <nav ref={nav} aria-label="盘面目录" className="review-chapter-nav">
    {REVIEW_SECTIONS.map(({ id, title }) => <a key={id} href={`#review-${id}`} aria-current={active === id ? "location" : undefined}
      onClick={event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const target = document.getElementById(`review-${id}`);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start" });
      }}>{title}</a>)}
  </nav>;
}

/** 首板明细（表格，含涨停原因）：默认收起，天梯里已经有首板徽章 */
function FirstBoardFold({ panels }: { panels: TodayPanels }) {
  const [open, setOpen] = useFold("review:firstboard", false);
  const fb = panels.firstboard;
  const count = fb.state === "done" ? fb.result?.first_count ?? fb.result?.stocks?.length : undefined;
  return <details className="review-fold mb-2" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>首板明细{count != null && <span className="num ml-2 font-normal text-3">{count} 只</span>}</summary>
    {open && <div className="pt-2"><Slot p={fb} title="首板明细">{r => <FirstBoardPanel fb={r} />}</Slot></div>}
  </details>;
}

type BoardProps = {
  /** 业务日（后端确认过的复盘日）；用于今日情绪那几块和次日验证 */
  day: string | null;
  /** 用户选的日子（地址里的 ?date=）；不给 = 默认复盘日 */
  date?: string;
  /** 默认复盘日（最近已收盘交易日） */
  recentDay: string | null;
  /** 盘中 / 收盘；盘面默认收盘 */
  mode?: ReviewMode;
  refreshNonce: number;
  panels: TodayPanels;
  onThemes: (tag?: string) => void;
  onVerify: () => void;
};

export function ReviewBoard({ day, date, recentDay, mode, refreshNonce, panels, onThemes, onVerify }: BoardProps) {
  const { data } = useMarketReview({ day: date, recentDay, refreshNonce, mode, section: "overview" });
  const today = (section: TodaySection) =>
    <TodayTab day={day} section={section} panels={panels} showDate={false} onOpenThemes={onThemes} />;
  const slots: SectionSlots = {
    emotionAside: today("cycle"),
    emotion: today("emotion"),
    ladder: <><LadderBoard p={panels.ladder} /><FirstBoardFold panels={panels} /></>,
    seal: today("seal"),
    themes: today("themes"),
    timing: today("timing"),
    risk: <>{today("risk")}{day && <ReviewCheckSummary day={day} refreshNonce={refreshNonce} onOpen={onVerify} />}</>,
  };
  const renderSection = (section: SectionDef, content: React.ReactNode) => {
    const Icon = section.icon;
    return <section id={`review-${section.id}`} tabIndex={-1} aria-labelledby={`review-heading-${section.id}`} className="review-chapter">
      <h2 id={`review-heading-${section.id}`}><Icon size={16} strokeWidth={1.75} aria-hidden="true" />{section.title}</h2>
      {content}
    </section>;
  };
  const shown = data.day ?? day;
  const settled = data.variant !== "live" || data.page?.context.live === false;
  const meta = shown && <>
    <span className="num">{shown}</span><span className="ml-1">{weekdayOf(shown)}</span>
    <span className="mx-1.5 text-4">·</span>{data.page?.context.live ? "盘中" : settled ? "收盘定稿" : "收盘"}
  </>;
  return <div className="review-reading-flow">
    <ConclusionLine data={data} meta={meta} />
    <ChapterNav />
    <ReviewSections data={data} renderSection={renderSection} slots={slots} />
  </div>;
}
