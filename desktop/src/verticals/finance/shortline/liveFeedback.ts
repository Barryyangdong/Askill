/**
 * 盯盘「昨日涨停 · 分板位反馈」的计算（纯函数，不引组件）：昨日涨停股按昨日板位分组，看此刻各落在哪一档。
 * 和复盘「昨日强势股分板位反馈」同一套分档（取数层 shortline_facts.py 的 feedback_matrix：晋级涨停 / 收红 / 小跌 / 跌超5% / 跌停），
 * 区别是用盯盘 3 秒一轮的逐只报价现算，09:15 集合竞价一开始就有，不用等收盘：
 * - 集合竞价：按竞价价位，五档写成 涨停 / 高开 / 平低开 / 低开超5% / 跌停，最后一列是高开率（含竞价涨停）；
 *   09:20 前还能撤单，价位会变；
 * - 盘中：按此刻价位，涨停 / 红盘 / 小跌 / 跌超5% / 跌停，晋级率 = 此刻在涨停价的占比，收盘前会变；
 * - 收盘后、休市：按收盘价，晋级 / 收红 / 小跌 / 跌超5% / 跌停。涨跌停由后端按涨停、炸板、跌停名单核对过，和复盘那张同一口径（17:00 名单才定稿）。
 * 在不在涨跌停价：后端按行情源给的当天涨跌停价判（row.limit）；旧数据没有这一项时按板块幅度推算（inferLimit，和实时连板天梯同一套）。
 * 没有行情日报价的票不进格子，单独计数，不当成 0%。只含昨日涨停股，不含昨日炸板（和复盘定稿口径一致）。
 */
import { hasLadderChange, inferLimit, ladderSession } from "./liveLadder.ts";
import type { FeedbackCell, FeedbackDetail } from "./types.ts";
import type { LadderWatchRow, WatchView } from "./watchTypes.ts";

/** 复盘那张表的五档（键名和取数层一致，格子、明细按它对） */
export const FEEDBACK_GROUPS = ["晋级涨停", "收红", "小跌", "跌超5%", "跌停"] as const;
export type FeedbackGroup = (typeof FEEDBACK_GROUPS)[number];

export type FeedbackStage = "pre" | "auction" | "live" | "closed";
export const FEEDBACK_STAGE_TEXT: Record<FeedbackStage, string> = { pre: "盘前", auction: "集合竞价", live: "盘中", closed: "收盘" };

/** 各时段的列名和最后一列：竞价时还谈不上「晋级」，按竞价价位写高开、低开 */
export const FEEDBACK_LABELS: Record<Exclude<FeedbackStage, "pre">, { cols: Record<FeedbackGroup, string>; rate: string }> = {
  auction: { cols: { 晋级涨停: "涨停", 收红: "高开", 小跌: "平低开", "跌超5%": "低开超5%", 跌停: "跌停" }, rate: "高开率" },
  live: { cols: { 晋级涨停: "涨停", 收红: "红盘", 小跌: "小跌", "跌超5%": "跌超5%", 跌停: "跌停" }, rate: "晋级率" },
  closed: { cols: { 晋级涨停: "晋级", 收红: "收红", 小跌: "小跌", "跌超5%": "跌超5%", 跌停: "跌停" }, rate: "晋级率" },
};

export interface LiveFeedback {
  stage: FeedbackStage;
  /** 行情日（休市时是上一个交易日） */
  date: string;
  /** 昨日梯队是哪天的涨停 */
  sample_date: string;
  /** 休市：读数是上一个交易日收盘的 */
  frozen: boolean;
  /** 板位（首板、2板…），从低到高 */
  tiers: string[];
  /** 板位 → 五档家数、合计、最后一列（竞价是高开率，其余是晋级率）。合计只数有行情的 */
  matrix: Record<string, FeedbackCell>;
  /** 板位 → 昨日涨停多少只（含还没行情的） */
  totals: Record<string, number>;
  /** 逐只明细，涨幅从低到高（复盘先看死在哪） */
  details: FeedbackDetail[];
  /** 昨日涨停总数、进了格子的、没有行情日报价的 */
  total: number; priced: number; missing: number;
  /** 涨跌停里有几只是按幅度推算的（旧数据没有 limit 时） */
  inferred: number;
}

export const tierOf = (boards: number): string => (boards <= 1 ? "首板" : `${boards}板`);

/** 这只票此刻在不在涨停价 / 跌停价：有后端字段用字段，没有时按幅度推算 */
export function limitOf(row: LadderWatchRow, date: string): { limit: "up" | "down" | null; inferred: boolean } {
  if (row.limit !== undefined) return { limit: row.limit, inferred: false };
  return { limit: inferLimit(row, date), inferred: true };
}

/** 分档：和取数层 _result 同一顺序（涨停 → 跌停 → 跌超 5% → 红 / 不红） */
export function groupOf(pct: number, limit: "up" | "down" | null): FeedbackGroup {
  if (limit === "up") return "晋级涨停";
  if (limit === "down") return "跌停";
  if (pct <= -5) return "跌超5%";
  return pct > 0 ? "收红" : "小跌";
}

const emptyCell = (): FeedbackCell => ({ 晋级涨停: 0, 收红: 0, 小跌: 0, "跌超5%": 0, 跌停: 0, 合计: 0, 晋级率: null });
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * 轮询（或回放帧拼出的轮询）→ 矩阵。梯队没取到、梯队和行情日对不上时 null（面板写原因）；
 * 盘前（stage = pre）只有各板位的只数，格子全空。
 */
export function liveFeedback(v: WatchView | null): LiveFeedback | null {
  const session = ladderSession(v);
  if (!v?.ladder || !session) return null;
  const stage: FeedbackStage = session.frozen || v.phase === "closed" ? "closed" : session.preOpen ? "pre" : v.phase === "auction" ? "auction" : "live";
  const totals: Record<string, number> = {};
  const matrix: Record<string, FeedbackCell> = {};
  const details: FeedbackDetail[] = [];
  let missing = 0, inferred = 0;
  for (const row of v.ladder.rows) {
    const tier = tierOf(row.boards);
    totals[tier] = (totals[tier] ?? 0) + 1;
    const cell = matrix[tier] ??= emptyCell();
    if (stage === "pre" || !hasLadderChange(row, session)) { missing += 1; continue; }
    const lim = limitOf(row, session.date);
    if (lim.inferred && lim.limit) inferred += 1;
    const group = groupOf(row.pct, lim.limit);
    cell[group] += 1;
    cell.合计 += 1;
    details.push({ code: row.code, name: row.name, board: row.boards, prev_tier: tier, ret: row.pct, result: group, sector: row.sector });
  }
  for (const cell of Object.values(matrix)) {
    const hit = stage === "auction" ? cell.晋级涨停 + cell.收红 : cell.晋级涨停;
    cell.晋级率 = cell.合计 ? round3(hit / cell.合计) : null;
  }
  const tiers = Object.keys(totals).sort((a, b) => boardsOf(a) - boardsOf(b));
  details.sort((a, b) => a.ret - b.ret || a.code.localeCompare(b.code));
  return {
    stage, date: session.date, sample_date: v.ladder.sample_date, frozen: session.frozen,
    tiers, matrix, totals, details, total: v.ladder.rows.length, priced: details.length, missing, inferred,
  };
}

const boardsOf = (tier: string) => (tier === "首板" ? 1 : parseInt(tier, 10) || 99);

/** 全体一行：五档合计和最后一列（首屏速览、一句话用） */
export function feedbackTotals(f: LiveFeedback): FeedbackCell {
  const all = emptyCell();
  for (const cell of Object.values(f.matrix)) {
    for (const g of FEEDBACK_GROUPS) all[g] += cell[g];
    all.合计 += cell.合计;
  }
  const hit = f.stage === "auction" ? all.晋级涨停 + all.收红 : all.晋级涨停;
  all.晋级率 = all.合计 ? round3(hit / all.合计) : null;
  return all;
}
