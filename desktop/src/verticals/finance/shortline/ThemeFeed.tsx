/**
 * 题材详情的信息流（右栏）：章节导航吸顶、跟着滚动高亮当前章（章内阅读进度做下划线），每章先一句话读数再放面板。
 * 键盘：Shift+↓ / Shift+↑ 下一章 / 上一章（J / K 留给切题材）；焦点在导航上时 ←→ 也能换章。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import { InfoTip } from "../review/blocks/InfoTip";
import { activeChapter, stepChapter } from "../review/feed/nav";
import { THEME_CHAPTERS, type ThemeChapterId } from "./themeBoard";
import { CHAPTER_RULES, type ThemeReadout } from "./themeReadings";

export const chapterDomId = (id: ThemeChapterId) => `theme-ch-${id}`;
export type ChapterState = "loading" | "ready" | "missing";
const STATE_LABEL: Record<ChapterState, string> = { loading: "还在取", ready: "已就绪", missing: "没取到" };

/** 滚动联动：当前章 = 顶边过了吸顶导航的最后一章；滚到底时是最后一章 */
export function useChapterSpy(scroller: RefObject<HTMLElement | null>, nav: RefObject<HTMLElement | null>, resetKey: string) {
  const ids = THEME_CHAPTERS.map(c => c.id);
  const [active, setActive] = useState<ThemeChapterId>(ids[0]!);
  const lock = useRef<number[]>([]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = el.getBoundingClientRect().top + (nav.current?.offsetHeight ?? 0) + 24;
      const boxes = ids.flatMap(id => {
        const node = document.getElementById(chapterDomId(id));
        if (!node) return [];
        const r = node.getBoundingClientRect();
        return [{ id, top: r.top, height: r.height }];
      });
      const atBottom = el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const now = activeChapter(boxes, top, atBottom);
      if (now.id) setActive(now.id);
      nav.current?.style.setProperty("--chapter-progress", now.progress.toFixed(3));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(read); };
    const release = () => { lock.current.forEach(t => window.clearTimeout(t)); lock.current = []; };
    el.addEventListener("scroll", schedule, { passive: true });
    el.addEventListener("wheel", release, { passive: true });
    el.addEventListener("touchstart", release, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    schedule();
    return () => {
      el.removeEventListener("scroll", schedule); el.removeEventListener("wheel", release); el.removeEventListener("touchstart", release);
      ro?.disconnect(); cancelAnimationFrame(frame); release();
    };
    // 换题材 / 样本日时重新挂（章节内容整块换了）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scroller, nav, resetKey]);
  useEffect(() => setActive(ids[0]!), [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 程序跳转后，面板陆续挂载会把目标章挤走：短时间内再对齐几次；用户一动就停 */
  const jump = useCallback((id: ThemeChapterId | null, focus = true) => {
    const el = scroller.current;
    const target = id ? document.getElementById(chapterDomId(id)) : null;
    if (!el || !target) return false;
    const align = () => { el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - (nav.current?.offsetHeight ?? 0); };
    lock.current.forEach(t => window.clearTimeout(t));
    if (focus) target.focus({ preventScroll: true });
    align();
    lock.current = [140, 420, 900].map(ms => window.setTimeout(align, ms));
    return true;
  }, [scroller, nav]);
  return { active, jump };
}

export function ThemeFeedNav({ navRef, active, onJump, items, inDesk }: {
  navRef: RefObject<HTMLElement | null>;
  active: ThemeChapterId;
  onJump: (id: ThemeChapterId | null, focus?: boolean) => boolean;
  items: Record<ThemeChapterId, { short: string; state: ChapterState }>;
  /** 只在焦点落在题材页里时接 Shift+↓/↑，别的页面元素（顶栏、抽屉）不抢 */
  inDesk: (e: KeyboardEvent) => boolean;
}) {
  const order = THEME_CHAPTERS.map(c => c.id);
  const free = (e: KeyboardEvent) => inDesk(e) && !(e.target instanceof HTMLElement && e.target.closest("[role='dialog'], [data-row-nav], table, input, select, textarea"));
  useHotkey("shift+down", e => free(e) && (onJump(stepChapter(order, active, 1)), true), { description: "题材详情下一章", group: "题材" });
  useHotkey("shift+up", e => free(e) && (onJump(stepChapter(order, active, -1)), true), { description: "题材详情上一章", group: "题材" });
  return (
    <nav ref={navRef} className="theme-feed-nav" aria-label="题材详情目录"
      onKeyDown={event => {
        const dir = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!dir || isImeComposing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
        const next = stepChapter(order, active, dir as 1 | -1);
        if (!next) return;
        event.preventDefault();
        onJump(next, false);
        navRef.current?.querySelector<HTMLElement>(`[data-nav="${next}"]`)?.focus();
      }}>
      {THEME_CHAPTERS.map(c => {
        const item = items[c.id];
        return <a key={c.id} href={`#${chapterDomId(c.id)}`} data-nav={c.id} aria-current={active === c.id ? "location" : undefined}
          onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onJump(c.id);
          }}>
          <span>{c.title}</span>
          {item.state !== "ready" && <span className="status-dot theme-feed-dot" data-state={item.state} role="img" aria-label={STATE_LABEL[item.state]} title={STATE_LABEL[item.state]} />}
          {item.short && <span className="num theme-feed-read">{item.short}</span>}
        </a>;
      })}
    </nav>
  );
}

export function ThemeChapter({ id, readout, pending, tools, children }: {
  id: ThemeChapterId; readout: ThemeReadout; pending: boolean;
  /** 章节头右侧的控件（成分股的样本范围） */
  tools?: ReactNode;
  children: ReactNode;
}) {
  const meta = THEME_CHAPTERS.find(c => c.id === id)!;
  return (
    <section id={chapterDomId(id)} tabIndex={-1} aria-labelledby={`${chapterDomId(id)}-h`} className="theme-chapter" data-chapter={id}>
      <header className="theme-chapter-head">
        <h3 id={`${chapterDomId(id)}-h`}>{meta.title}</h3>
        <p className={cn("theme-chapter-sentence", !readout.sentence && "text-3")}>
          {readout.sentence
            ? <span className="num">{readout.sentence}</span>
            : pending ? <span className="skeleton inline-block h-3 w-48 align-middle" aria-label="这一章的读数还在取" />
            : <span>{id === "news" ? "题材内股票在样本日的公告与资讯" : "这一章的读数没取到，下面有各自的原因"}</span>}
          <InfoTip label={`${meta.title}的口径`}>{CHAPTER_RULES[id]}</InfoTip>
        </p>
        {tools && <div className="theme-chapter-tools">{tools}</div>}
      </header>
      {children}
    </section>
  );
}
