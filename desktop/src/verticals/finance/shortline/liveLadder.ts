/**
 * 实时连板天梯图的布局计算（纯函数，不引组件）：把「昨日梯队」按晋级目标分赛道，按此刻涨跌幅定高度，
 * 同高度横向错开，放不下的折成「另有 N 只」，翻绿太多的折成「另有 N 只翻绿」。画法在 LiveLadderPanel.tsx。
 *
 * 口径：
 * - 已封板：后端给了 at_limit（连续竞价、收盘后按涨停价判）就用它；后端不判的时段（集合竞价、午休等，at_limit = null）
 *   按板块涨跌停幅度和现价推算。跌停后端没有字段，一律推算。
 * - 缺价（没有今天的报价）的票不上图，只计数，不当成 0%。
 */
import type { LadderWatchRow } from "./watchTypes";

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
  /** 没有今天报价的只数 */
  missing: number;
}
export interface LiveLadderLayout {
  lanes: LadderLane[];
  total: number; priced: number; sealed: number; down: number; missing: number;
  /** 已封板的来源：field = 后端按涨停价判的；inferred = 全部按幅度推算；mixed = 两种都有；null = 没有可判的票 */
  sealedBy: "field" | "inferred" | "mixed" | null;
}

export interface LiveLadderOptions {
  /** 行情日期（判主板 ST 的幅度用） */
  date: string;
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
}

export const LADDER_TOP = 10;
export const LADDER_BOTTOM = -10;
/** 刻度：+10% 到 -10%，2% 一格 */
export const LADDER_TICKS = [10, 8, 6, 4, 2, 0, -2, -4, -6, -8, -10];
/** 涨跌幅 → 图上的纵向位置（0 顶、1 底），超出的夹在两头 */
export const ladderY = (pct: number) => (LADDER_TOP - Math.max(LADDER_BOTTOM, Math.min(LADDER_TOP, pct))) / (LADDER_TOP - LADDER_BOTTOM);

const defaultCols = (count: number) => (count <= 3 ? 1 : count <= 10 ? 2 : count <= 24 ? 3 : 4);

export function liveLadderLayout(rows: LadderWatchRow[], options: LiveLadderOptions): LiveLadderLayout {
  const { date, maxLanes = 6, gapPct = 1.3, greenFold = 6, colsOf = defaultCols } = options;
  const expanded = new Set(options.expanded ?? []);
  const levels = [...new Set(rows.map(r => r.boards))].sort((a, b) => b - a);
  const lanesWanted = Math.max(1, maxLanes);
  // 最高的几档并成一条：并进去的最低板位 = 第 lanesWanted 高的那一档
  const mergeFrom = levels.length > lanesWanted ? levels[levels.length - lanesWanted]! : null;
  const groups: { boards: number; merged: boolean; rows: LadderWatchRow[] }[] = [];
  for (const level of levels) {
    const inMerged = mergeFrom !== null && level >= mergeFrom;
    const key = inMerged ? mergeFrom! : level;
    let group = groups.find(x => x.boards === key);
    if (!group) groups.push(group = { boards: key, merged: inMerged, rows: [] });
    group.rows.push(...rows.filter(r => r.boards === level));
  }

  let fromField = 0, fromInfer = 0;
  const lanes = groups.map(({ boards, merged, rows: list }): LadderLane => {
    const key = merged ? `${boards}+` : String(boards);
    const sealed: LadderItem[] = [], down: LadderItem[] = [], floats: LadderItem[] = [];
    let missing = 0;
    for (const r of list) {
      if (!r.today || !fin(r.pct)) { missing += 1; continue; }
      const item: LadderItem = { code: r.code, name: r.name, boards: r.boards, sector: r.sector, tag: boardTag(r.code), pct: r.pct };
      const guess = inferLimit(r, date);
      if (r.at_limit === null) fromInfer += 1; else fromField += 1;
      const up = r.at_limit === null ? guess === "up" : r.at_limit;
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

    const cols = Math.max(1, colsOf(list.length));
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
    sealedBy: fromField + fromInfer === 0 ? null : fromInfer === 0 ? "field" : fromField === 0 ? "inferred" : "mixed",
  };
}
