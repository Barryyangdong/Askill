// AI 复盘资料里的题材按题材线数(review_lines.ts、theme_line_day.ts):和复盘首屏、题材页同一份排行。用 2026-12-18 至 12-24 的真实涨停名单。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import "../src/finance/register.ts";
import { mainlineBrief, renderDossier, SOURCES, synthEvidence, withThemeDragon, withThemeOverlap, withThemeTiers, withYesterdayBase, type Fetched } from "../src/finance/shortline/review.ts";
import { highestByLine, rotationByLine, themesByLine, weekByLine } from "../src/finance/shortline/review_lines.ts";
import { linesOf, type DayLines } from "../src/finance/shortline/theme_line_day.ts";
import type { LadderView } from "../src/finance/shortline/theme_lines.ts";

const real = JSON.parse(readFileSync(new URL("../../desktop/test/fixtures/theme-lines-2026-12.json", import.meta.url), "utf8")) as {
  days: { date: string; total: number; unknown: number; stocks: [string, string, number, string | null, string][] }[];
};
const days = real.days.map((d) => d.date);
/** 那天的连板天梯:当天名单,加上昨天的票今天没接上的那些 */
function ladderAt(i: number): LadderView {
  const d = real.days[i]!, now = new Set(d.stocks.map((s) => s[0]));
  return {
    available: true, reason_available: true, reason_missing: [], total_limit_up: d.total,
    levels: [{ boards: 1, stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first_seal: first, label: `${boards}板`, broken_times: 0, tags: tags ? tags.split("+") : [] })),
      fell: (real.days[i - 1]?.stocks ?? []).filter((s) => !now.has(s[0])).map(([code, name]) => ({ code, name, outcome: "没涨停", ret: -1 })) }],
  };
}
function at(date: string): DayLines {
  const n = days.indexOf(date) + 1, got = linesOf(days.slice(0, n), days.slice(0, n).map((_, i) => ladderAt(i)));
  if ("why" in got) throw new Error(got.why);
  return got;
}
/** 取数层按单个标签给的那两份:换成按线数的以后,它们自己的缺口留着、「只放了前几条」不作数 */
const raw = (key: "themes" | "rotation"): Fetched => ({ source: SOURCES[key]!, gaps: [`${SOURCES[key]!.title}:不完整(原因没取全)`, `${SOURCES[key]!.title}:共 60 条记录,资料包只放了前 6 条,其余 54 条没放进来`], settled: true,
  evidence: [synthEvidence("2026-12-24", key === "themes" ? "topic_limit_up" : "rotation_topic_limit_up", "人形机器人", 19, "只")] });
const board = (date: string): Fetched => ({ source: SOURCES.board_ladder!, gaps: [], settled: true,
  evidence: real.days.find((d) => d.date === date)!.stocks.map(([code, name, boards, , tags]) => synthEvidence(date, "ladder_stock", code, `${name}（${code}）｜${boards}板｜首封 093000｜开板 0 次｜${tags}`, "text")) });
const texts = (f: Fetched, date: string) => renderDossier([f], date).text.replace(/ \[ev-[0-9a-f]{12}\]/g, "");

test("主线段的题材按题材线数:机器人的二十几种写法并成一条 36 只,和页面说的是同一条", () => {
  const date = "2026-12-24", lines = at(date), rotation = rotationByLine(raw("rotation"), lines, synthEvidence), themes = themesByLine(raw("themes"), lines, synthEvidence);
  const got = texts(themes, date);
  assert.match(got, /^### 当日题材\(按题材线\) — 今天有涨停的题材线一共 10 条,这里列了涨停最多的 6 条\n- 第一题材占涨停比例 = 58\.1%/);
  assert.match(got, /- 机器人 题材涨停只数 = 36只 — 按题材线归组.*昨日 = 2026-12-23/);
  assert.match(got, /- 机器人 并了哪些写法 = 人形机器人 19 只、机器人零部件 4 只、.* 等 \d+ 种 — 都是这一条线,程序已经并在一起数过;一只票可以有几种写法,这里的只数不能相加/);
  assert.match(got, /- 机器人 题材涨停个股 = 广东鸿图（002101）3板、/, "板数高的在前");
  assert.doesNotMatch(got, /- 人形机器人 /, "线里的写法不再单列成一个题材");
  // 轮动:逐日的只数和页面的矩阵一样,前几条今天有涨停,后面几条是昨天有、今天没有的
  const row = lines.book.rows.find((r) => r.tag === "机器人")!;
  assert.deepEqual(rotation.evidence.filter((e) => e.record_key === "机器人" && e.field === "rotation_topic_limit_up").map((e) => [e.period, e.value]), days.map((d, i) => [d, row.series[i]]));
  assert.match(texts(rotation, date), /- 机器人 近 5 日状态 = 连续 5 天以上 \(2026-12-18\.\.2026-12-24\)/);
  // 取数层自己的缺口留着,「只放了前几条」换成按线数的说法
  for (const f of [themes, rotation]) {
    assert.ok(f.gaps.some((g) => g.includes("不完整")));
    assert.ok(!f.gaps.some((g) => g.includes("54 条")), f.gaps.join("|"));
  }
  assert.ok(themes.gaps.some((g) => g.startsWith("当日题材:今天有涨停的题材线排前 6 条")));
});

test("昨天热、今天掉了一半以上的线单独点名:轮动表只放今天靠前的几条,昨天最热的那条退了反而看不见", () => {
  const cooled = (date: string) => { const r = rotationByLine(raw("rotation"), at(date), synthEvidence); return r.evidence.find((e) => e.field === "rotation_cooled")?.value; };
  assert.equal(cooled("2026-12-21"), "海南自贸港从昨天 8 只掉到今天 1 只");
  assert.match(texts(rotationByLine(raw("rotation"), at("2026-12-21"), synthEvidence), "2026-12-21"), /^### 题材轮动.*\n- 昨天热、今天降温的题材线 = 海南自贸港从昨天 8 只掉到今天 1 只 — /);
  assert.equal(cooled("2026-12-22"), "网络安全从昨天 20 只掉到今天 1 只、机器人从昨天 21 只掉到今天 10 只、量子科技从昨天 10 只掉到今天 0 只");
  assert.equal(cooled("2026-12-24"), undefined, "没有就不写这一行");
});

test("后面几步照样对得上:昨天几只今天还剩几只、梯队、和别的线重合几只、上了龙虎榜的几只都按线算", () => {
  const date = "2026-12-24", lines = at(date), rotation = rotationByLine(raw("rotation"), lines, synthEvidence);
  let themes = withYesterdayBase(withThemeTiers(themesByLine(raw("themes"), lines, synthEvidence), date), rotation, date);
  const dragon: Fetched = { source: SOURCES.dragon!, gaps: [], settled: true, evidence: [
    synthEvidence(date, "dragon_tiger_market_net_buy", "SZ:002101", 16000, "万元"), synthEvidence(date, "dragon_tiger_market_net_buy", "SZ:000721", -900, "万元")] };
  themes = withThemeOverlap(withThemeDragon(themes, board(date), dragon, date), board(date), date);
  const got = texts(themes, date);
  assert.match(got, /- 机器人 前一日涨停当天仍涨停比例 = 25% — 昨天涨停的 4 只里,今天仍涨停 1 只/);
  assert.match(got, /- 机器人 题材梯队 = 首板 35 只、2 板 0 只、3 板 1 只,2 板这一档是空的/);
  assert.match(got, /- 机器人 和其他题材重合的涨停票 = 算力 3 只里重合 2 只、/);
  assert.match(got, /- 机器人 题材涨停股里上龙虎榜的 = 共 1 只:广东鸿图（002101）净买 1\.6亿元/, "它的原因写的是「机器人关节模组壳体」,按线认得出");
});

test("龙头段:最高标在哪条线由程序对好;原因没归进任何一条线的照实写", () => {
  const lines = at("2026-12-24"), brief = mainlineBrief(rotationByLine(raw("rotation"), lines, synthEvidence), lines.date);
  assert.deepEqual(brief.evidence.slice(0, 2).map((e) => `${e.record_key} ${e.value}`), ["机器人 36", "量子科技 3"]);
  assert.equal(highestByLine(lines, synthEvidence)[0]!.value, "广东鸿图 3 板,在「机器人」这条线里(今天 36 只,今天涨停最多的就是它)");
  // 最高标在次一条线里:写明它不在涨停最多的那条上
  const two = (stocks: [string, string, number, string][]): LadderView => ({ available: true, levels: [{ boards: 1, stocks: stocks.map(([code, name, boards, tags]) => ({ code, name, boards, tags: tags ? tags.split("+") : [] })) }] });
  const made = linesOf(["2026-12-23", "2026-12-24"], [two([["1", "甲", 1, "机器人"]]), two([["1", "甲", 5, "算力租赁"], ["2", "乙", 1, "算力"], ["3", "丙", 1, "人形机器人"], ["4", "丁", 1, "机器人"], ["5", "戊", 1, "机器人"], ["6", "己", 5, "某公司收购"], ["7", "庚", 5, ""]])]);
  assert.ok(!("why" in made));
  assert.equal(highestByLine(made as DayLines, synthEvidence)[0]!.value,
    "甲 5 板,在「算力」这条线里(今天 2 只,今天涨停最多的是「机器人」3 只);己 5 板,原因写的是「某公司收购」,没有归进哪条题材线;庚 5 板,没有涨停原因,说不出属于哪条线");
  // 全是首板:没有「最高标」可说
  assert.deepEqual(highestByLine(linesOf(["2026-12-23", "2026-12-24"], [two([["1", "甲", 1, "机器人"]]), two([["2", "乙", 1, "算力"], ["3", "丙", 1, "算力"]])]) as DayLines, synthEvidence), []);
});

test("排不出线时说清楚原因,不硬凑", () => {
  const good = ladderAt(4);
  assert.deepEqual(linesOf(days, [null, null, null, null, null]), { why: "当天的连板天梯没取到" });
  assert.deepEqual(linesOf(days, [null, null, null, null, { ...good, reason_available: false }]), { why: "当天的涨停原因没取到" });
  assert.deepEqual(linesOf(days, [null, null, null, null, { ...good, levels: [] }]), { why: "涨停原因里没有归得出来的题材" });
  // 前面几天没取到:照样排,那几天按没取到算,不当 0
  const some = linesOf(days, [null, null, null, ladderAt(3), good]);
  assert.ok(!("why" in some) && some.book.rows[0]!.tag === "机器人" && some.book.rows[0]!.series[0] === null);
});

test("周报按题材线说这一周:机器人四天都是当天最多,不会写成每天换方向;逐日只数和题材页的矩阵一样", () => {
  const lines = at("2026-12-24"), week = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"], got = weekByLine(lines, week, synthEvidence);
  const of = (field: string) => got.lines.filter((e) => e.field === field);
  assert.equal(of("week_mainline")[0]!.value, "机器人(2026-12-21 到 2026-12-24,连续 4 个交易日),每天都是当天涨停最多、够得上主线的题材线");
  assert.deepEqual(of("week_top_line").map((e) => `${e.period} ${e.value}`), [
    "2026-12-21 机器人 21 只,占当天全部涨停 86 只的 24.4%,够得上主线", "2026-12-22 机器人 10 只,占当天全部涨停 31 只的 32.3%,够得上主线",
    "2026-12-23 机器人 4 只,占当天全部涨停 32 只的 12.5%,够得上主线", "2026-12-24 机器人 36 只,占当天全部涨停 62 只的 58.1%,够得上主线"]);
  const row = lines.book.rows.find((r) => r.tag === "机器人")!;
  assert.equal(of("week_line_series")[0]!.value, `${week.map((d) => `${d} ${row.series[lines.book.dates.indexOf(d)]} 只`).join("、")};最多的是 2026-12-24`, "窗口里上周那天不写");
  assert.equal(of("week_line_series").length, 8);
  assert.ok(!of("week_line_series").some((e) => e.record_key === "减速器"), "12-24 的 7 只全在机器人里,不单列");
  assert.equal(got.leaders[0]!.value, "2026-12-21 国光电器 4 板;2026-12-22 粤宏远Ａ 4 板;2026-12-23 粤宏远Ａ 5 板;2026-12-24 广东鸿图 3 板;换过 2 次");
  assert.equal(got.leaders.at(-1)!.value, "广东鸿图 3 板,在「机器人」这条线里(当天 36 只,当天涨停最多的就是它)");
  assert.equal(got.leaders.at(-1)!.period, "2026-12-24");
  assert.match(got.gaps.join("|"), /^本周的题材线:有涨停的一共 \d+ 条,资料包只放了一周里涨停最多的 8 条$/);
});

test("周报:没有走满三天的照实说;并列、没到门槛、缺一天的名单、公司自己的事都写清楚", () => {
  const list = (stocks: [string, number, string][]): LadderView => ({ available: true, total_limit_up: stocks.length, levels: [{ boards: 1, stocks: stocks.map(([code, boards, tags]) => ({ code, name: `股${code}`, boards, tags: tags.split("+") })) }] });
  const some = (from: number, n: number, tag: string, boards = 1): [string, number, string][] => Array.from({ length: n }, (_, k) => [String(from + k), boards, tag]);
  const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
  const run = (ladders: (LadderView | null)[]) => {
    const got = linesOf(week.slice(0, ladders.length), ladders);
    assert.ok(!("why" in got));
    return weekByLine(got as DayLines, week.slice(0, ladders.length), synthEvidence);
  };
  const main = (g: ReturnType<typeof run>) => g.lines.find((e) => e.field === "week_mainline")!.value;
  // 机器人两天、算力两天、最后一天谁也不够门槛;回购 9 只是公司自己的事,不算方向
  const g = run([list(some(1, 6, "机器人")), list(some(1, 5, "机器人")), list([...some(20, 6, "算力"), ...some(60, 9, "回购")]), list(some(20, 5, "算力")), list([...some(40, 1, "白酒"), ...some(50, 1, "黄金"), ...some(70, 20, "回购")])]);
  assert.equal(main(g), "没有哪条线连着 3 个交易日是当天的主线;最长的是 机器人(2026-12-14 到 2026-12-15,连续 2 个交易日)、算力(2026-12-16 到 2026-12-17,连续 2 个交易日)");
  const top = g.lines.filter((e) => e.field === "week_top_line").map((e) => e.value);
  assert.equal(top[2], "算力 6 只,占当天全部涨停 15 只的 40%,够得上主线");
  assert.match(String(top[4]), /^(白酒、黄金|黄金、白酒)并列,各 1 只,各占当天全部涨停 22 只的 4\.5%,没到主线的门槛$/);
  assert.deepEqual(g.leaders, [], "一周都是首板,没有最高标可说");
  // 中间缺一天:不当成连着,也不把那天写成 0 只
  const gap = run([list(some(1, 6, "机器人")), list(some(1, 6, "机器人")), null, list(some(1, 6, "机器人", 2))]);
  assert.equal(main(gap), "没有哪条线连着 3 个交易日是当天的主线;最长的是 机器人(2026-12-14 到 2026-12-15,连续 2 个交易日)");
  assert.equal(gap.lines.find((e) => e.field === "week_line_series")!.value, "2026-12-14 6 只、2026-12-15 6 只、2026-12-17 6 只");
  assert.deepEqual(gap.gaps, ["题材线 2026-12-16:当天的涨停名单没取到,那天的题材和最高标没放进来,数连续几天时从它后面重新数"]);
  assert.equal(gap.leaders[0]!.value, "2026-12-14 全是首板;2026-12-15 全是首板;2026-12-17 股1、股2、股3 等 6 只 2 板", "全是首板的那天说不上换没换人");
  // 周二就写:只有两天,不说「没走满」
  assert.equal(main(run([list(some(1, 6, "机器人")), list(some(1, 5, "机器人"))])), "本周只有 2 个交易日的名单,看不出有没有走满 3 天;当天涨停最多、够得上主线的是 机器人(2026-12-14 到 2026-12-15,连续 2 个交易日)");
  // 一周都没有够门槛的
  assert.equal(main(run([list(some(1, 2, "白酒")), list(some(5, 2, "黄金")), list(some(9, 2, "算力"))])), "没有哪天的题材线够得上主线");
});
