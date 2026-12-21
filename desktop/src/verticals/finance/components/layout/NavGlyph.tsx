import { cn } from "@/lib/utils";

/**
 * 侧栏自绘双色图标（2026-12 侧栏重做）：24 栅格、1.5 线宽、圆头。
 * 每个图标分两层：`o` 是线稿，`f` 是填充面。平时线稿 + 很淡的填充；选中时（祖先带 data-on 或 aria-current）
 * 填充换成亮色渐变、线稿变成主文字色 —— 像“点亮”。渐变定义在 <NavGlyphDefs /> 里，全站只挂一次。
 */
const G = {
  today: <><circle className="f" cx="12" cy="12" r="9" /><circle className="o" cx="12" cy="12" r="9" /><path className="o" d="M6.5 12.5h2.2l1.6-3.6 2.6 6.8 1.7-3.2h2.9" /></>,
  review: <><path className="f" d="M10 8.5h4v7h-4z" /><path className="o" d="M4.2 10.2A8 8 0 1 1 5 16" /><path className="o" d="M4 5.5v4.7h4.7" /><path className="o" d="M12 6.5v2M12 15.5v2" /><rect className="o" x="10" y="8.5" width="4" height="7" rx="1" /></>,
  mode: <><path className="f" d="M12 3.5 20.5 8 12 12.5 3.5 8z" /><path className="o" d="M12 3.5 20.5 8 12 12.5 3.5 8z" /><path className="o" d="m3.5 12 8.5 4.5 8.5-4.5" /><path className="o" d="m3.5 16 8.5 4.5 8.5-4.5" /></>,
  stock: <><rect className="f" x="5" y="8" width="4.5" height="8" rx="1" /><rect className="f" x="14.5" y="5" width="4.5" height="9" rx="1" /><path className="o" d="M7.25 4.5V8M7.25 16v3.5M16.75 2.5V5M16.75 14v4" /><rect className="o" x="5" y="8" width="4.5" height="8" rx="1" /><rect className="o" x="14.5" y="5" width="4.5" height="9" rx="1" /></>,
  research: <><circle className="f" cx="12" cy="5.5" r="2.5" /><circle className="f" cx="5.5" cy="18" r="2.5" /><circle className="f" cx="18.5" cy="18" r="2.5" /><circle className="o" cx="12" cy="5.5" r="2.5" /><circle className="o" cx="5.5" cy="18" r="2.5" /><circle className="o" cx="18.5" cy="18" r="2.5" /><path className="o" d="M10.8 7.7 6.7 15.8M13.2 7.7l4.1 8.1M8 18h8" /></>,
  people: <><circle className="f" cx="10" cy="8" r="4" /><circle className="o" cx="10" cy="8" r="4" /><path className="o" d="M3 20a7 7 0 0 1 14 0" /><path className="o" d="M16.5 4.3a4 4 0 0 1 0 7.4M21 20a7 7 0 0 0-3.5-6.1" /></>,
  mine: <><path className="f" d="m12 3.2 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.5l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" /><path className="o" d="m12 3.2 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.5l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" /></>,
  settings: <><circle className="f" cx="8" cy="7" r="2.6" /><circle className="f" cx="16" cy="17" r="2.6" /><path className="o" d="M10.6 7H20M4 7h1.4M4 17h9.4M18.6 17H20" /><circle className="o" cx="8" cy="7" r="2.6" /><circle className="o" cx="16" cy="17" r="2.6" /></>,
  search: <><circle className="o" cx="11" cy="11" r="7" /><path className="o" d="m20 20-3.9-3.9" /></>,
  bell: <><path className="f" d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9z" /><path className="o" d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9z" /><path className="o" d="M10.3 20.5a2 2 0 0 0 3.4 0" /></>,
  panel: <><rect className="o" x="3.5" y="4" width="17" height="16" rx="3" /><path className="o" d="M9.5 4v16" /></>,
  pulse: <path className="o" d="M3 12h3.5l2.2-5.5 4.6 11 2.2-5.5H21" />,
  news: <><rect className="f" x="4" y="4" width="16" height="16" rx="3" /><rect className="o" x="4" y="4" width="16" height="16" rx="3" /><path className="o" d="M8 9h8M8 12.5h8M8 16h5" /></>,
  board: <><rect className="f" x="4" y="4" width="7" height="7" rx="2" /><rect className="o" x="4" y="4" width="7" height="7" rx="2" /><rect className="o" x="13" y="4" width="7" height="7" rx="2" /><rect className="o" x="4" y="13" width="7" height="7" rx="2" /><rect className="o" x="13" y="13" width="7" height="7" rx="2" /></>,
  theme: <><circle className="f" cx="12" cy="12" r="3" /><circle className="o" cx="12" cy="12" r="3" /><path className="o" d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" /></>,
  doc: <><path className="f" d="M6 3.5h8l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1-1.5z" /><path className="o" d="M14 3.5H6.5A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h10A1.5 1.5 0 0 0 18 19V7.5z" /><path className="o" d="M14 3.5v4h4M8.5 12.5h6M8.5 16h4" /></>,
  chart: <><path className="o" d="M4 4v16h16" /><path className="o" d="m7.5 14.5 3.5-4 3 2.5 5-6" /></>,
  book: <><path className="f" d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 1 4 17.5z" /><path className="o" d="M12 6v14M12 6a2 2 0 0 0-2-2H5.5A1.5 1.5 0 0 0 4 5.5v12A1.5 1.5 0 0 0 5.5 19H10a2 2 0 0 1 2 1 2 2 0 0 1 2-1h4.5a1.5 1.5 0 0 0 1.5-1.5v-12A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2" /></>,
  flask: <><path className="f" d="M7 15h10l2 4.2a1 1 0 0 1-.9 1.3H5.9a1 1 0 0 1-.9-1.3z" /><path className="o" d="M10 3.5v6L4.6 19.2a1 1 0 0 0 .9 1.3h13a1 1 0 0 0 .9-1.3L14 9.5v-6M8.5 3.5h7M7 15h10" /></>,
  journal: <><rect className="f" x="5" y="3.5" width="14" height="17" rx="2" /><rect className="o" x="5" y="3.5" width="14" height="17" rx="2" /><path className="o" d="M9 3.5v17M12 8h4M12 11.5h4" /></>,
  check: <><rect className="o" x="4" y="4" width="16" height="16" rx="4" /><path className="o" d="m8.5 12 2.5 2.5 4.5-5" /></>,
  cal: <><rect className="f" x="4" y="5" width="16" height="4.5" rx="1" /><rect className="o" x="4" y="5" width="16" height="15" rx="3" /><path className="o" d="M8 3v4M16 3v4M4 10h16" /></>,
  close: <path className="o" d="M6 6l12 12M18 6 6 18" />,
} as const;

export type GlyphName = keyof typeof G;

/** 一级栏目 → 图标 */
export const SECTION_GLYPH: Record<string, GlyphName> = {
  今日: "today", 复盘: "review", 模式: "mode", 个股: "stock", 研究: "research", 游资: "people", 我的: "mine", 设置: "settings",
};
/** 二级页面 → 图标（按地址） */
export const PAGE_GLYPH: Record<string, GlyphName> = {
  "/watch": "pulse", "/watch/personal": "today", "/intel": "news", "/calendar": "cal",
  "/shortline": "board", "/shortline/themes": "theme", "/shortline/review": "doc", "/shortline/history": "chart",
  "/modes": "mode", "/backtest": "flask",
  "/workbench": "stock",
  "/sectors": "research", "/my-reports": "doc",
  "/distillation": "people", "/player-analysis": "journal",
  "/my-stocks": "mine", "/observations": "bell", "/journal": "journal", "/journal/plans": "check",
  "/settings": "settings",
};

export function NavGlyph({ name, size = 20, className }: { name: GlyphName; size?: number; className?: string }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" className={cn("nav-glyph", className)}>{G[name]}</svg>;
}

/** 选中态的渐变，挂在外壳里一次 */
export function NavGlyphDefs() {
  return <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
    <defs>
      <linearGradient id="nav-glyph-on" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="hsl(var(--glyph-on-1))" /><stop offset="1" stopColor="hsl(var(--glyph-on-2))" />
      </linearGradient>
    </defs>
  </svg>;
}
