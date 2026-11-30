/**
 * 信息流里的一块面板：按面板注册表的信息流版面（FEED_UNITS）决定外壳（统一的头 / 组件自带头 / 无外壳）、是否折成一行摘要、
 * 标题旁的 ⓘ 与「较昨日」标记、过高时截住、滚到附近才挂载、进入视口时轻微浮现。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { panelChanges, type FeedReadings, type ReadingChange } from "../readingRules";
import { defaultOpen, foldSummary, type FeedPanelMeta } from "../panelRegistry";
import { InfoTip } from "../blocks/InfoTip";
import { useFold } from "../useFold";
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
    <div className="feed-clamp-view" style={clamped ? { maxHeight: max } : undefined}><div ref={inner}>{children}</div></div>
    {over && <button type="button" className="feed-clamp-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "展开全部"}
    </button>}
  </div>;
}

export function FeedPanel({ meta, readings, children }: { meta: FeedPanelMeta; readings: FeedReadings; children: ReactNode }) {
  const [open, setOpen] = useFold(`feed:${meta.id}`, defaultOpen(meta), "local");
  const ref = useReveal<HTMLElement>();
  if (meta.chrome === "bare") return <div className="feed-bare" data-panel={meta.id}>{children}</div>;

  const lazy = (node: ReactNode) => meta.lazy ? <LazyMount>{node}</LazyMount> : node;
  // 一个 block 里自带几块面板、且不是明细：只管排布和浮现，头由组件自己画
  if (meta.chrome === "inner" && !meta.fold) {
    return <div ref={ref as React.RefObject<HTMLDivElement>} className="feed-group feed-reveal" data-panel={meta.id} data-priority={meta.priority}>{lazy(children)}</div>;
  }
  const change = panelChanges(meta.watch, readings)[0];
  const summary = open ? "" : foldSummary(meta, readings).slice(meta.title.length).replace(/^ · /, "");
  const body = meta.clamp ? <Clamp id={meta.id} max={meta.clamp}>{children}</Clamp> : children;
  return (
    <section ref={ref} className="feed-panel feed-reveal" data-panel={meta.id} data-priority={meta.priority} data-chrome={meta.chrome}
      data-open={open || undefined} aria-label={meta.title}>
      <header className="feed-panel-head">
        <button type="button" className="feed-panel-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
          title={open ? "收起这块" : "展开这块"}>
          <ChevronRight className="feed-panel-chevron" size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="feed-panel-title">{meta.title}</span>
          {summary && <span className="feed-panel-summary num">{summary}</span>}
        </button>
        {meta.info && <InfoTip label={`${meta.title}的口径`}>{meta.info}</InfoTip>}
        {change && <ChangeTag change={change} short={meta.place === "side"} />}
        {!open && <span className="feed-panel-hint" aria-hidden="true">展开</span>}
      </header>
      {open && <div className="feed-panel-body">{lazy(body)}</div>}
    </section>
  );
}
