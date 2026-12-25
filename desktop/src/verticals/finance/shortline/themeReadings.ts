/**
 * 题材页的读数规则（纯函数，有单测）：页头格局条、题材强度、右栏每章开头的一句话和关键读数、看板顶栏每个场景的短读数。
 * 都是按固定规则拼出来的事实描述，不是判断；缺数的段不写，不把缺数写成 0。
 */
import { isFading, isMain, type LineDay, type LineFacts, type LineFollow, type LineRow } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import type { ThemeChapterId } from "./themeBoard.ts";

export interface ThemeStat { label: string; text: string; tone?: "up" | "down"; title?: string }
export interface ThemeReadout { sentence: string; short: string }
const EMPTY: ThemeReadout = { sentence: "", short: "" };

export const LANDSCAPE_RULE =
  "主线 = 当天只数最多的那条线，至少 5 只，或者至少 3 只且占当天涨停的一成以上；达不到就写「没有成规模的线」，不硬凑。「其次」列今天 2 只以上的，「退下」列昨天 2 只以上、今天没了或只剩 1 只的。收购、定增、回购、央企这类公司自己的事和属性不算方向。";

export const CHAPTER_RULES: Record<ThemeChapterId, string> = {
  trend: "只数、首板、连板、最高板、首封都按当天的连板天梯数，一只票在一条线里只数一次。「今天新添」= 昨天不在这条线里的涨停股。「昨日延续」= 前一个交易日这条线的涨停股，今天还涨停的有几只（不限今天的原因写的是什么）。「炸板」= 前一个交易日这条线的涨停股，今天又冲过板没封住的有几只。走势是当天涨停的这些票（最多前 30 只）往前 20 天的平均，它们今天都涨停了，线尾本来就往上翘：只看它们是从低位起来的还是已经涨过一大段，不能当题材指数看。",
  members: "当天连板天梯里涨停原因带这条线任何一个标签的股票。按板位排，同板位的先封板的在前。封单、成交额、流通市值是当天收盘后的数。",
  drivers: "当日涨停原因原文，来自同花顺涨停揭秘（编辑归因，不是公司确认）。",
  news: "题材内股票在样本日的公告和资讯，按时间排。",
  outlook: "样本日之前写下的预期，和样本日的实测对照。",
};

/** 「093000」→「09:30」 */
export function sealClock(t: string | null | undefined): string | null {
  const digits = String(t ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `${digits.slice(0, 2)}:${digits.slice(2, 4)}` : null;
}
export const shortStatus = (s: string) => s.replace("窗口内首次出现", "新出现").replace(/（.*）$/, "").replace(/^窗口内前几天有缺数.*$/, "").replace(/^昨天缺数.*$/, "");
export const percent = (v: number | null | undefined) => v == null ? null : `${Math.round(v * 100)}%`;
const boardsOf = (n: number) => n > 1 ? `${n} 板` : "首板";

/** 梯队的形状：最高几板，往下哪一层空着。boards = 这条线每只涨停股的板数 */
export function ladderShape(boards: readonly number[]): string {
  if (!boards.length) return "";
  const has = new Set(boards.map(b => Math.max(1, b))), top = Math.max(...has);
  if (top === 1) return boards.length > 1 ? "全是首板，没有连板" : "只有 1 只首板";
  if (has.size === 1) return `只有 ${top} 板，下面没有跟上的`;
  const empty = Array.from({ length: top - 2 }, (_, i) => i + 2).filter(b => !has.has(b));
  const run = empty.length > 2 && empty.at(-1)! - empty[0]! === empty.length - 1;
  return [`最高 ${top} 板`, empty.length ? `${run ? `${empty[0]} 到 ${empty.at(-1)}` : empty.join("、")} 板空着` : top > 2 ? "往下每一层都有" : "", has.has(1) ? "" : "没有新首板"].filter(Boolean).join("，");
}

/** 主线：只数最多的、不是公司自己的事、而且真成规模的那条。行已按当天只数排好 */
export function mainLine(rows: readonly LineRow[] | null | undefined, total: number | null | undefined): LineRow | null {
  const top = (rows ?? []).find(r => !r.event && r.today > 0);
  return top && isMain(top.today, total ? top.today / total : null) ? top : null;
}

export interface Landscape extends ThemeReadout {
  stats: ThemeStat[];
  /** 成规模的第一条线；没有为空 */
  main: LineRow | null;
  /** 主线之外今天 2 只以上的线（没有主线时，只数最多的也在这里） */
  rest: LineRow[];
  /** 昨天 2 只以上、今天没了或只剩 1 只的线（少了 2 只以上才算） */
  gone: LineRow[];
}

/** 页头格局条。rows = 题材线排行（最后一天是复盘日），today = 复盘日的涨停名单 */
export function landscapeReadout(rows: readonly LineRow[] | null | undefined, today: LineDay | null | undefined): Landscape {
  if (!rows || !today?.available) return { ...EMPTY, stats: [], main: null, rest: [], gone: [] };
  const main = mainLine(rows, today.total);
  const real = rows.filter(r => !r.event);
  const rest = real.filter(r => r !== main && r.today >= 2);
  const gone = real.filter(isFading).sort((a, b) => (b.prev ?? 0) - (a.prev ?? 0));
  const best = Math.max(0, ...today.stocks.map(s => s.boards)), tops = today.stocks.filter(s => s.boards === best);
  const list = (items: LineRow[], n: number, text: (r: LineRow) => string) => items.slice(0, n).map(text).join("、") + (items.length > n ? ` 等 ${items.length} 条` : "");
  const lead = main?.leaders[0];
  const parts = [
    main ? [`主线 ${main.tag} ${main.today} 只`, main.share != null ? `占 ${today.total} 只涨停的 ${percent(main.share)}` : "", main.prev != null ? `昨天 ${main.prev} 只` : "",
      shortStatus(main.status), lead && lead.boards > 1 ? `最高 ${lead.boards} 板 ${lead.name}` : ""].filter(Boolean).join("，")
      : today.total ? `${today.total} 只涨停里没有成规模的线${rest[0] ? `，最多的 ${rest[0].tag} 也只有 ${rest[0].today} 只` : ""}` : "当天没有涨停",
    rest.length > (main ? 0 : 1) ? `其次 ${list(main ? rest : rest.slice(1), 4, r => `${r.tag} ${r.today}`)}` : "",
    gone.length ? `退下 ${list(gone, 3, r => `${r.tag} ${r.prev}→${r.today}`)}` : "",
  ].filter(Boolean);
  const wide = real.filter(r => r.today >= 2).length;
  const stats: ThemeStat[] = [
    { label: "当天涨停", text: `${today.total} 只` },
    { label: "主线", text: main ? `${main.tag} ${main.today}` : "没有", ...(main ? { tone: "up" as const, title: main.status } : {}) },
    ...(best > 1 ? [{ label: "最高板", text: `${best} 板 ${tops[0]!.name}${tops.length > 1 ? ` 等 ${tops.length} 只` : ""}`, title: tops.map(s => s.name).join("、") }] : []),
    { label: "2 只以上的线", text: `${wide} 条` },
  ];
  return { main, rest, gone, sentence: parts.join("；") + "。", short: main ? `${main.tag} ${main.today}` : "没有主线", stats };
}

/** 龙头几板；全是首板时写「都是首板」 */
export function leadNote(r: Pick<LineRow, "today" | "leaders">): string {
  const lead = r.leaders[0];
  return !r.today || !lead ? "" : lead.boards > 1 ? `${lead.name} ${lead.boards} 板` : r.today > 1 ? "都是首板" : `${lead.name} 首板`;
}
/** 一行下面的小字：龙头 + 状态 */
export const rowNote = (r: Pick<LineRow, "today" | "status" | "leaders">): string => [leadNote(r), shortStatus(r.status)].filter(Boolean).join(" · ");

/** 题材强度：当日涨停只数前几条线（公司自己的事不算），旁边写龙头几板；连续几天在矩阵里看 */
export interface StrengthRow { tag: string; count: number; note: string }
export function strengthRows(rows: readonly LineRow[] | null | undefined, limit = 10): StrengthRow[] {
  return (rows ?? []).filter(r => r.today > 0 && !r.event).slice(0, limit).map(r => ({ tag: r.tag, count: r.today, note: leadNote(r) }));
}

export interface ThemeChapterInput {
  /** 样本日这条线的事实；天梯没取到为空 */
  facts: LineFacts | null;
  /** 昨天不在这条线里、今天新添的只数；前一天的名单没有时为空 */
  fresh: number | null;
  follow: LineFollow | null;
  members: { code: string; name: string; boards: number; first_seal: string | null }[];
  /** 写了涨停原因的股票数 */
  reasons: number;
  /** 样本日前写下的预期原文（没写为空） */
  expectation: string | null;
}

export function themeChapterReadout(id: ThemeChapterId, x: ThemeChapterInput): ThemeReadout {
  if (id === "trend") {
    const f = x.facts, before = x.follow?.total ?? 0;
    if (!f) return EMPTY;
    // 只数、占比、延续在下面的读数条里，这一句只说读数条说不出来的：梯队断没断、是老面孔还是新面孔
    const fresh = x.fresh == null || !before ? "" : x.fresh === f.count ? "全是今天新添的" : x.fresh ? `今天新添 ${x.fresh} 只` : "没有新添的";
    const sentence = (f.count ? [ladderShape(x.members.map(m => m.boards)), fresh] : ["当天没有涨停", before ? `昨天 ${before} 只，${x.follow!.up ? `${x.follow!.up} 只换了别的原因接着涨停` : "一只都没接上"}` : ""])
      .filter(Boolean).join("；") + "。";
    return { sentence, short: `${f.count} 只` };
  }
  // 名单有了、只是这天一只都没有：写「没有涨停」，不写「没取到」
  if ((id === "members" || id === "drivers") && !x.members.length) return x.facts ? { sentence: "当天没有涨停。", short: id === "members" ? "0 只" : "" } : EMPTY;
  if (id === "members") {
    const levels = new Map<number, number>();
    for (const m of x.members) levels.set(Math.max(1, m.boards), (levels.get(Math.max(1, m.boards)) ?? 0) + 1);
    const first = sealClock(x.members.map(m => m.first_seal).filter((s): s is string => Boolean(s)).sort()[0]);
    const parts = [...levels].sort((a, b) => b[0] - a[0]).map(([boards, n]) => `${boardsOf(boards)} ${n} 只`);
    return { sentence: `${parts.join("、")}${first ? `；最早 ${first} 封板` : ""}。`, short: `${x.members.length} 只` };
  }
  if (id === "drivers") {
    return { sentence: `${x.members.length} 只里 ${x.reasons} 只写了涨停原因。`, short: x.reasons ? `${x.reasons} 条` : "" };
  }
  if (id === "outlook") {
    return x.expectation
      ? { sentence: `该日预期笔记（不计入验证）：${x.expectation.length > 40 ? x.expectation.slice(0, 40) + "…" : x.expectation}`, short: "已写" }
      : { sentence: "该日还没有预期笔记。", short: "未写" };
  }
  return EMPTY;
}
