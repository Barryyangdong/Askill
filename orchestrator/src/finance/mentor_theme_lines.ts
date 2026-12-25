/**
 * 游资看盘、看票、聊天的资料里,题材按题材线数:和复盘、题材页说的主线是同一条(同一份规则,shortline/theme_lines.ts)。
 *
 * 不另外取数:当天那份连板天梯由调用方给,前几天的从本机存着的读,顺着每份写的「上一交易日」往前接,断了就到那里为止。
 * 出来的形状和取数结果一样(一条条带日期的读数);什么时候取的、定没定稿照当天那份天梯,游资这边按它判「当时知不知道」。
 */
import type { FetchResult } from "../service.ts";
import { readSnapshot, snapshotKey } from "../snapshot.ts";
import { LINE_DAYS, LINE_LADDER, linesOf, type DayLines } from "./shortline/theme_line_day.ts";
import { factsOf, lineDayOf, type LadderView, type LineDay } from "./shortline/theme_lines.ts";

/** 天梯端点的结果(信封 extra.result) */
interface LadderResult { date?: string; prev_date?: string; ladder?: LadderView }
/** 轮动表往前数几天、列几条:线按近 5 天的名单并,同一条线的只数可以多往前数几天 */
const TABLE_DAYS = 10, TABLE_LINES = 12, TABLE_FADED = 4;
/** 一条线写几只票、几种写法 */
const MEMBERS_SHOWN = 8, WAYS_SHOWN = 6;

/** 本机存着的那天的天梯 */
export const savedLadder = (root: string, day: string): FetchResult | null =>
  readSnapshot<FetchResult>(root, snapshotKey(LINE_LADDER, "", { date: day }))?.payload ?? null;

const resultOf = (r: FetchResult | null, day: string): LadderResult | null => {
  const got = (r?.envelope.extra as { result?: LadderResult } | undefined)?.result;
  return got?.date === day && got.ladder ? got : null;
};

/** 那天的题材线,和往前最多 10 天的名单(从早到晚) */
export interface SavedLines { lines: DayLines; days: LineDay[] }
/** today = 那天的天梯;给的是信封里的 result 也行(手记已经取过一次) */
export function savedLines(root: string, day: string, today: unknown): SavedLines | { why: string } {
  const chain: LadderResult[] = [];
  let next: LadderResult | null = (today as LadderResult | null)?.date === day && (today as LadderResult).ladder ? today as LadderResult : null;
  if (!next) return { why: "当天的连板天梯没取到" };
  while (next && chain.length < TABLE_DAYS) {
    chain.unshift(next);
    next = next.prev_date ? resultOf(savedLadder(root, next.prev_date), next.prev_date) : null;
  }
  const window = chain.slice(-LINE_DAYS), lines = linesOf(window.map((c) => c.date!), window.map((c) => c.ladder));
  return "why" in lines ? lines : { lines, days: chain.map((c) => lineDayOf(c.date!, c.ladder)) };
}

/** 题材表:每条线几只、最高几板、昨天的票今天剩几只、都是谁 */
function rowsOf({ tree, book, date }: DayLines) {
  // 前一天的名单没有:昨天几只、炸了几只都说不出来,不写成 0
  const known = book.days.at(-2)?.available === true, status = new Map(book.rows.map((r) => [r.tag, r.status]));
  return tree.themes.flatMap((n) => {
    const row = (field: string, value: unknown, unit: string) => ({ field, record_key: n.tag, period: date, value, unit, source: "calc" });
    const ways = book.facts(n.tag, date)?.parts ?? [];
    return [
      row("topic_limit_up", n.limit_up, "只"), row("topic_first_boards", n.first_boards, "只"), row("topic_highest", n.highest, "板"),
      ...(known ? [row("topic_broken", n.broken, "只")] : []),
      row("topic_state", n.state, "text"), row("topic_line_status", status.get(n.tag) ?? "", "text"),
      ...(known ? [row("topic_prev_members", n.prev_members, "只"), row("topic_prev_still_up", n.prev_still_up, "只")] : []),
      ...(ways.length > 1 ? [row("topic_ways", `${ways.slice(0, WAYS_SHOWN).map((w) => `${w.tag} ${w.count} 只`).join("、")}${ways.length > WAYS_SHOWN ? ` 等 ${ways.length} 种` : ""}`, "text")] : []),
      row("topic_members", n.members.slice(0, MEMBERS_SHOWN).map((m) => `${m.name}（${m.code}）${m.label ?? `${m.boards}板`}`).join("、"), "text"),
    ];
  });
}

/** 天梯的取数结果 → 题材表的取数结果。排不出来(原因没取到、归不出题材)时没有读数 */
export function lineThemes(root: string, day: string, ladder: FetchResult | null): { source: FetchResult | null; lines: DayLines | null } {
  if (!ladder) return { source: null, lines: null };
  const got = savedLines(root, day, resultOf(ladder, day)), lines = "why" in got ? null : got.lines;
  const { settled, date } = (ladder.envelope.extra ?? {}) as { settled?: unknown; date?: unknown };
  return { lines, source: { ...ladder, envelope: { status: ladder.envelope.status, extra: { date: date ?? day, settled }, evidence: lines ? rowsOf(lines) : [] } } };
}

/** 题材多日演变:近几天每天的前三,和今天前几条线、昨天有今天退下来的线每天各几只 */
export function rotationText({ lines, days }: SavedLines): string {
  const { book } = lines, rows = book.rows.filter((r) => !r.event);
  const up = rows.filter((r) => r.today > 0 && !r.inside).slice(0, TABLE_LINES), gone = rows.filter((r) => !r.today).slice(0, TABLE_FADED);
  const cells = (tag: string) => days.map((d) => factsOf(book.tagsOf(tag) ?? [tag], d)?.count ?? null);
  const line = (tag: string, status: string) => {
    const n = cells(tag), read = n.filter((x) => x !== null);
    return `· ${tag}［${status}］${n.map((x) => x ?? "缺").join(" ")}；${read.length} 天里 ${read.filter((x) => x > 0).length} 天有涨停`;
  };
  return [
    `[题材轮动 ${days[0]!.date}～${days.at(-1)!.date}（${days.length} 个交易日）｜按涨停原因归组，同一条线的几种写法并在一起数，一只票可以属于几条线；方括号里是近 ${book.days.length} 天的状态，后面是从早到晚每天的涨停只数]`,
    ...book.days.flatMap((d, i) => {
      if (!d.available) return [`· ${d.date} 的名单没取到`];
      const top = rows.flatMap((r) => (r.series[i] ? [{ tag: r.tag, n: r.series[i] }] : [])).sort((a, b) => b.n - a.n).slice(0, 3);
      return [`· ${d.date} 涨停 ${d.total} 只${top.length ? `，前三：${top.map((t) => `${t.tag} ${t.n}`).join("、")}` : ""}`];
    }),
    ...up.map((r) => line(r.tag, r.status)), ...gone.map((r) => line(r.tag, r.status)),
  ].join("\n");
}
