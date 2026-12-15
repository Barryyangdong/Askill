/**
 * 题材页的读数规则（纯函数，有单测）：页头格局条的一句话、右栏每章开头的一句话和关键读数、沉浸式顶栏每个场景的短读数。
 * 都是按固定规则拼出来的事实描述，不是判断；缺数的段不写，不把缺数写成 0。
 */
import type { RotationTheme, ThemeNode } from "./types.ts";
import type { ThemeChapterId } from "./themeBoard.ts";

export interface ThemeStat { label: string; text: string; tone?: "up" | "down"; title?: string }
export interface ThemeReadout { sentence: string; short: string; stats: ThemeStat[] }
const EMPTY: ThemeReadout = { sentence: "", short: "", stats: [] };

export const LANDSCAPE_RULE =
  "按当日涨停只数排题材（同花顺涨停原因拆标签）：第一名记主线、第二名记次线，括号里是轮动状态；「新出现」= 窗口内首次出现，「回流」= 中断后又回来，「退下」= 前一交易日有涨停、当日没有。";

export const CHAPTER_RULES: Record<ThemeChapterId, string> = {
  trend: "涨停、首板、连板、最高板取自当日题材事件树；没进事件树的题材用轮动矩阵的只数和最高板。延续率 = 前一交易日题材内涨停股当日仍涨停的比例。",
  members: "当日事件树、连板天梯和管理名单里归到这个题材的股票，按板位排。",
  drivers: "来自当日涨停原因标签（源站编辑归因，不是公司确认）。",
  news: "题材内股票在样本日的公告和资讯，按时间排。",
  outlook: "样本日之前写下的预期，和样本日的实测对照。",
};

/** 「093000」→「09:30」 */
export function sealClock(t: string | null | undefined): string | null {
  const digits = String(t ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `${digits.slice(0, 2)}:${digits.slice(2, 4)}` : null;
}

const byToday = (a: RotationTheme, b: RotationTheme) => b.today - a.today || b.streak - a.streak || a.tag.localeCompare(b.tag, "zh-CN");
const shortStatus = (s: string) => s.replace("窗口内首次出现", "新出现");

/**
 * 页头格局条：rows = 轮动矩阵当日的题材（窗口最后一天是复盘日），tree = 当日题材事件树。两份都缺就什么都不写。
 */
export function landscapeReadout(rows: readonly RotationTheme[] | null | undefined, tree: readonly ThemeNode[] | null | undefined): ThemeReadout {
  const active = [...(rows ?? [])].filter(t => t.today > 0).sort(byToday);
  const nodes = [...(tree ?? [])].sort((a, b) => b.limit_up - a.limit_up);
  if (!active.length && !nodes.length) return EMPTY;
  const [main, second] = active.length
    ? active.map(t => ({ tag: t.tag, count: t.today, status: shortStatus(t.status) }))
    : nodes.map(t => ({ tag: t.tag, count: t.limit_up, status: t.state }));
  const fresh = active.filter(t => t.status.includes("首次出现")).map(t => t.tag);
  const back = active.filter(t => t.status.includes("回流")).length;
  const gone = (rows ?? []).filter(t => t.today === 0 && (t.series.at(-2) ?? 0) > 0).length;
  const lasting = active.filter(t => t.streak >= 2 && !t.streak_partial).length;
  const top = nodes.length
    ? nodes.reduce((best, t) => (t.highest > best.highest ? t : best), nodes[0]!)
    : active.reduce<{ tag: string; highest: number } | null>((best, t) => {
        const h = t.highest.at(-1) ?? null;
        return h != null && (!best || h > best.highest) ? { tag: t.tag, highest: h } : best;
      }, null);
  const count = active.length || nodes.length;
  const parts = [
    `${count} 个题材有涨停`,
    main ? `主线 ${main.tag} ${main.count} 只${main.status ? `（${main.status}）` : ""}${second ? `，次线 ${second.tag} ${second.count} 只` : ""}` : "",
    fresh.length ? `新出现 ${fresh.slice(0, 2).join("、")}${fresh.length > 2 ? ` 等 ${fresh.length} 个` : ""}` : "",
    back ? `回流 ${back} 个` : "",
    gone ? `退下 ${gone} 个` : "",
  ].filter(Boolean);
  const stats: ThemeStat[] = [
    { label: "有涨停题材", text: `${count} 个` },
    ...(main ? [{ label: "主线", text: `${main.tag} ${main.count}`, tone: "up" as const, title: main.status }] : []),
    ...(top && top.highest > 1 ? [{ label: "最高板", text: `${top.highest} 板`, title: top.tag }] : []),
    ...(active.length ? [{ label: "持续 ≥2 天", text: `${lasting} 个` }] : []),
  ];
  return { sentence: parts.join("；") + "。", short: main ? `${main.tag} ${main.count}` : `${count} 个`, stats: stats.slice(0, 4) };
}

/** 题材强度：当日涨停只数前几名（事件树优先，没有就用轮动矩阵） */
export interface StrengthRow { tag: string; count: number; note: string }
export function strengthRows(rows: readonly RotationTheme[] | null | undefined, tree: readonly ThemeNode[] | null | undefined, limit = 10): StrengthRow[] {
  if (tree?.length) return [...tree].sort((a, b) => b.limit_up - a.limit_up).slice(0, limit)
    .map(t => ({ tag: t.tag, count: t.limit_up, note: `${t.state}${t.highest >= 2 ? ` · 最高 ${t.highest} 板` : ""}` }));
  return [...(rows ?? [])].filter(t => t.today > 0).sort(byToday).slice(0, limit)
    .map(t => ({ tag: t.tag, count: t.today, note: shortStatus(t.status) }));
}

export interface ThemeChapterInput {
  /** 当日事件树里的这个题材（没进事件树为空） */
  node: ThemeNode | null;
  /** 轮动矩阵 / 自管题材趋势在样本日的只数和最高板 */
  count: number | null;
  highest: number | null;
  status: string | null;
  members: { code: string; name: string; boards: number; first_seal: string | null }[];
  /** 写了涨停原因的股票数 */
  reasons: number;
  /** 样本日前写下的预期原文（没写为空） */
  expectation: string | null;
}

export function themeChapterReadout(id: ThemeChapterId, x: ThemeChapterInput): ThemeReadout {
  const count = x.node?.limit_up ?? x.count;
  const highest = x.node?.highest ?? x.highest;
  if (id === "trend") {
    if (count == null) return EMPTY;
    const split = x.node ? `（首板 ${x.node.first_boards}、连板 ${x.node.consec_boards}）` : "";
    const sentence = [`涨停 ${count} 只${split}`, highest && highest > 1 ? `最高 ${highest} 板` : "", x.status ?? ""].filter(Boolean).join("，");
    const stats: ThemeStat[] = [
      { label: "涨停", text: `${count}`, tone: count ? "up" : undefined },
      ...(highest != null ? [{ label: "最高板", text: `${highest}` }] : []),
      ...(x.node ? [{ label: "炸板", text: `${x.node.broken}` }] : []),
      ...(x.node?.continuation_rate != null ? [{ label: "延续率", text: `${Math.round(x.node.continuation_rate * 100)}%`, title: `前一交易日 ${x.node.prev_members} 只，当日仍涨停 ${x.node.prev_still_up} 只` }] : []),
    ];
    return { sentence: sentence + "。", short: `${count} 只`, stats };
  }
  if (id === "members") {
    if (!x.members.length) return EMPTY;
    const lead = x.members[0]!;
    const first = x.members.map(m => m.first_seal).filter((s): s is string => Boolean(s)).sort()[0];
    const parts = [`${x.members.length} 只涨停样本`, lead.boards > 1 ? `最高 ${lead.boards} 板 ${lead.name}` : "", sealClock(first) ? `最早首封 ${sealClock(first)}` : ""];
    return { sentence: parts.filter(Boolean).join("，") + "。", short: `${x.members.length} 只`, stats: [] };
  }
  if (id === "drivers") {
    if (!x.members.length) return EMPTY;
    return { sentence: `${x.members.length} 只里 ${x.reasons} 只写了涨停原因。`, short: x.reasons ? `${x.reasons} 条` : "", stats: [] };
  }
  if (id === "outlook") {
    return x.expectation
      ? { sentence: `该日预期笔记（不计入验证）：${x.expectation.length > 40 ? x.expectation.slice(0, 40) + "…" : x.expectation}`, short: "已写", stats: [] }
      : { sentence: "该日还没有预期笔记。", short: "未写", stats: [] };
  }
  return EMPTY;
}
