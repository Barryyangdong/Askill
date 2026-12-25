// 复盘页的「当日题材」按题材线数（theme_line_tree.ts、themeLineData.ts 的 lineThemes）：和题材页同一份排行，状态词和取数层同一套规则。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { buildLineBook, lineDayOf, type LineBook, type LineDay } from "../../orchestrator/src/finance/shortline/theme_lines.ts";
import { lineTree, stateOf } from "../../orchestrator/src/finance/shortline/theme_line_tree.ts";
import { mainLine } from "../src/verticals/finance/shortline/themeReadings.ts";
import { collectReadings, type ReadingSources } from "../src/verticals/finance/review/feed/readings.ts";
import { dayLineText } from "../src/verticals/finance/review/dayLine.ts";
import type { BoardLadder, ThemeTree } from "../src/verticals/finance/shortline/types.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

/** 2026-12-18 至 12-24 五个交易日收盘后的真实涨停名单 */
const real = JSON.parse(readFileSync(new URL("./fixtures/theme-lines-2026-12.json", import.meta.url), "utf8")) as {
  days: { date: string; total: number; unknown: number; stocks: [string, string, number, string | null, string][] }[];
};
const realDays = (): LineDay[] => real.days.map(d => ({ date: d.date, available: true, total: d.total, unknown: d.unknown,
  stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first, tags: tags ? tags.split("+") : [] })) }));
/** 那天的连板天梯：当天名单，加上昨天的票今天没接上的那些（broke = 其中炸板的） */
const ladderOf = (now: LineDay, before?: LineDay, broke: string[] = []): BoardLadder => {
  const codes = new Set(now.stocks.map(s => s.code)), fell = (before?.stocks ?? []).filter(s => !codes.has(s.code));
  return {
    available: true, reason_available: true, reason_missing: [], total_limit_up: now.total,
    levels: [{ boards: 1, count: now.stocks.length, stocks: now.stocks.map(s => ({ ...s, first_seal: s.first ?? "", label: `${s.boards}板`, reason: s.tags.join("+") })),
      fell: fell.map(s => ({ code: s.code, name: s.name, outcome: broke.includes(s.code) ? "炸板" : "没涨停", ret: -1 })) }],
  } as unknown as BoardLadder;
};
const RAW: ThemeTree = { available: true, tag_count: 99, theme_count_today: 80, concentration: 0.3, covered: 60, total_limit_up: 62, themes: [] };
const at = (date: string): { book: LineBook; ladder: BoardLadder } => {
  const days = realDays().filter(d => d.date <= date);
  return { book: buildLineBook(days), ladder: ladderOf(days.at(-1)!, days.at(-2)) };
};

test("同一天的主线：复盘那句话和题材页是同一条、同样几只", () => {
  for (const date of ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]) {
    const { book, ladder } = at(date), tree = lineTree(book, ladder, RAW), top = tree.themes![0]!;
    const main = mainLine(book.rows, book.days.at(-1)!.total)!;
    assert.deepEqual([top.tag, top.limit_up], [main.tag, main.today], date);
    const said = dayLineText(collectReadings({ day: date, R: {}, themes: { date, tree } } as unknown as ReadingSources));
    assert.match(said, new RegExp(`^主线 ${main.tag} ${main.today} 家涨停`), date);
  }
  // 12-21 按单个标签数，第一名是「数据安全」12 家；并起来是机器人 21 家
  const { book, ladder } = at("2026-12-21");
  assert.equal(lineTree(book, ladder, RAW).themes![0]!.limit_up, 21);
});

test("一条线的读数：昨天几只、今天还剩几只、涨停的票全列出来，带着它并了哪些标签", () => {
  const { book, ladder } = at("2026-12-24"), tree = lineTree(book, ladder, RAW), top = tree.themes![0]!;
  assert.deepEqual([top.tag, top.limit_up, top.highest, top.prev_members, top.state], ["机器人", 36, 3, 4, "扩散中"]);
  assert.equal(top.first_boards + top.consec_boards, 36);
  assert.equal(top.members.length, 36, "成员不再只列前 8 只");
  assert.equal(top.members[0]!.name, "广东鸿图", "板数高的在前");
  assert.ok(top.tags!.includes("人形机器人") && top.tags!.includes("机器人零部件"));
  assert.ok(top.first_seal! <= top.last_seal!);
  assert.ok(Math.abs(tree.concentration! - 36 / 62) < 1e-3);
  assert.deepEqual([tree.covered, tree.total_limit_up], [60, 62], "覆盖说明仍用取数层那份");
  // 题材数按线数：今天有涨停的，加上昨天有、今天没有的
  assert.equal(tree.theme_count_today, book.rows.filter(r => r.today > 0 && !r.inside && !r.event).length);
  assert.ok(tree.tag_count! >= tree.theme_count_today!);
  // 当天前 10 条，另补最多 6 条退下来的，退下来的排在后面
  assert.ok(tree.themes!.length <= 16);
  const gone = tree.themes!.filter(t => !t.limit_up);
  assert.ok(gone.length > 0 && gone.length <= 6);
  assert.ok(gone.every(t => t.state === "昨日题材未再涨停" && t.prev_members > 0));
  assert.deepEqual(tree.themes!.slice(-gone.length), gone);
  assert.ok(!tree.themes!.some(t => /收购|回购|增持|定增/.test(t.tag)), "公司自己的事不算方向");
});

test("炸板算进这条线：昨天这条线的票今天冲板没封住的，一半以上就写分歧加大", () => {
  const day = (date: string, stocks: [string, number][]): LineDay => ({ date, available: true, unknown: 0, total: stocks.length,
    stocks: stocks.map(([code, boards]) => ({ code, name: `股${code}`, boards, first: "093000", tags: ["固态电池"] })) });
  const days = [day("2026-12-23", [["1", 1], ["2", 1], ["3", 1], ["4", 1]]), day("2026-12-24", [["1", 2], ["9", 1]])];
  const node = (broke: string[]) => lineTree(buildLineBook(days), ladderOf(days[1]!, days[0], broke), RAW).themes![0]!;
  assert.deepEqual([node(["2", "3"]).broken, node(["2", "3"]).broken_rate, node(["2", "3"]).state], [2, 0.5, "分歧加大"]);
  assert.deepEqual([node([]).broken, node([]).prev_members, node([]).prev_still_up, node([]).continuation_rate], [0, 4, 1, 0.25]);
  // 昨天的票今天去哪了没取到：不写成「延续 0 家」
  const blind = lineTree(buildLineBook(days), { ...ladderOf(days[1]!, days[0]), prev_available: false }, RAW).themes![0]!;
  assert.deepEqual([blind.state, blind.prev_members, blind.continuation_rate], ["无昨日题材数据", 0, null]);
});

test("状态词：和取数层同一套规则；断了几天又有的写隔几天回流", () => {
  const n = { limit_up: 5, first_boards: 4, highest: 2, prev_members: 3, continuation_rate: 0.33, broken_rate: 0 };
  const known = { hasPrev: true, known: true };
  assert.equal(stateOf(n, { ...known, hasPrev: false }), "无昨日题材数据");
  assert.equal(stateOf({ ...n, limit_up: 0 }, known), "昨日题材未再涨停");
  assert.equal(stateOf({ ...n, prev_members: 0 }, known), "今日新出现");
  assert.equal(stateOf({ ...n, prev_members: 0 }, { ...known, back: "隔 2 天回流" }), "隔 2 天回流");
  assert.equal(stateOf({ ...n, prev_members: 0 }, { ...known, known: false, back: "隔 2 天回流" }), "昨日覆盖样本未见", "昨天有股票缺原因，新旧说不准");
  assert.equal(stateOf({ ...n, limit_up: 2, continuation_rate: 0.1 }, known), "接力断档");
  assert.equal(stateOf({ ...n, broken_rate: 0.5 }, known), "分歧加大");
  assert.equal(stateOf(n, known), "扩散中");
  assert.equal(stateOf({ ...n, prev_members: 9 }, known), "维持", "比昨天少，不说扩散");
  assert.equal(stateOf({ ...n, prev_members: 10 }, known), "降温", "掉到昨天一半，不说维持");
  assert.equal(stateOf({ ...n, limit_up: 4, highest: 4, prev_members: 36, continuation_rate: 0.056 }, known), "降温");
  assert.equal(stateOf({ ...n, limit_up: 1, prev_members: 3 }, known), "维持", "昨天就两三只的，少一两只不算");
  assert.equal(stateOf({ ...n, limit_up: 2, highest: 3 }, known), "高标独活");
  assert.equal(stateOf({ ...n, limit_up: 3, prev_members: 4, continuation_rate: 0.5 }, known), "延续");
});

test("天梯还没到先算在取；没取到、没有涨停原因就写原因，不拿单个标签的数顶上", () => withRenderer(async r => {
  const { lineThemes } = await r.load("/src/verticals/finance/shortline/themeLineData.ts");
  const { ThemeTreeView } = await r.load("/src/verticals/finance/shortline/FactsPanels.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  const { book, ladder } = at("2026-12-24"), date = "2026-12-24";
  const done = <T,>(result: T, why = "") => ({ state: "done", status: result ? "ok" : "missing", result, why, settled: true, cached: false, fetched_at: null });
  const themes = done({ date, tree: { ...RAW, themes: [{ tag: "人形机器人", limit_up: 19 }] } });
  assert.deepEqual(lineThemes(themes, { state: "loading" }, null), { state: "loading" });
  assert.deepEqual(lineThemes(themes, done({ date, ladder }), null), { state: "loading" }, "前几天的名单还没到齐");
  assert.equal(lineThemes({ state: "loading" }, done({ date, ladder }), book).state, "loading");
  const bad = done({ date, tree: { available: false, reason: "涨停原因串没取到" } });
  assert.equal(lineThemes(bad, done({ date, ladder }), book), bad, "题材树自己不可用：原因照旧");
  for (const [panel, why] of [
    [done(null, "东财限流"), "题材线排不出来：东财限流"],
    [done({ date, ladder: { ...ladder, reason_available: false, reason_note: "同花顺没给原因" } }), "题材线排不出来：同花顺没给原因"],
  ] as const) assert.deepEqual(lineThemes(themes, panel, book).result.tree, { available: false, reason: why });
  const good = lineThemes(themes, done({ date, ladder }), book);
  assert.equal(good.result.tree.themes[0].tag, "机器人");
  const html = r.html(() => createElement(MemoryRouter, null, createElement(ThemeTreeView, { t: good.result.tree })), {});
  assert.match(textOf(html), /机器人 扩散中 涨停 36/);
}));

test("名单里少了哪天：那天按缺数算，不当 0；和题材页用的是同一份整理", () => {
  const days = realDays(), gap = days.map((d, i) => i === 3 ? { ...d, available: false, stocks: [], total: 0 } : d);
  const tree = lineTree(buildLineBook(gap), ladderOf(days[4]!, days[3]), RAW);
  assert.deepEqual([tree.themes![0]!.tag, tree.themes![0]!.state, tree.themes![0]!.prev_members], ["机器人", "无昨日题材数据", 0]);
  assert.deepEqual(lineDayOf("2026-12-24", ladderOf(days[4]!)).stocks.length, days[4]!.stocks.length);
});
