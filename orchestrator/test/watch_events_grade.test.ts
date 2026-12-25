/**
 * 题材等级事件的限次规则（2026-12-25）。
 * 网站版 2026-12-22 / 23 / 24 三天的真实记录：公共事件 474 / 452 / 621 条里 433 / 403 / 553 条是「题材等级升降」，
 * 其中约七成只是 1↔2、2↔3 档，六成是同一个题材来回跳；指数急拉、风向标涨停、新题材被淹在里面，语音也照着念。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_WATCH_CONFIG as CFG } from "../src/finance/shortline/watch_config.ts";
import { GRADE_GAP_MS, GRADE_HOLD_MS, detectEvents, newEventState, type EventSnap, type EventState } from "../src/finance/shortline/watch_events.ts";

const T0 = Date.parse("2026-12-24T09:40:00+08:00");
const LABEL: Record<number, string> = { 5: "主线", 4: "强势", 3: "活跃", 2: "零星", 1: "沉寂" };
const hms = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(t));
/** 第 sec 秒时这几个题材各在几档 */
const at = (sec: number, grades: Record<string, number>): EventSnap => {
  const t = T0 + sec * 1000;
  return { t, hms: hms(t), indices: [], limit_up: null, limit_down: null, top: [], vane: [], grades: Object.entries(grades).map(([name, grade]) => ({ code: `pt${name}`, name, grade, label: LABEL[grade]! })) };
};
const feed = (st: EventState, sec: number, grades: Record<string, number>, cfg = CFG) => detectEvents(st, at(sec, grades), cfg).map((e) => e.msg);
const MIN = 60, HOLD = GRADE_HOLD_MS / 1000, GAP = GRADE_GAP_MS / 1000;

test("题材等级事件：默认只记到了强势（4 档）以上的；1↔2↔3 档怎么跳都不记", () => {
  assert.equal(CFG.events.grade_min, 4);
  const st = newEventState();
  feed(st, 0, { 甲: 1 });
  const seen: string[] = [];
  for (let i = 1; i <= 40; i++) seen.push(...feed(st, i * 30, { 甲: [2, 3, 2, 1][i % 4]! }));
  assert.deepEqual(seen, []);
});

test("题材等级事件：当天第一次升到强势、主线马上记；刚启动时已经在高档的不算此刻发生", () => {
  const st = newEventState();
  assert.deepEqual(feed(st, 0, { 甲: 2, 乙: 5 }), [], "第一轮只记状态");
  assert.deepEqual(feed(st, 5, { 甲: 4, 乙: 5 }), ["题材「甲」升到强势（4 档）"]);
  assert.deepEqual(feed(st, 10, { 甲: 5, 乙: 5 }), ["题材「甲」从强势升到主线（5 档）"]);
  assert.deepEqual(feed(st, 15, { 甲: 5, 乙: 5, 丙: 4 }), [], "中途才进名单的题材：第一次见到只记状态");
  const st2 = newEventState();
  feed(st2, 0, { 丁: 3 });
  assert.deepEqual(feed(st2, 5, { 丁: 5 }), ["题材「丁」升到主线（5 档）"], "从低档直接到主线：只说到了哪一档");
});

test("题材等级事件：在强势线上来回跳只记第一次升上去；稳住 2 分钟的掉档才记", () => {
  const st = newEventState();
  feed(st, 0, { 甲: 3 });
  const seen: string[] = [];
  // 每 30 秒跳一次，跳将近 20 分钟（最后一次停在强势）：每次掉下去都不到 2 分钟就回来
  for (let i = 1; i <= 39; i++) seen.push(...feed(st, i * 30, { 甲: i % 2 ? 4 : 3 }));
  assert.deepEqual(seen, ["题材「甲」升到强势（4 档）"]);
  // 这回掉下去不回来了：满 2 分钟那一轮记一条，之前、之后都不记
  const t = 39 * 30;
  assert.deepEqual(feed(st, t + 30, { 甲: 3 }), [], "刚掉");
  assert.deepEqual(feed(st, t + 30 + HOLD - 5, { 甲: 2 }), [], "还差 5 秒");
  assert.deepEqual(feed(st, t + 30 + HOLD, { 甲: 2 }), ["题材「甲」掉出强势，现在 2 档（零星）"]);
  assert.deepEqual(feed(st, t + 30 + HOLD + 30, { 甲: 1 }), [], "已经记过掉出强势，在低档之间再变不记");
});

test("题材等级事件：掉出去又回来——同一方向半小时内只记一次，回到今天到过的档写「重回」", () => {
  const st = newEventState();
  feed(st, 0, { 甲: 3 });
  assert.deepEqual(feed(st, 10, { 甲: 4 }), ["题材「甲」升到强势（4 档）"]);
  feed(st, 20, { 甲: 3 });
  assert.deepEqual(feed(st, 20 + HOLD, { 甲: 3 }), ["题材「甲」掉出强势，现在 3 档（活跃）"]);
  // 3 分钟后回到强势并稳住：离上次记「升」不到半小时，不记
  const back = 20 + HOLD + 3 * MIN;
  feed(st, back, { 甲: 4 });
  assert.deepEqual(feed(st, back + HOLD + 10, { 甲: 4 }), [], "离上一次升档不到半小时");
  // 一直在强势，过了半小时那一轮补记，写「重回」
  assert.deepEqual(feed(st, 10 + GAP, { 甲: 4 }), ["题材「甲」重回强势（4 档）"]);
  // 紧接着又掉出去、稳住：离上次记「降」还不到半小时，不记；满半小时才记
  feed(st, 10 + GAP + 1, { 甲: 3 });
  assert.deepEqual(feed(st, 10 + GAP + 1 + HOLD, { 甲: 3 }), [], "离上一次降档不到半小时");
  assert.deepEqual(feed(st, 20 + HOLD + GAP, { 甲: 3 }), ["题材「甲」掉出强势，现在 3 档（活跃）"]);
  // 没稳住就回来的：当没发生过，回来时也不再说一遍
  const st2 = newEventState();
  feed(st2, 0, { 乙: 5 });
  feed(st2, 30, { 乙: 4 });
  assert.deepEqual(feed(st2, 60, { 乙: 5 }), []);
  feed(st2, 90, { 乙: 4 });
  assert.deepEqual(feed(st2, 90 + HOLD, { 乙: 4 }), ["题材「乙」从主线降到强势（4 档）"]);
});

test("题材等级事件：使用者把门槛改成 3 档，活跃也记；文案只写已经发生的事", () => {
  const cfg = { ...CFG, events: { ...CFG.events, grade_min: 3 } };
  const st = newEventState();
  feed(st, 0, { 甲: 2 }, cfg);
  const up = detectEvents(st, at(30, { 甲: 3 }), cfg);
  assert.deepEqual(up.map((e) => [e.kind, e.title, e.msg, e.theme, e.id]), [["grade", "题材等级升档", "题材「甲」升到活跃（3 档）", "pt甲", "grade|pt甲|up3|09:40"]]);
  const all = [...up.map((e) => e.msg), ...feed(st, 60, { 甲: 5 }, cfg), ...feed(st, 90, { 甲: 1 }, cfg), ...feed(st, 90 + HOLD, { 甲: 1 }, cfg)];
  assert.deepEqual(all, ["题材「甲」升到活跃（3 档）", "题材「甲」从活跃升到主线（5 档）", "题材「甲」掉出主线，现在 1 档（沉寂）"]);
  for (const m of all) assert.doesNotMatch(m, /建议|可以|应该|关注|机会|买|卖/, m);
});

test("题材等级事件：同一分钟里先到强势、再到主线是两件事，编号不一样，落盘不会把后一条当重复丢掉", () => {
  const st = newEventState();
  feed(st, 0, { 甲: 3 });
  const two = [...detectEvents(st, at(5, { 甲: 4 }), CFG), ...detectEvents(st, at(45, { 甲: 5 }), CFG)];
  assert.deepEqual(two.map((e) => e.msg), ["题材「甲」升到强势（4 档）", "题材「甲」从强势升到主线（5 档）"]);
  assert.equal(two[0]!.ts.slice(0, 5), two[1]!.ts.slice(0, 5));
  assert.equal(new Set(two.map((e) => e.id)).size, 2);
});

test("题材等级事件：一个题材一天记的条数有上限（半小时内每个方向最多一条，外加当天第一次到强势、主线各一条）", () => {
  const st = newEventState();
  feed(st, 0, { 甲: 3 });
  let n = 0;
  // 最坏的情形：每 2 分 10 秒在 3 档和 5 档之间换一次，换 4 小时
  for (let sec = 5; sec <= 4 * 3600; sec += 5) n += feed(st, sec, { 甲: Math.floor(sec / 130) % 2 ? 5 : 3 }).length;
  assert.ok(n <= 1 + 2 * 8 + 1, `4 小时记了 ${n} 条`);
});

test("算等级的依据换了一份（刚启动时连板梯队还没取到，后来才到）：整批跟着变档不是盘面变了，只重记状态", () => {
  const st = newEventState();
  const go = (sec: number, grades: Record<string, number>, basis: string) => detectEvents(st, { ...at(sec, grades), grade_basis: basis }, CFG).map((e) => e.msg);
  assert.deepEqual(go(0, { 甲: 3, 乙: 3, 丙: 2 }, "没有梯队|k"), []);
  assert.deepEqual(go(35, { 甲: 4, 乙: 5, 丙: 2 }, "梯队|k"), [], "梯队到了，最高板有了数：甲、乙本来就在高档");
  assert.deepEqual(go(70, { 甲: 4, 乙: 5, 丙: 4 }, "梯队|k"), ["题材「丙」升到强势（4 档）"], "之后真升上来的照常记");
  // 前几日的记录后来才补上，也是一样
  assert.deepEqual(go(105, { 甲: 5, 乙: 4, 丙: 3 }, "梯队|k2"), []);
  assert.deepEqual(go(105 + HOLD, { 甲: 5, 乙: 4, 丙: 3 }, "梯队|k2"), [], "重记过状态：不会过两分钟再报一条掉档");
});

test("同一轮里几个题材一起升到同一档：并成一条，点涨停最多的三个名，写合起来几只涨停股", () => {
  const st = newEventState();
  const rows = (g: Record<string, [grade: number, limitUp: number]>) => Object.entries(g).map(([name, [grade, limit_up]]) => ({ code: `pt${name}`, name, grade, label: LABEL[grade]!, limit_up }));
  const go = (sec: number, g: Record<string, [number, number]>) => detectEvents(st, { ...at(sec, {}), grades: rows(g), limitUpsOf: (codes) => (codes.length > 1 ? 9 : null) }, CFG);
  go(0, { 信创: [3, 4], 数据安全: [3, 4], 大数据: [3, 4], 数字经济: [4, 6], 白酒: [2, 1], 数据要素: [3, 4] });
  const got = go(35, { 信创: [4, 5], 数据安全: [4, 6], 大数据: [4, 8], 数字经济: [5, 9], 白酒: [2, 1], 数据要素: [4, 7] });
  assert.deepEqual(got.map((e) => [e.msg, e.theme]), [
    ["「大数据」「数据要素」「数据安全」等 4 个题材升到强势（4 档），合起来 9 只涨停股", "pt大数据"],
    ["题材「数字经济」从强势升到主线（5 档）", "pt数字经济"],
  ]);
  assert.equal(new Set(got.map((e) => e.id)).size, 2);
  // 一起掉出去的也并成一条；还在强势以上的分开写
  const low: Record<string, [number, number]> = { 信创: [3, 3], 数据安全: [2, 2], 大数据: [4, 5], 数字经济: [4, 6], 白酒: [1, 0], 数据要素: [4, 5] };
  go(70, low);
  assert.deepEqual(go(70 + HOLD, low).map((e) => e.msg), ["「信创」「数据安全」 2 个题材掉出强势", "题材「数字经济」从主线降到强势（4 档）"]);
});
