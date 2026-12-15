/**
 * 信息流的吸顶条：
 *   上一行（滚过结论区后出现）：结论短句 + 4 个核心读数 + 整页进度 + 回到顶部；
 *   下一行：章节导航，滚动联动（当前章节下划线随章内阅读进度推进），每章名旁是状态点和一句短读数。
 * 键盘：Shift+↓ / Shift+↑ 下一章 / 上一章，随时可用；J / K 同，但只在焦点落在信息流里时生效
 * （点过正文或目录之后），焦点不在信息流里时 J、K 和其他字母一样交给键盘精灵，拼音 jd、kd 照常唤起搜索。
 * 焦点在导航上时 ←→↑↓ 也能换章。数字键不占：直接敲数字是唤起命令面板输股票代码（键盘精灵），和别的页面一致。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { chapterIcons } from "./depthIcons";
import { ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { isImeComposing, useHotkey } from "../../../../core/lib/hotkeys";
import type { CoreReading, FeedSectionId } from "../readingRules";
import { Switch } from "@/components/ui/Switch";
import { ChangeTag } from "./FeedPanel";
import { activeChapter, feedHasFocus, scrollProgress, stepChapter } from "./nav";

export interface NavChapter<T extends string = FeedSectionId> { id: T; title: string; short: string; state: "loading" | "ready" | "changed" | "missing" }

const STATE_LABEL = { loading: "还在取", ready: "已就绪", changed: "较昨日有显著变化", missing: "读数没取到" } as const;

/**
 * 盘面、今日、历史与统计共用。T = 章节 id（章节的 DOM id 是 `review-<id>`，退出沉浸式时按它对位）。
 * onToggleChanges 不给就不画「只看变化」；target 变了（地址里指定了章节）就跳过去；onPick = 用户点了哪一章。
 */
export function FeedBar<T extends string = FeedSectionId>({ chapters, conclusion, core, onlyChanges = false, onToggleChanges, extra, label = "盘面目录", group = "盘面", target, onPick }: {
  chapters: NavChapter<T>[]; conclusion: ReactNode; core: CoreReading[];
  onlyChanges?: boolean; onToggleChanges?: () => void;
  /** 右侧附加的操作（如沉浸式入口） */
  extra?: ReactNode;
  /** 目录的无障碍名、快捷键速查里的分组 */
  label?: string; group?: string;
  target?: T | null;
  onPick?: (id: T) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<T>(chapters[0]?.id as T);
  const [stuck, setStuck] = useState(false);
  const order = chapters.map(c => c.id);
  const orderKey = order.join(",");
  /** 程序跳转后，面板陆续挂载会把目标章节往下挤：短时间内对齐几次；用户自己一动就停 */
  const lock = useRef<{ id: T; timers: number[] } | null>(null);

  useEffect(() => {
    const el = bar.current;
    const main = el?.closest("main");
    if (!el || !main) return;
    const ids = orderKey.split(",") as T[];
    let frame = 0;
    const read = () => {
      frame = 0;
      const mainTop = main.getBoundingClientRect().top;
      const threshold = mainTop + el.offsetHeight + el.querySelector<HTMLElement>(".feed-bar-summary")!.offsetHeight + 12;
      const boxes = ids.flatMap(id => {
        const node = document.getElementById(`review-${id}`);
        if (!node) return [];
        const rect = node.getBoundingClientRect();
        return [{ id, top: rect.top, height: rect.height }];
      });
      const atBottom = main.scrollHeight > main.clientHeight && main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
      const now = activeChapter(boxes, threshold, atBottom);
      if (now.id) setActive(now.id);
      el.style.setProperty("--chapter-progress", now.progress.toFixed(3));
      el.style.setProperty("--page-progress", scrollProgress(main.scrollTop, main.scrollHeight, main.clientHeight).toFixed(3));
      // 结论区滚出去了才显示上一行摘要
      const hero = document.getElementById("review-hero");
      setStuck(hero ? hero.getBoundingClientRect().bottom < mainTop + 40 : main.scrollTop > 240);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(read); };
    const release = () => { lock.current?.timers.forEach(t => window.clearTimeout(t)); lock.current = null; };
    main.addEventListener("scroll", schedule, { passive: true });
    main.addEventListener("wheel", release, { passive: true });
    main.addEventListener("touchstart", release, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(main);
    if (el.parentElement) observer?.observe(el.parentElement);
    schedule();
    return () => {
      main.removeEventListener("scroll", schedule); main.removeEventListener("wheel", release); main.removeEventListener("touchstart", release);
      observer?.disconnect(); cancelAnimationFrame(frame); release();
    };
  }, [orderKey]);

  // 当前项滚进导航条可见范围（窄屏导航横向滚动）
  useEffect(() => {
    const nav = bar.current?.querySelector<HTMLElement>(".feed-nav");
    const item = nav?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!nav || !item || nav.scrollWidth <= nav.clientWidth) return;
    const delta = item.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    if (delta < 0 || delta + item.offsetWidth > nav.clientWidth) nav.scrollLeft += delta - (nav.clientWidth - item.offsetWidth) / 2;
  }, [active]);

  const jump = useCallback((id: T | null, focus = true) => {
    if (!id) return false;
    const target = document.getElementById(`review-${id}`);
    if (!target) return false;
    const align = () => target.scrollIntoView({ block: "start" });
    lock.current?.timers.forEach(t => window.clearTimeout(t));
    if (focus) target.focus({ preventScroll: true });
    align();
    lock.current = { id, timers: [140, 420, 900].map(ms => window.setTimeout(() => { if (lock.current?.id === id) align(); }, ms)) };
    return true;
  }, []);
  // 地址里指定了章节（历史与统计的 /shortline/samples 之类）：跳过去；内容陆续挂载时 jump 自己会再对齐几次
  useEffect(() => {
    if (target) jump(target, false);
  }, [target, jump]);
  const toTop = () => {
    lock.current?.timers.forEach(t => window.clearTimeout(t)); lock.current = null;
    bar.current?.closest("main")?.scrollTo({ top: 0 });
  };

  // 弹层 / 抽屉 / 表格行导航里不抢键
  const free = (e: KeyboardEvent) => !(e.target instanceof HTMLElement && e.target.closest("[role='dialog'], [data-row-nav], table"));
  // J / K 是拼音首字母：只在焦点落在信息流里时换章，别处交给键盘精灵（返回 false 往下传）
  const inFeed = (e: KeyboardEvent) => free(e) && feedHasFocus(e.target, bar.current);
  useHotkey("shift+down", e => free(e) && (jump(stepChapter(order, active, 1)), true), { description: "下一章（焦点在信息流里时也可按 J）", group });
  useHotkey("shift+up", e => free(e) && (jump(stepChapter(order, active, -1)), true), { description: "上一章（焦点在信息流里时也可按 K）", group });
  useHotkey("j", e => inFeed(e) && (jump(stepChapter(order, active, 1)), true));
  useHotkey("k", e => inFeed(e) && (jump(stepChapter(order, active, -1)), true));

  return (
    <div ref={bar} className="feed-bar" data-stuck={stuck || undefined}>
      <div className="feed-bar-summary" aria-hidden={!stuck} inert={!stuck}>
        <div className="feed-bar-conclusion">{conclusion}</div>
        <dl className="feed-bar-core">
          {core.map(c => <div key={c.key}>
            <dt>{c.label}</dt>
            <dd className={cn("num", c.tone === "up" ? "text-up" : c.tone === "down" ? "text-down" : "text-1")}>{c.text}</dd>
            {c.change?.significant && <ChangeTag change={c.change} bare />}
          </div>)}
        </dl>
        <span className="feed-bar-progress num" aria-label="整页阅读进度">{order.indexOf(active) + 1}<span className="text-4"> / {order.length}</span></span>
        <button type="button" className="feed-bar-top" onClick={toTop} title="回到顶部" aria-label="回到顶部"><ArrowUp size={14} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
      <div className="feed-bar-row">
        <nav aria-label={label} className="feed-nav"
          onKeyDown={event => {
            const dir = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
            if (!dir || isImeComposing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
            const next = stepChapter(order, active, dir as 1 | -1);
            if (!next) return;
            event.preventDefault();
            jump(next, false);
            onPick?.(next);
            bar.current?.querySelector<HTMLElement>(`[data-nav="${next}"]`)?.focus();
          }}>
          {chapters.map(c => {
            const Icon = chapterIcons[c.id];
            return <a key={c.id} href={`#review-${c.id}`} data-nav={c.id} aria-current={active === c.id ? "location" : undefined}
            onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              jump(c.id);
              onPick?.(c.id);
            }}>
            {Icon && <Icon className="feed-nav-icon" size={14} aria-hidden />}
            <span className="feed-nav-title">{c.title}</span>
            <span className="status-dot feed-nav-dot" data-state={c.state} role="img" aria-label={STATE_LABEL[c.state]} title={STATE_LABEL[c.state]} />
            {c.short && <span className="feed-nav-read num">{c.short}</span>}
          </a>;
          })}
        </nav>
        <div className="feed-bar-tools">
          {onToggleChanges && <Switch on={onlyChanges} onChange={onToggleChanges} title="只显示与前一交易日相比有显著变化的读数和面板">只看变化</Switch>}
          {extra}
        </div>
      </div>
      <span className="feed-bar-line" aria-hidden="true" />
    </div>
  );
}
