/**
 * 按入场那天的市场环境分组:当天收盘后的情绪档位,和这只票当时的板位。
 *
 * 两样都按**入场日**取(一轮 = 第一笔买入那天,补记 = 填的日期),读战法日线面板(entry_panel.ts),不联网:
 *   - 情绪:战法同一套 0–100 分、五档(冰点 / 低迷 / 中性 / 活跃 / 高潮),和「个人报告」的前日情绪同一把尺。
 *     不在自己交易过的日子里排名次:那样同一天在两个人手里会一个叫强、一个叫弱,做的天数少还分不出来。
 *   - 板位:那天收盘封着板的按连板数,碰过涨停没封住 = 炸板,其余 = 没碰涨停。
 *     短线上「买进当天炸板」和「当天没碰板」是两回事,分开算。
 * 🔴 面板里没有的日子(起点以前、缺档)归「没取到」,不当「没碰涨停」。
 * 🔴 入场那天的面板还没更新(每个交易日 17:30)的先不分;从期初持仓记起的不知道真实买入日,不分。
 * 首封时间、炸板次数、行业面板里没有:那天的定稿名单存过就补上显示,没存过就不写,都不参与分组。
 * 只读,不写盘。⛔ 这些数据不进任何 AI 提示词。
 */
import { promises as fs } from "node:fs";
import { safePath, type ServiceContext } from "../../service.ts";
import { UNCLASSIFIED, parsePool, type ZtStock } from "../review_tiers.ts";
import { dayMood, moods } from "./entry.ts";
import { entryPanel, quote } from "./entry_panel.ts";
import type { JournalRow } from "./rows.ts";
import { groupBy } from "./stats.ts";
import { computeJournal, loadJournalData } from "./view.ts";

/** 只看最近这么多笔(同复查清单) */
export const ENV_LIMIT = 500;

export const MOOD_GROUPS = [moods.hot, moods.warm, moods.neutral, moods.cold, moods.ice, "没取到"] as const;
export type MoodGroup = (typeof MOOD_GROUPS)[number];
export const BOARD_GROUPS = ["首板", "2板", "3板及以上", "炸板", "没碰涨停", "没取到"] as const;
export type BoardGroup = (typeof BOARD_GROUPS)[number];

export interface EnvRow {
  key: string; date: string;
  /** 入场那天收盘后的情绪档位;null = 不分,原因在 why */
  mood: MoodGroup | null;
  /** 情绪分 0–100 */
  score: number | null;
  /** 赚钱效应:前一天涨停的票,这天涨跌幅的中位数(%) */
  money_effect: number | null;
  /** 和 mood 一起为 null */
  board: BoardGroup | null;
  boards: number | null;
  first_seal: string | null;
  /** 炸板次数:涨停的是封住前炸开过几次,炸板的是当天炸了几次 */
  broken_times: number | null;
  /** 东财行业;那天没碰涨停、或没归类的是 null */
  industry: string | null;
  /** 不分组的原因:pending = 入场那天的收盘数据还没更新;opening = 从期初持仓记起,不知道真实买入日 */
  why: "pending" | "opening" | null;
}

type BoardInfo = Pick<EnvRow, "boards" | "first_seal" | "broken_times" | "industry"> & { board: BoardGroup };
const NONE = { boards: null, first_seal: null, broken_times: null, industry: null } as const;

/** 这只票入场那天的板位。停牌、不设涨跌幅、连板数数不全的说不清是哪一类,归「没取到」 */
export function boardOf(q: ReturnType<typeof quote>, detail?: ZtStock): BoardInfo {
  if (!q || q.zt === null || q.zb === null || (q.zt && !q.lb)) return { board: "没取到", ...NONE };
  if (!q.zt && !q.zb) return { board: "没碰涨停", ...NONE };
  const seen = { broken_times: detail?.broken_times ?? null, industry: detail?.industry && detail.industry !== UNCLASSIFIED ? detail.industry : null };
  if (!q.zt) return { board: "炸板", boards: null, first_seal: null, ...seen };
  return { board: q.lb === 1 ? "首板" : q.lb === 2 ? "2板" : "3板及以上", boards: q.lb, first_seal: detail?.first_seal ?? null, ...seen };
}

/** 那天的定稿涨停池 / 炸板池(取数层按日存的):代码 → 首封时间、炸板次数、行业。没存过 = 空 */
async function savedPool(ctx: ServiceContext, endpoint: "getTopicZTPool" | "getTopicZBPool", day: string): Promise<Map<string, ZtStock>> {
  const d8 = day.replaceAll("-", "");
  try {
    const doc = JSON.parse(await fs.readFile(safePath(ctx, "shortline", "day-pools", d8.slice(0, 4), `${d8}-${endpoint}.json`), "utf8"));
    if (doc?.endpoint !== endpoint || doc.date !== d8) return new Map();
    return new Map((parsePool({ data: { pool: doc.pool } }) ?? []).map((s) => [s.symbol, s]));
  } catch { return new Map(); }
}

const daysText = (days: readonly string[]) => `${days.slice(0, 3).join("、")}${days.length > 3 ? " 等" : ""}`;

/** `GET /view/journal_env` —— 交易日志「交易记录」「盈亏分析」用的入场日环境 */
export async function journalEnvironment(ctx: ServiceContext, _query: Record<string, string>, signal: AbortSignal) {
  const d = await loadJournalData(ctx);
  if (!d.settings.fees) return { available: false as const, reason: d.settings.problem ?? "交易日志设置有问题" };
  const recent = computeJournal(d, d.settings.fees).rows.slice(0, ENV_LIMIT);
  if (!recent.length) return { available: false as const, reason: "还没有交易记录" };
  const panel = await entryPanel(ctx, signal);
  if (!panel) return { available: false as const, reason: "全市场收盘数据还没准备好，情绪和板位暂时分不出来" };

  const byDate = new Map<string, JournalRow[]>();
  for (const r of recent) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
  const env = new Map<JournalRow, EnvRow>();
  const missing: string[] = [], noMood: string[] = [];
  let pending = 0, opening = 0, early = 0;
  for (const [date, group] of byDate) {
    const later = date > panel.last;
    const usable = later ? [] : group.filter((r) => !r.episode?.from_opening);
    for (const r of group) {
      if (usable.includes(r)) continue;
      const why = r.episode?.from_opening ? "opening" as const : "pending" as const;
      if (why === "opening") opening++; else pending++;
      env.set(r, { key: r.key, date, mood: null, score: null, money_effect: null, board: null, ...NONE, why });
    }
    if (!usable.length) continue;
    const day = (await panel.at(date, 1))?.day ?? null;
    if (!day) { if (date < panel.first) early += usable.length; else missing.push(date); }
    const { mood, index } = day ? dayMood(day.market) : { mood: null, index: null };
    if (day && !mood) noMood.push(date);
    const effect = day?.market.zt_premium;
    const quotes = usable.map((r) => day && quote(day, r.symbol));
    const sealed = quotes.some((q) => q?.zt) ? await savedPool(ctx, "getTopicZTPool", date) : null;
    const broken = quotes.some((q) => q?.zb) ? await savedPool(ctx, "getTopicZBPool", date) : null;
    usable.forEach((r, i) => {
      const q = quotes[i] ?? null;
      env.set(r, {
        key: r.key, date, mood: mood ? moods[mood] : "没取到", score: index,
        money_effect: typeof effect === "number" && Number.isFinite(effect) ? effect : null,
        ...boardOf(q, (q?.zt ? sealed : broken)?.get(r.symbol)), why: null,
      });
    });
  }

  const grouped = recent.filter((r) => env.get(r)!.why === null);
  const rank = (list: readonly string[]) => (k: string) => list.indexOf(k);
  const gaps: string[] = [];
  if (pending) gaps.push(`${pending} 笔的入场日还没有收盘数据（每个交易日 17:30 更新），更新后自动补上`);
  if (opening) gaps.push(`${opening} 笔从期初持仓记起，不知道真实买入日，不分情绪和板位`);
  if (early) gaps.push(`${early} 笔在 ${panel.first} 之前买入，全市场收盘数据从那天才有，更早的分不出来`);
  if (missing.length) gaps.push(`${missing.length} 天没有收盘数据（不是交易日，或那天的数据缺了）：${daysText(missing)}`);
  if (noMood.length) gaps.push(`${noMood.length} 天的情绪没算出来，只分了板位：${daysText(noMood)}`);
  return {
    available: true as const,
    rows: recent.map((r) => env.get(r)!),
    by_mood: groupBy(grouped, (r) => env.get(r)!.mood!, rank(MOOD_GROUPS)),
    by_board: groupBy(grouped, (r) => env.get(r)!.board!, rank(BOARD_GROUPS)),
    gaps,
    note: "按入场那天收盘后的情况分。情绪是 0–100 分，分冰点、低迷、中性、活跃、高潮五档，和战法、个人报告同一套算法；板位看那天收盘时这只票封着几板、炸板，还是没碰涨停。这是你自己的行为统计，不是对市场的预测。",
  };
}
