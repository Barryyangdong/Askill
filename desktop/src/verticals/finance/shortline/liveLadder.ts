/**
 * 实时连板天梯图的布局计算（纯函数，不引组件）：把「昨日梯队」按晋级目标分赛道，按此刻涨跌幅定高度，
 * 同高度横向错开，放不下的折成「另有 N 只」，翻绿太多的折成「另有 N 只翻绿」。画法在 LiveLadderPanel.tsx。
 *
 * 口径：
 * - 在不在涨跌停价：后端按行情源给的当天涨跌停价判（limit），收盘后按涨停、炸板、跌停名单核对过；旧的回放没有这一项，按板块幅度推算。
 * - 已封板：后端给了 at_limit（连续竞价、收盘后）就用它；集合竞价、午休不判封没封，只写价位到没到涨停价。
 * - 没有对应行情日涨跌幅的票不上图，只计数，不当成 0%。
 */
import type { LadderWatchRow, WatchView } from "./watchTypes";

export type BoardTag = "" | "创" | "科" | "北";

const CHINEXT = /^30\d{4}$/;
const STAR = /^68[89]\d{3}$/;
const BEIJING = /^(?:[48]\d|92)\d{4}$/;
/** 主板 ST 从这一天起涨跌幅限制由 5% 改为 10% */
const MAIN_ST_TEN_FROM = "2026-07-06";

/** 一个字的板块角标：创业板 / 科创板 / 北交所；主板不标 */
export function boardTag(code: string): BoardTag {
  return CHINEXT.test(code) ? "创" : STAR.test(code) ? "科" : BEIJING.test(code) ? "北" : "";
}

/** 这只票这一天的涨跌停幅度（%）：创业板 / 科创板 20，北交所 30，主板 10（主板 ST 在 2026-07-06 之前 5） */
export function limitPctOf(code: string, name: string, date: string): number {
  const tag = boardTag(code);
  if (tag === "北") return 30;
  if (tag) return 20;
  return /ST/i.test(name) && date < MAIN_ST_TEN_FROM ? 5 : 10;
}

const fin = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const cent = (v: number) => Math.round(v * 100 + 1e-7) / 100;

/**
 * 按板块涨跌停幅度推算此刻在不在涨停价 / 跌停价上。
 * 有现价时由现价和涨跌幅还原昨收，再按「昨收 ×(1±幅度) 四舍五入到分」算出涨跌停价来比；只有涨跌幅时按幅度比（留 0.05 个点的舍入余量）。
 */
export function inferLimit(row: { code: string; name: string; price: number | null; pct: number | null }, date: string): "up" | "down" | null {
  if (!fin(row.pct)) return null;
  const limit = limitPctOf(row.code, row.name, date);
  if (fin(row.price) && row.price > 0 && row.pct > -100) {
    const prev = cent(row.price / (1 + row.pct / 100));
    if (row.price >= cent(prev * (1 + limit / 100)) - 1e-6) return "up";
    if (row.price <= cent(prev * (1 - limit / 100)) + 1e-6) return "down";
    return null;
  }
  return row.pct >= limit - 0.05 ? "up" : row.pct <= -(limit - 0.05) ? "down" : null;
}

export interface LadderItem {
  code: string; name: string; boards: number; sector: string; tag: BoardTag;
  /** 真实涨跌幅（%） */
  pct: number;
}
export interface LadderChip extends LadderItem {
  /** 0 = 刻度顶（+10%），1 = 刻度底（-10%） */
  y: number;
  /** 第几列（同高度重叠时往右错开） */
  col: number;
  /** 真实涨跌幅超出刻度，贴在顶 / 底 */
  clamped: boolean;
}
export interface LadderMore { y: number; items: LadderItem[] }
export interface LadderLane {
  key: string;
  /** 赛道名：「晋级 3 板」「晋级 7 板以上」 */
  title: string;
  /** 「昨日 2 板」「昨日 6 板以上」 */
  from: string;
  /** 这条赛道里昨日最低的板位 */
  boards: number;
  /** 最高几档并成的一条 */
  merged: boolean;
  total: number;
  cols: number;
  sealed: LadderItem[];
  down: LadderItem[];
  chips: LadderChip[];
  /** 横向放不下的，按高度聚成几处「另有 N 只」 */
  more: LadderMore[];
  /** 折叠起来的翻绿票（展开后为空） */
  greens: LadderItem[];
  /** 没有对应行情日涨跌幅的只数 */
  missing: number;
}
export interface LiveLadderLayout {
  lanes: LadderLane[];
  total: number; priced: number; sealed: number; down: number; missing: number;
  /** 已封板的来源：field = 后端判了封没封；price = 只看价位到没到当天涨停价；inferred = 全部按幅度推算；mixed = 有一部分按幅度推算；null = 没有可判的票 */
  sealedBy: "field" | "price" | "inferred" | "mixed" | null;
}

/** 休市时，昨日梯队相对的是最近交易日。只在此处认这一天的行情，不改全局的 today 标识。 */
export function ladderSession(v: WatchView | null) {
  const day = v?.quote_day;
  if (!v?.ladder || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day !== v.ladder.quote_date || !v.ladder.sample_date || v.ladder.sample_date >= day) return null;
  const frozen = v.trading_day === false || v.phase === "weekend";
  if (frozen ? day >= v.date : day !== v.date) return null;
  return { date: day, frozen, preOpen: !frozen && v.phase === "pre_open" };
}

/** 天梯和首屏速览用同一口径。无论报价是不是上一场的，都不能拿它冒充本场涨幅。 */
export function hasLadderChange(row: LadderWatchRow, session: LiveLadderOptions): row is LadderWatchRow & { pct: number } {
  if (session.preOpen || (!session.frozen && !row.today) || !fin(row.pct)) return false;
  const stamp = row.quote_time;
  return !!stamp && /^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp) && stamp.startsWith(session.date.replaceAll("-", ""));
}

export interface LiveLadderOptions {
  /** 行情日期（判主板 ST 的幅度用） */
  date: string;
  frozen?: boolean;
  preOpen?: boolean;
  /** 最多几条赛道；多出来的最高几档并成一条（默认 6） */
  maxLanes?: number;
  /** 两个标签竖向至少隔几个百分点才不算重叠（默认 1.3，约等于 320px 高的图上一个标签的高度） */
  gapPct?: number;
  /** 一条赛道里翻绿的超过这个数就折叠，只留跌得最深的这么多只（默认 6） */
  greenFold?: number;
  /** 已点开「翻绿」的赛道 key */
  expanded?: Iterable<string>;
  /** 赛道横向排几列（按只数）；默认 ≤3 只 1 列、≤10 只 2 列、≤24 只 3 列、其余 4 列 */
  colsOf?: (count: number) => number;
  /** 按赛道 key 指定列数（按容器宽度分配出来的，见 fitLiveLadder）；优先于 colsOf */
  cols?: Record<string, number>;
}

export const LADDER_TOP = 10;
export const LADDER_BOTTOM = -10;
/** 刻度：+10% 到 -10%，2% 一格 */
export const LADDER_TICKS = [10, 8, 6, 4, 2, 0, -2, -4, -6, -8, -10];
/** 纵轴矮时少写几个刻度字（格线照画）：相邻两个刻度字至少隔 13px；放不下 2% 一个就写 +10 / +4 / 0 / -4 / -10，再放不下只写 +10 / 0 / -10 */
export function ladderTickLabels(plotPx: number): number[] {
  const perPct = Math.max(0, plotPx - 28) / (LADDER_TOP - LADDER_BOTTOM);
  if (perPct * 2 >= 13) return LADDER_TICKS;
  if (perPct * 4 >= 13) return [10, 4, 0, -4, -10];
  return [10, 0, -10];
}
/** 涨跌幅 → 图上的纵向位置（0 顶、1 底），超出的夹在两头 */
export const ladderY = (pct: number) => (LADDER_TOP - Math.max(LADDER_BOTTOM, Math.min(LADDER_TOP, pct))) / (LADDER_TOP - LADDER_BOTTOM);

const defaultCols = (count: number) => (count <= 3 ? 1 : count <= 10 ? 2 : count <= 24 ? 3 : 4);

export interface LadderGroup { key: string; boards: number; merged: boolean; rows: LadderWatchRow[] }
/** 分赛道：按昨日板位从高到低；超过 maxLanes 条时最高几档并成一条 */
export function ladderGroups(rows: LadderWatchRow[], maxLanes = 6): LadderGroup[] {
  const levels = [...new Set(rows.map(r => r.boards))].sort((a, b) => b - a);
  const lanesWanted = Math.max(1, maxLanes);
  // 最高的几档并成一条：并进去的最低板位 = 第 lanesWanted 高的那一档
  const mergeFrom = levels.length > lanesWanted ? levels[levels.length - lanesWanted]! : null;
  const groups: LadderGroup[] = [];
  for (const level of levels) {
    const inMerged = mergeFrom !== null && level >= mergeFrom;
    const boards = inMerged ? mergeFrom! : level;
    let group = groups.find(x => x.boards === boards);
    if (!group) groups.push(group = { key: inMerged ? `${boards}+` : String(boards), boards, merged: inMerged, rows: [] });
    group.rows.push(...rows.filter(r => r.boards === level));
  }
  return groups;
}

export function liveLadderLayout(rows: LadderWatchRow[], options: LiveLadderOptions): LiveLadderLayout {
  const { date, maxLanes = 6, gapPct = 1.3, greenFold = 6, colsOf = defaultCols } = options;
  const expanded = new Set(options.expanded ?? []);
  const groups = ladderGroups(rows, maxLanes);

  let fromField = 0, fromPrice = 0, fromInfer = 0;
  const lanes = groups.map(({ key, boards, merged, rows: list }): LadderLane => {
    const sealed: LadderItem[] = [], down: LadderItem[] = [], floats: LadderItem[] = [];
    let missing = 0;
    for (const r of list) {
      if (!hasLadderChange(r, options)) { missing += 1; continue; }
      const item: LadderItem = { code: r.code, name: r.name, boards: r.boards, sector: r.sector, tag: boardTag(r.code), pct: r.pct };
      const guess = r.limit === undefined ? inferLimit(r, date) : r.limit;
      const atLimit = options.frozen ? null : r.at_limit;
      if (atLimit !== null) fromField += 1; else if (r.limit !== undefined) fromPrice += 1; else fromInfer += 1;
      const up = atLimit === null ? guess === "up" : atLimit;
      if (up) sealed.push(item);
      else if (guess === "down") down.push(item);
      else floats.push(item);
    }
    const byPct = (a: LadderItem, b: LadderItem) => b.pct - a.pct || a.code.localeCompare(b.code);
    sealed.sort((a, b) => b.boards - a.boards || byPct(a, b));
    down.sort(byPct);
    floats.sort(byPct);

    // 翻绿太多：只留跌得最深的 greenFold 只在图上，其余折起来
    const reds = floats.filter(x => x.pct >= 0), allGreens = floats.filter(x => x.pct < 0);
    const fold = allGreens.length > greenFold && !expanded.has(key);
    const greens = fold ? allGreens.slice(0, allGreens.length - greenFold) : [];
    const drawn = fold ? [...reds, ...allGreens.slice(allGreens.length - greenFold)] : floats;

    const cols = Math.max(1, Math.floor(options.cols?.[key] ?? colsOf(list.length)));
    const lastAt: number[] = Array.from({ length: cols }, () => Infinity);
    const chips: LadderChip[] = [];
    const more: (LadderMore & { at: number })[] = [];
    for (const item of drawn) {
      const at = Math.max(LADDER_BOTTOM, Math.min(LADDER_TOP, item.pct));
      const col = lastAt.findIndex(prev => prev - at >= gapPct);
      if (col >= 0) {
        lastAt[col] = at;
        chips.push({ ...item, y: ladderY(at), col, clamped: at !== item.pct });
        continue;
      }
      const cluster = more.at(-1);
      if (cluster && cluster.at - at < gapPct) cluster.items.push(item);
      else more.push({ at, y: ladderY(at), items: [item] });
    }
    return {
      key, boards, merged, total: list.length, cols, sealed, down, chips, greens, missing,
      title: `晋级 ${boards + 1} 板${merged ? "以上" : ""}`, from: `昨日 ${boards} 板${merged ? "以上" : ""}`,
      more: more.map(({ y, items }) => ({ y, items })),
    };
  });

  const sum = (pick: (l: LadderLane) => number) => lanes.reduce((n, l) => n + pick(l), 0);
  const missing = sum(l => l.missing);
  return {
    lanes, total: rows.length, priced: rows.length - missing, missing,
    sealed: sum(l => l.sealed.length), down: sum(l => l.down.length),
    sealedBy: fromInfer ? (fromField + fromPrice ? "mixed" : "inferred") : fromPrice ? "price" : fromField ? "field" : null,
  };
}

/** 尺寸（px）：左侧刻度栏、一列标签（并成一条的赛道要多写板位）、「另有 N 只」的留白、一个标签占的高度（含间隙）、图上下的留白 */
export const LADDER_AXIS_PX = 44;
export const LADDER_GUTTER_PX = 44;
export const LADDER_CHIP_PX = 20;
export const LADDER_PLOT_PAD_PX = 14;
/** 一列最宽分到多少（再宽就留白，不把标签拉得很长） */
export const LADDER_COL_MAX_PX = 220;
/** 一条赛道最窄压到多少 */
export const LADDER_LANE_MIN_PX = 80;
export const ladderColPx = (merged: boolean) => (merged ? 144 : 116);
/**
 * 压窄后一列最少留多宽：标签里不写涨幅（高度已经是涨幅，悬停有全文）时，四个字的名称加板块角标（并成一条的赛道再加「N板」）刚好放得下。
 * 「另有 N 只」的留白另算，不从这里面扣。
 */
export const ladderColMinPx = (merged: boolean) => (merged ? 104 : LADDER_LANE_MIN_PX);
/** 按图的实际高度（去掉上下留白后的 px）算防重叠间隔：一个标签的高度折合几个百分点 */
export const ladderGapPct = (plotPx: number) => LADDER_CHIP_PX / (Math.max(40, plotPx) / (LADDER_TOP - LADDER_BOTTOM));

export interface LaneSize { cols: number; width: number; gutter: number;
  /** 这条赛道被压窄了，一列放不下完整的标签：标签里不写涨幅，名称照样写全 */
  compact: boolean }
/**
 * 按容器宽度给各赛道分列数和宽度：每条先给 1 列，再把余下的宽度一列一列加给「每列只数最多」的赛道（不超过它按只数想要的列数），
 * 最后把零头按列数摊给各赛道（每列有上限）。总宽不超过容器；每条 1 列都放不下时按比例压窄，压到每条 LADDER_LANE_MIN_PX 为止（再窄才横向滚动）。
 */
export function ladderLaneSizes(lanes: { count: number; merged: boolean; gutter: boolean }[], width: number): LaneSize[] {
  const sizes: LaneSize[] = lanes.map(l => ({ cols: 1, width: 0, gutter: l.gutter ? LADDER_GUTTER_PX : 0, compact: false }));
  const colPx = lanes.map(l => ladderColPx(l.merged));
  const need = () => sizes.reduce((n, s, i) => n + s.cols * colPx[i]! + s.gutter, 0);
  const room = Math.max(0, Math.floor(width) - LADDER_AXIS_PX);
  for (;;) {
    let best = -1, load = 0;
    lanes.forEach((l, i) => {
      const s = sizes[i]!;
      if (s.cols >= defaultCols(l.count) || need() + colPx[i]! > room) return;
      if (l.count / s.cols > load) { load = l.count / s.cols; best = i; }
    });
    if (best < 0) break;
    sizes[best]!.cols += 1;
  }
  // 每条 1 列也放不下（窄屏、每条都要留白）：按比例压窄，名称放不下的省略；压到 LADDER_LANE_MIN_PX 为止，再窄才横向滚动
  if (need() > room) {
    const ratio = room / need();
    // 「另有 N 只」的留白不参与压缩（标签的宽度是赛道宽度减掉它，压了它名称就被截断）
    sizes.forEach((s, i) => {
      s.width = Math.max(s.cols * ladderColMinPx(lanes[i]!.merged) + s.gutter, Math.floor((s.cols * colPx[i]! + s.gutter) * ratio));
      s.compact = (s.width - s.gutter) / s.cols < colPx[i]!;
    });
    return sizes;
  }
  const totalCols = sizes.reduce((n, s) => n + s.cols, 0);
  const spare = Math.max(0, room - need());
  sizes.forEach((s, i) => {
    const extra = Math.min(Math.floor(spare * s.cols / totalCols), s.cols * (LADDER_COL_MAX_PX - colPx[i]!));
    s.width = s.cols * colPx[i]! + s.gutter + Math.max(0, extra);
  });
  return sizes;
}

export interface LiveLadderFit { layout: LiveLadderLayout; sizes: LaneSize[]; total: number; gapPct: number }
/**
 * 按容器的实际宽度和图的实际高度排版：先不留「另有 N 只」的留白排一遍，哪条赛道横向放不下就给它留白、重新分列，直到不再变化。
 * width = 容器宽度（px），plotHeight = 图区高度（px，含上下留白）。
 */
export function fitLiveLadder(rows: LadderWatchRow[], options: Omit<LiveLadderOptions, "gapPct" | "cols" | "colsOf"> & { width: number; plotHeight: number }): LiveLadderFit {
  // 面板很窄、压到每条的最小宽度还是超宽时，少分几条赛道（最高几档多并一些），到 LADDER_LANES_MIN 条为止；再窄才横向滚动
  const wanted = Math.max(1, options.maxLanes ?? 6);
  for (let lanes = wanted; ; lanes--) {
    const fit = fitLanes(rows, { ...options, maxLanes: lanes });
    if (fit.total <= options.width || lanes <= Math.min(wanted, LADDER_LANES_MIN)) return fit;
  }
}
export const LADDER_LANES_MIN = 2;
function fitLanes(rows: LadderWatchRow[], options: Omit<LiveLadderOptions, "gapPct" | "cols" | "colsOf"> & { width: number; plotHeight: number }): LiveLadderFit {
  const { width, plotHeight, ...rest } = options;
  const plotPx = plotHeight - 2 * LADDER_PLOT_PAD_PX;
  const gapPct = ladderGapPct(plotPx);
  // 下半轴每多容得下一行，就多展示一只翻绿样本。零轴附近留一行给涨平股。
  const greenFold = rest.greenFold ?? Math.max(6, Math.floor(plotPx / 2 / LADDER_CHIP_PX) - 1);
  const groups = ladderGroups(rows, rest.maxLanes);
  const gutter = groups.map(() => false);
  for (let round = 0; ; round++) {
    const sizes = ladderLaneSizes(groups.map((g, i) => ({ count: g.rows.length, merged: g.merged, gutter: gutter[i]! })), width);
    const layout = liveLadderLayout(rows, { ...rest, greenFold, gapPct, cols: Object.fromEntries(groups.map((g, i) => [g.key, sizes[i]!.cols])) });
    const missing = layout.lanes.map((l, i) => l.more.length > 0 && !gutter[i]);
    if (!missing.some(Boolean) || round >= groups.length + 1) {
      return { layout, sizes, gapPct, total: LADDER_AXIS_PX + sizes.reduce((n, s) => n + s.width, 0) };
    }
    missing.forEach((m, i) => { if (m) gutter[i] = true; });
  }
}
