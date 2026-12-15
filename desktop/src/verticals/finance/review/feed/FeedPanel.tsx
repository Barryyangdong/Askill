/**
 * 信息流里的一块面板：按面板注册表的信息流版面（FEED_UNITS）决定外壳（统一的头 / 组件自带头 / 无外壳）、是否折成一行摘要、
 * 标题旁的 ⓘ 与「较昨日」标记、过高时截住、滚到附近才挂载、进入视口时轻微浮现。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { panelIcon } from "./depthIcons";
import { ArrowDownToLine, ArrowUpToLine, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { panelChanges, type FeedReadings, type ReadingChange } from "../readingRules";
import { defaultOpen, foldSummary, type FeedPanelMeta } from "../panelRegistry";
import { InfoTip } from "../blocks/InfoTip";
import { useFold } from "../useFold";
import { PanelHeadSlotContext } from "../../shortline/watch/headSlot";
import { LazyMount } from "./LazyMount";

/** 进入视口时浮现一次（180ms）；没有 IntersectionObserver 时直接显示 */
function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") { el.dataset.in = "1"; return; }
    const io = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { el.dataset.in = "1"; io.disconnect(); }
    }, { root: el.closest("main"), rootMargin: "0px 0px -24px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return ref;
}

/** 「较昨日 涨停 +118 ▲」：转热红、转冷绿 */
export function ChangeTag({ change, bare = false, short = false }: { change: ReadingChange; bare?: boolean; short?: boolean }) {
  if (change.delta == null) return null;
  const up = change.delta > 0;
  return <span className={cn("feed-change num", change.hotter == null ? "text-2" : change.hotter ? "text-up" : "text-down")}
    title={`较前一交易日：${change.label} ${change.text}`}>
    {!bare && <span className="text-3">较昨日 </span>}{!bare && !short && `${change.label} `}{change.text}{up ? " ▲" : " ▼"}
  </span>;
}

/** 内容超过 max 先截住，给「展开全部」；展开状态记在本次会话里 */
function Clamp({ id, max, children }: { id: string; max: number; children: ReactNode }) {
  const [expanded, setExpanded] = useFold(`feed-clamp:${id}`, false, "local");
  const inner = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setOver(el.scrollHeight > max + 56);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [max]);
  const clamped = over && !expanded;
  return <div className="feed-clamp" data-clamped={clamped || undefined}>
    <div className="feed-clamp-view" style={clamped ? { maxHeight: max } : undefined}
      tabIndex={clamped ? 0 : undefined} aria-label={clamped ? "可滚动查看完整明细" : undefined}><div ref={inner}>{children}</div></div>
    {over && <button type="button" className="feed-clamp-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? <ArrowUpToLine size={13} aria-hidden /> : <ArrowDownToLine size={13} aria-hidden />}
      {expanded ? "收起" : "展开全部"}
    </button>}
  </div>;
}

/** eager = 本机已有这块的数据：懒挂载的块不等滚到附近，直接排队挂上（见 LazyMount） */
export function FeedPanel({ meta, readings, eager = false, children }: { meta: FeedPanelMeta; readings: FeedReadings; eager?: boolean; children: ReactNode }) {
  const [open, setOpen] = useFold(`feed:${meta.id}`, defaultOpen(meta), "local");
  const ref = useReveal<HTMLElement>();
  // 标题后面的「口径」位：组件自己的 ⓘ（Section 的口径 / 说明、BoardTip）画到这里，和外壳自己的 ⓘ 排在一起
  const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
  if (meta.chrome === "bare") return <div className="feed-bare" data-panel={meta.id}>{children}</div>;

  const lazy = (node: ReactNode) => meta.lazy ? <LazyMount eager={eager}>{node}</LazyMount> : node;
  // 核心图组和单面板保留原生标题，复合明细统一加折叠标题
  if (meta.chrome === "inner" && (meta.panels.length === 1 || meta.keep) && !meta.clamp && !meta.fold) {
    return <div ref={ref as React.RefObject<HTMLDivElement>} className="feed-group feed-reveal" data-panel={meta.id} data-priority={meta.priority}>{lazy(children)}</div>;
  }
  const Icon = panelIcon(meta.id);
  const change = panelChanges(meta.watch, readings)[0];
  const summary = open ? "" : foldSummary(meta, readings).slice(meta.title.length).replace(/^ · /, "");
  const body = meta.clamp ? <Clamp id={meta.id} max={meta.clamp}>{children}</Clamp> : children;
  return (
    <section ref={ref} className="feed-panel feed-reveal" data-panel={meta.id} data-priority={meta.priority} data-chrome={meta.chrome}
      data-open={open || undefined} aria-label={meta.title}>
      <header className="feed-panel-head">
        <button type="button" className="feed-panel-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
          title={open ? "收起这块" : "展开这块"}>
          <Icon size={15} strokeWidth={1.8} aria-hidden className="feed-depth-icon" />
          <span className="feed-panel-title">{meta.title}</span>
          <ChevronRight className="feed-panel-chevron" size={13} aria-hidden />
          {summary && <span className="feed-panel-summary num">{summary}</span>}
        </button>
        {meta.info && <InfoTip label={`${meta.title}的口径`}>{meta.info}</InfoTip>}
        <span ref={setInfoSlot} className="feed-panel-info" />
        {change && <ChangeTag change={change} short={meta.place === "side"} />}

      </header>
      {open && <div className="feed-panel-body"><PanelHeadSlotContext.Provider value={infoSlot}>{lazy(body)}</PanelHeadSlotContext.Provider></div>}
    </section>
  );
}
