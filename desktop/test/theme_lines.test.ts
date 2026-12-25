import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { buildLineBook, factsOf, factsOfCodes, followOf, groupTags, isEventLine, isFading, lineDayOf, lineStatus, type LineDay } from "../../orchestrator/src/finance/shortline/theme_lines.ts";
import type { BoardLadder } from "../src/verticals/finance/shortline/types.ts";

/** 2026-12-18 至 12-24 五个交易日收盘后的真实涨停名单 */
const real = JSON.parse(readFileSync(new URL("./fixtures/theme-lines-2026-12.json", import.meta.url), "utf8")) as {
  days: { date: string; total: number; unknown: number; stocks: [string, string, number, string | null, string][] }[];
};
const realDays = (): LineDay[] => real.days.map(d => ({ date: d.date, available: true, total: d.total, unknown: d.unknown,
  stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first, tags: tags ? tags.split("+") : [] })) }));

const vocab = (tags: Record<string, string[]>) => new Map(Object.entries(tags).map(([t, codes]) => [t, new Set(codes)]));
const grouped = (tags: Record<string, string[]>) => groupTags(vocab(tags)).filter(l => l.how !== "single").map(l => [l.name, [...l.tags].sort()]);
const day = (date: string, stocks: [string, string[], number?][], over: Partial<LineDay> = {}): LineDay => ({ date, available: true, unknown: 0, total: stocks.length,
  stocks: stocks.map(([code, tags, boards = 1]) => ({ code, name: `股${code}`, boards, first: null, tags })), ...over });

test("同一条线的不同写法并成一条，一只票只数一次", () => {
  const book = buildLineBook(realDays()), top = book.rows[0]!;
  assert.equal(top.tag, "机器人");
  assert.deepEqual(top.series, [7, 21, 10, 4, 36]);
  assert.ok(["人形机器人", "机器人零部件", "机器人概念", "机器人关节模组壳体"].every(t => book.tagsOf("机器人")!.includes(t)));
  assert.ok(Math.abs(top.share! - 36 / 62) < 1e-9, "占当天涨停的比例");
  // 按标签单独排名时，当天最高的 3 板标广东鸿图（原因写的是「机器人关节模组壳体」）不在「人形机器人」里
  assert.deepEqual(top.leaders.map(s => [s.name, s.boards]), [["广东鸿图", 3]]);
  const facts = book.facts("机器人", "2026-12-24")!;
  assert.equal(new Set(facts.codes).size, 36);
  assert.equal(facts.firstBoards + facts.consecBoards, 36);
  assert.ok(facts.parts.reduce((n, p) => n + p.count, 0) > 36, "各写法的只数相加有重复，线上的只数不是相加来的");
});

test("票全在另一条更大的线里的，不单独排名，照样能查到", () => {
  const book = buildLineBook(realDays());
  assert.ok(!book.rows.some(r => r.tag === "减速器"));
  const reducer = book.all.find(r => r.tag === "减速器")!;
  assert.equal(reducer.today, 7);
  assert.equal(reducer.inside, "机器人");
  // 名次只在独立的线之间排：第二名是 3 只的线，不是 7 只的减速器
  assert.equal(book.rows[0]!.ranks.at(-1), 1);
  assert.equal(book.rows[1]!.ranks.at(-1), 2);
  assert.equal(book.rows[1]!.today, 3);
});

test("并线规则：开头结尾、共有词、泛词和类别词", () => {
  assert.deepEqual(grouped({ 机器人: ["1"], 人形机器人: ["2"], 机器人零部件: ["3"], 人形机器人丝杠: ["4"] }),
    [["机器人", ["人形机器人", "人形机器人丝杠", "机器人", "机器人零部件"].sort()]]);
  // 没有哪个标签单独叫「机器人」，但有的拿它开头、有的拿它结尾
  assert.deepEqual(grouped({ 人形机器人: ["2"], 机器人零部件: ["3"] }), [["机器人", ["人形机器人", "机器人零部件"].sort()]]);
  // 「零部件」两头都能接，不拿它并线；「消费」「科技」这类泛词只认一模一样
  assert.deepEqual(grouped({ 机器人零部件: ["1"], 汽车零部件: ["2"], 零部件: ["3"] }), []);
  assert.deepEqual(grouped({ 消费: ["1"], 消费电子: ["2"], 科技: ["3"], 金融科技: ["4"] }), []);
  // 四个以上汉字、字母数字相同的开头或结尾：同一件事的两种写法；拼起来的泛词不算
  assert.deepEqual(grouped({ 后量子密码: ["1"], 抗量子密码: ["2"] }), [["量子密码", ["后量子密码", "抗量子密码"].sort()]]);
  assert.deepEqual(grouped({ DeepSeek概念: ["1"], DeepSeek拟IPO: ["2"] }), [["DeepSeek", ["DeepSeek概念", "DeepSeek拟IPO"].sort()]]);
  assert.deepEqual(grouped({ AI智能体: ["1"], AI智能硬件: ["2"] }), []);
  assert.deepEqual(grouped({ 海参全产业链: ["1"], 鳗鱼全产业链: ["2"] }), []);
  // 并起来还不到两只票的不算一条线
  assert.deepEqual(grouped({ 人形机器人: ["2"], 机器人零部件: ["2"] }), []);
});

test("名字带同一个词、票也重合的几条是同一个方向；只有名字像的不并", () => {
  assert.deepEqual(grouped({ 网络安全: ["1", "2", "3", "4"], 数据安全: ["3", "4", "5"], AI安全: ["4", "5", "6"] }), [["网络安全", ["AI安全", "数据安全", "网络安全"].sort()]]);
  // 合起来以后的叫法是固定的，不跟着哪几天票多换来换去；没有固定叫法的用票最多的那条
  assert.equal(grouped({ 数据安全: ["1", "2", "3", "4"], 网络安全: ["3", "4"] })[0]![0], "网络安全");
  assert.equal(grouped({ 冷链物流: ["1", "2"], 跨境物流: ["1", "2", "3"] })[0]![0], "跨境物流");
  // 只有 1 只重合、重合的只占零头、共有的是泛词、公司自己的事：都不并
  assert.deepEqual(grouped({ AI医疗: ["1", "2", "3"], 两岸医疗: ["3", "4"] }), []);
  assert.deepEqual(grouped({ 冷链物流: ["1", "2", ...Array.from("abcdefgh")], 跨境物流: ["1", "2", ...Array.from("ijklmnop")] }), []);
  assert.deepEqual(grouped({ 量子科技: ["1", "2", "3"], 金融科技: ["2", "3"] }), []);
  assert.deepEqual(grouped({ 拟收购资产: ["1", "2", "3"], 已收购资产: ["1", "2", "3"] }), []);
  // 「具身智能」就是机器人，字面上看不出来：一只票也归过去
  assert.deepEqual(grouped({ 人形机器人: ["1", "2"], 机器人零部件: ["3"], 具身智能控制器: ["9"] }), [["机器人", ["人形机器人", "机器人零部件", "具身智能控制器"].sort()]]);
});

test("真实名单：12-21 的「数据安全、网络安全、AI安全」是一条 20 只的线，12-22 只剩 1 只也看得到它退下来", () => {
  const up = buildLineBook(realDays().slice(0, 2)), security = up.rows[1]!;
  assert.deepEqual([up.rows[0]!.tag, up.rows[0]!.today, security.tag, security.today], ["机器人", 21, "网络安全", 20]);
  assert.equal(up.parentOf("数据安全"), "网络安全");
  assert.deepEqual(up.branches("网络安全", "2026-12-21").slice(0, 2), [{ tag: "数据安全", count: 12 }, { tag: "AI安全", count: 8 }]);
  const down = buildLineBook(realDays().slice(0, 3)).rows.find(r => r.tag === "网络安全")!;
  assert.deepEqual([down.prev, down.today, Boolean(down.inside), isFading(down)], [20, 1, true, true]);
  // 今天的数说不准（有涨停股缺原因）时不说它退了
  assert.equal(isFading({ series: [20, null], prev: 20 }), false);
  assert.equal(isFading({ series: [2, 1], prev: 2 }), false);
});

test("公司自己的事和属性不算方向", () => {
  for (const name of ["拟收购", "定增", "股份回购", "三季报增长", "实控人变更", "央企", "资产重组", "资产出售"]) assert.equal(isEventLine(name), true, name);
  for (const name of ["机器人", "算力", "重组蛋白", "量子密码", "“羊”字辈"]) assert.equal(isEventLine(name), false, name);
});

test("公司自己的事不占名次、自己也没有名次；题材的票碰巧都写着「回购」，也不归到「回购」里去", () => {
  const book = buildLineBook([day("2026-12-24", []), day("2026-12-25", [
    ["1", ["回购", "聚丙烯"]], ["2", ["回购"]], ["3", ["回购"]], ["4", ["机器人", "回购"]], ["5", ["机器人"]], ["6", ["光刻胶", "半导体"]], ["7", ["半导体"]],
  ])]);
  const at = (tag: string) => book.all.find(r => r.tag === tag)!;
  assert.deepEqual([at("回购").today, at("回购").event, at("回购").ranks.at(-1)], [4, true, null]);
  assert.deepEqual([at("机器人").ranks.at(-1), at("半导体").ranks.at(-1)], [1, 1], "4 只的「回购」不占第一");
  // 聚丙烯只有 1 只、也写着「回购」：原来算进「回购」里，排行上看不见
  assert.equal(at("聚丙烯").inside, undefined);
  assert.equal(at("聚丙烯").ranks.at(-1), 3);
  assert.equal(at("光刻胶").inside, "半导体", "题材之间照旧");
});

test("状态词和后端轮动同一套说法", () => {
  const status = (series: (number | null)[]) => lineStatus(series).status;
  assert.equal(status([0, 0, 3]), "窗口内首次出现");
  assert.equal(status([0, 2, 3]), "连续 2 天");
  assert.equal(status([1, 2, 3]), "连续 3 天以上");
  assert.equal(status([2, 0, 3]), "隔 1 天回流");
  assert.equal(status([2, 3, 0]), "今天没有涨停");
  assert.equal(status([2, null, 3]), "昨天缺数，新旧不确定");
  assert.equal(status([2, null, 0, 3]), "回流（中间有缺数，隔几天说不准）");
  assert.equal(status([null, 0, 3]), "窗口内前几天有缺数，不确定是不是新出现");
  assert.equal(status([2, 3, null]), "当天题材串没取到");
});

test("没取到的日子留空，不写成 0；只有一天时不说新旧", () => {
  const days = [day("2026-12-22", [["1", ["甲题材"]]]), day("2026-12-23", [], { available: false }), day("2026-12-24", [["2", ["乙题材"]], ["3", ["乙题材"]]])];
  const book = buildLineBook(days);
  assert.deepEqual(book.rows.find(r => r.tag === "乙题材")!.series, [0, null, 2]);
  assert.equal(book.rows.find(r => r.tag === "乙题材")!.prev, null);
  // 前一天没取到时，不能把前天有、今天没有的线写成「今天没有涨停」的退潮
  assert.ok(!book.rows.some(r => r.tag === "甲题材"));
  // 有涨停股没拿到原因的那天，某条线数出 0 只不等于真的没有
  const unsure = buildLineBook([day("2026-12-23", [["1", ["甲题材"]]]), day("2026-12-24", [["2", ["乙题材"]]], { unknown: 1, total: 2 })]);
  assert.deepEqual(unsure.all.find(r => r.tag === "甲题材")!.series, [1, null]);
  assert.equal(buildLineBook([days[2]!]).rows[0]!.status, "");
});

test("退下的线按昨天的只数排在后面；零星一只的标出来", () => {
  const book = buildLineBook(realDays().slice(0, 4)); // 看 2026-12-23
  assert.deepEqual(book.rows.slice(0, 2).map(r => [r.tag, r.today]), [["机器人", 4], ["算力", 3]]);
  const faded = book.rows.filter(r => r.today === 0 && !r.minor).map(r => [r.tag, r.prev]);
  assert.deepEqual(faded.slice(0, 2), [["回购", 3], ["海南自贸港", 2]]);
  assert.ok(book.rows.filter(r => r.minor).every(r => r.today < 2 && (r.prev ?? 0) < 2));
});

test("按题材名、股票名和代码都能找到线", () => {
  const book = buildLineBook(realDays());
  assert.equal(book.search("机器人")[0]!.row.tag, "机器人");
  assert.deepEqual(book.search("鸿图")[0], { row: book.all.find(r => r.tag === "机器人")!, hit: "广东鸿图" });
  assert.equal(book.search("002101")[0]!.row.tag, "机器人");
  assert.equal(book.search("凯撒旅业").at(0)!.hit, "凯撒旅业 12-22", "当天没涨停的，写最近是哪一天");
  assert.deepEqual(book.search("  "), []);
  assert.deepEqual(book.search("没有这个题材"), []);
});

test("别处带着另一种叫法跳过来：认得成员标签，也给得出相近的线", () => {
  const book = buildLineBook(realDays());
  assert.equal(book.parentOf("人形机器人"), "机器人");
  assert.deepEqual(book.tagsOf("人形机器人"), ["人形机器人"]);
  assert.equal(book.tagsOf("机器人执行器"), null);
  assert.ok(book.near("机器人执行器").includes("机器人"));
  assert.deepEqual(book.near("机器人"), []);
});

test("从连板天梯读一天：板数、首封、标签；原因没取到的那天算没取到", () => {
  const ladder = { available: true, reason_available: true, total_limit_up: 3, reason_missing: [{ code: "3", name: "丙" }], levels: [
    { boards: 2, count: 1, stocks: [{ code: "1", name: "甲", boards: 2, first_seal: "092500", tags: ["机器人"] }] },
    { boards: 1, count: 2, stocks: [{ code: "2", name: "乙", boards: 1, first_seal: null, tags: [] }, { code: "3", name: "丙", boards: 1, first_seal: "100000" }] },
  ] } as unknown as BoardLadder;
  const one = lineDayOf("2026-12-24", ladder);
  assert.deepEqual([one.available, one.total, one.unknown], [true, 3, 1]);
  assert.deepEqual(one.stocks[0], { code: "1", name: "甲", boards: 2, first: "092500", tags: ["机器人"] });
  assert.deepEqual(one.stocks[2]!.tags, []);
  assert.equal(lineDayOf("2026-12-24", { ...ladder, reason_available: false } as BoardLadder).available, false);
  assert.equal(lineDayOf("2026-12-24", null).available, false);
  assert.equal(factsOf(["机器人"], lineDayOf("2026-12-24", null)), null);
});

test("分支：并进来的写法和票全在这条线里的别的线，各几只；历史某天的状态按到那天为止算", () => {
  const book = buildLineBook(realDays()), branches = book.branches("机器人", "2026-12-24");
  assert.deepEqual(branches.slice(0, 3), [{ tag: "人形机器人", count: 19 }, { tag: "减速器", count: 7 }, { tag: "机器人零部件", count: 4 }]);
  assert.ok(branches.every(b => b.tag !== "机器人" && b.count > 0));
  assert.deepEqual(book.branches("人形机器人", "2026-12-24"), [], "分支自己不再往下拆");
  assert.equal(book.statusAt("海南自贸港", "2026-12-22"), "连续 3 天以上");
  assert.equal(book.statusAt("海南自贸港", "2026-12-18"), "", "窗口第一天说不出新旧");
  assert.equal(book.statusAt("算力", "2026-12-24"), "连续 5 天以上");
});

test("昨天的票今天怎样：接着涨停、炸板、跌停分开数，没接上的算平均涨跌幅", () => {
  const ladder = { available: true, prev_available: true, levels: [
    { boards: 2, stocks: [{ code: "1", name: "甲" }], fell: [
      { code: "2", name: "乙", outcome: "炸板", ret: 4 }, { code: "3", name: "丙", outcome: "跌停", ret: -10 },
      { code: "4", name: "丁", outcome: "没涨停", ret: 3 }, { code: "5", name: "戊", outcome: "停牌", ret: 0 }] },
    { boards: 1, stocks: [{ code: "9", name: "新" }], fell: [] },
  ] } as unknown as BoardLadder;
  const f = followOf(["1", "2", "3", "4", "5", "6"], "2026-12-23", ladder)!;
  assert.deepEqual([f.total, f.up, f.broken.map(s => s.name), f.down.map(s => s.name), f.rest, f.unknown], [6, 1, ["乙"], ["丙"], 2, 1]);
  assert.equal(f.ret, -1, "停牌的不进平均");
  assert.equal(followOf(["1"], "2026-12-23", { ...ladder, prev_available: false } as BoardLadder), null);
});

test("自管名单按代码数当天几只、最高几板；这天没取到就不给数", () => {
  const days = realDays(), last = days.at(-1)!;
  const facts = factsOfCodes(new Set(["002101", "000000"]), last)!;
  assert.deepEqual([facts.count, facts.highest, facts.leaders[0]!.name], [1, 3, "广东鸿图"]);
  assert.equal(factsOfCodes(new Set(["002101"]), { ...last, available: false }), null);
});
