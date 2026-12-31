/**
 * 产业链盘面(src/finance/sector_chain.ts):环节表、成分股怎么从题材名单里取、收盘和此刻的事实怎么读、怎么数。
 * 数据全是这里造的小样本,不联网、不读真实行情。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  REST_SEGMENT, chainBody, chainBriefs, chainsFile, coverageOf, indexUniverse, liveFacts, normName, panelFacts, parseChains, resetSectorChain, sealOf,
  sectorChainView, statOf, withBoards, type ChainDef, type DayFacts, type LiveSource, type RecentDays, type SectorChainBody,
} from "../src/finance/sector_chain.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { universeFile, type ThemeDef, type Universe } from "../src/finance/shortline/theme_universe.ts";
import { runView } from "../src/views.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const code = (want: string) => (e: Error & { code?: string }) => e.code === want;

// ---------------------------------------------------------------- 造数

const theme = (name: string, members: string[], kind: ThemeDef["kind"] = "concept", codeOf = `t-${name}`): ThemeDef =>
  ({ code: codeOf, name, kind, level: kind === "industry1" ? 1 : 2, parent: null, parent_overlap: null, cross: false, members });
const universe = (date: string, themes: ThemeDef[]): Universe => ({
  schema: 1, date, built_at: `${date}T09:00:00.000Z`, source: "测试名单", rule: "", themes,
  stocks: Object.fromEntries([...new Set(themes.flatMap((t) => t.members))].map((s) => [s, [`名${s.slice(2)}`, 50, 80, 10]])),
  excluded: [], failed: [], counts: { level1: 0, level2: themes.length, industry2: 0, concept: themes.length, stocks: 0 },
});
const sz = (n: number) => `sz${String(n).padStart(6, "0")}`;

/** 一条小链:总概念「机器人」十只(1–10);减速器取交集、整机整个板块都算;「没有的板块」在名单里找不到 */
const CHAINS: ChainDef[] = parseChains({ chains: [
  { key: "robot", umbrella: ["机器人（总）"], stages: [
    { name: "零部件", segments: [{ name: "减速器", concepts: ["减速器", "没有的板块"] }, { name: "电机", concepts: ["电机Ⅱ"] }] },
    { name: "本体", segments: [{ name: "整机", concepts: ["整机(概念）"], whole: true }] },
  ] },
  { key: "chips", umbrella: [], stages: [{ name: "设计", segments: [{ name: "芯片", concepts: ["芯片"], whole: true }] }] },
] });
const UNI = universe("2026-03-05", [
  theme("机器人(总)", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(sz)),
  theme("减速器", [1, 2, 3, 20, 21].map(sz)),               // 20、21 不在总概念里:不算
  theme("电机Ⅱ", [3, 4, 22].map(sz), "industry2"),
  theme("整机（概念)", [5, 30, 31].map(sz)),                 // whole:30、31 也算
  theme("芯片", [40, 41, 42].map(sz)),
  theme("别的方向", [50, 51, 52, 53, 54].map(sz)),
  theme("别的方向·大", [50, 51, 52, 53, 54, 55, 56].map(sz)),
  theme("通用设备", [6, 7].map(sz), "industry2"),
]);

const COLS = ["code", "name", "mkt", "pc", "c", "amt", "halt", "zt", "zb", "dt", "lb", "first_seal", "float_cap", "tags"];
type Row = { n: number; pct?: number; zt?: boolean; zb?: boolean; dt?: boolean; lb?: number | null; seal?: number | null; halt?: boolean; tags?: string[] | null; name?: string };
const panelRaw = (date: string, rows: Row[]) => ({
  date, cols: COLS,
  rows: rows.map((r) => [String(r.n).padStart(6, "0"), r.name ?? `票${r.n}`, "sz", 10, r.halt ? 10 : Math.round(10 * (1 + (r.pct ?? 0) / 100) * 100) / 100, r.halt ? 0 : 1e8, r.halt === true, r.zt === true, r.zb === true, r.dt === true, r.lb ?? null, r.seal ?? null, 60, r.tags ?? null]),
});
const DAY = "2026-03-05";
const ROWS: Row[] = [
  { n: 1, pct: 10, zt: true, lb: 3, seal: 1402, tags: ["机器人", "减速器"] },
  { n: 2, pct: 10, zt: true, lb: 1, seal: 931, tags: ["减速器"] },
  { n: 3, pct: 10, zt: true, lb: 1, seal: 945 },
  { n: 4, pct: 7.5, zb: true },
  { n: 5, pct: -2 },
  { n: 6, pct: 0 },
  { n: 7, halt: true, zt: true },
  { n: 8, pct: -10, dt: true },
  { n: 9, pct: 3 },
  // 10 当天没有行情
  { n: 30, pct: 1 }, { n: 31, pct: 2 },
  { n: 40, pct: 10, zt: true, lb: 2, seal: 925 }, { n: 41, pct: -1 }, { n: 42, pct: 0.5 },
  { n: 50, pct: 10, zt: true, lb: 1, seal: 1000 }, { n: 51, pct: 10, zt: true, lb: 1, seal: 1010 }, { n: 52, pct: 5, zt: true, lb: 1, name: "ST票52" }, { n: 53, pct: 10, zt: true, lb: 1, seal: 1020 },
  { n: 20, pct: 10, zt: true, lb: 1, seal: 1300 },
];
const FACTS = panelFacts(panelRaw(DAY, ROWS), DAY)!;
const RECENT: RecentDays = { dates: ["2026-03-03", "2026-03-04", DAY], zt: [new Map([[sz(1), 1]]), new Map([[sz(1), 2], [sz(9), 1]]), new Map([...FACTS.rows].flatMap(([s, r]) => (r.zt ? [[s, r.boards] as const] : [])))] };

// ---------------------------------------------------------------- 环节表

test("环节表:仓库里那一张通过校验,和页面的板块一一对应,不写个股", () => {
  const raw = fs.readFileSync(chainsFile(REPO), "utf8");
  const chains = parseChains(JSON.parse(raw));
  const sectors = (JSON.parse(fs.readFileSync(path.join(REPO, "desktop", "src", "verticals", "finance", "data", "sectors.json"), "utf8")) as { sectors: { key: string }[] }).sectors;
  assert.deepEqual(chains.map((c) => c.key).sort(), sectors.map((s) => s.key).sort());
  for (const c of chains) assert.ok(c.stages.flatMap((s) => s.segments).length >= 2, `${c.key} 至少两个环节`);
  // 成分股只从题材名单来:表里不该出现六位代码
  assert.equal(/\d{6}/.test(raw.replace(/"_comment"[^\n]*/, "")), false);
});

test("环节表:写错了直接报出是哪一条", () => {
  const seg = { name: "甲", concepts: ["板块"], whole: true };
  const ok = { key: "aa", umbrella: [], stages: [{ name: "段", segments: [seg] }] };
  assert.equal(parseChains({ chains: [ok] }).length, 1);
  assert.throws(() => parseChains({}), /没有 chains/);
  assert.throws(() => parseChains({ chains: [ok, ok] }), /aa 重复/);
  assert.throws(() => parseChains({ chains: [{ ...ok, key: "A b" }] }), /key 不对/);
  assert.throws(() => parseChains({ chains: [{ ...ok, stages: [{ name: "段", segments: [{ ...seg, whole: undefined }] }] }] }), /没有总概念/);
  assert.throws(() => parseChains({ chains: [{ ...ok, stages: [{ name: "段", segments: [seg, seg] }] }] }), /重复或不合法/);
  assert.throws(() => parseChains({ chains: [{ ...ok, stages: [{ name: "段", segments: [{ ...seg, name: "~rest" }] }] }] }), /重复或不合法/);
  assert.throws(() => parseChains({ chains: [{ ...ok, stages: [{ name: "段", segments: [{ ...seg, concepts: [] }] }] }] }), /板块名的数组/);
  assert.throws(() => parseChains({ chains: [{ ...ok, stages: [{ name: "段", segments: [{ ...seg, concepts: ["先进封装(Chiplet)", "先进封装（Chiplet）"] }] }] }] }), /重复的板块名/);
});

// ---------------------------------------------------------------- 成分股

test("成分股:板块名不看全角半角括号;whole 取整个板块,其余只取同时在总概念里的;对不上的名字列出来", () => {
  assert.equal(normName("共封装光模块(CPO）"), normName("共封装光模块（CPO)"));
  const idx = indexUniverse(UNI, CHAINS);
  const robot = idx.chains.get("robot")!;
  const seg = (name: string) => robot.segments.find((s) => s.name === name)!;
  assert.deepEqual(seg("减速器").syms.sort(), [1, 2, 3].map(sz));
  assert.deepEqual(seg("电机").syms.sort(), [3, 4].map(sz));
  assert.deepEqual(seg("整机").syms.sort(), [5, 30, 31].map(sz));
  assert.deepEqual(robot.missing, ["没有的板块"]);
  assert.deepEqual(seg("减速器").boards, [{ name: "减速器", code: "t-减速器", members: 5 }]);
  assert.equal(robot.all.length, 12, "总概念 10 只 + 整机多出的 2 只");
  assert.deepEqual(robot.rest.sort(), [6, 7, 8, 9, 10].map(sz));
  assert.deepEqual(robot.segmentsOf.get(sz(3)), ["减速器", "电机"]);
  assert.equal(idx.covered.has(sz(20)), false, "不在总概念里的减速器成分不算这条链的");
  assert.equal(idx.covered.has(sz(40)), true);
  assert.equal(idx.industry.get(sz(6)), "通用设备");
  assert.deepEqual(idx.concepts.map((c) => c.name).sort(), ["别的方向", "别的方向·大", "减速器", "机器人(总)"].sort(), "5–250 只的概念板块才拿来归类");
});

test("成分股:同名的两个板块(两家源站各一份)取并集", () => {
  const u = universe(DAY, [theme("芯片", [1, 2].map(sz), "concept", "a"), theme("芯片", [2, 3].map(sz), "concept", "BK1")]);
  const seg = indexUniverse(u, CHAINS).chains.get("chips")!.segments[0]!;
  assert.deepEqual(seg.syms.sort(), [1, 2, 3].map(sz));
  assert.deepEqual(seg.boards.map((b) => b.code), ["a", "BK1"]);
});

// ---------------------------------------------------------------- 每只票的事实

test("首封时刻:面板的整数和梯队的字符串都读成 HH:MM,读不懂的不给", () => {
  assert.equal(sealOf(937), "09:37");
  assert.equal(sealOf(1402), "14:02");
  assert.equal(sealOf(93700), "09:37");
  assert.equal(sealOf("093012"), "09:30");
  assert.equal(sealOf("09:30:12"), "09:30");
  assert.equal(sealOf(null), null);
  assert.equal(sealOf(0), null);
  assert.equal(sealOf("2599"), null);
});

test("收盘事实:停牌的不算涨停、没有涨跌幅;涨停没写连板数按 1 板;原因标签只有涨停的才有", () => {
  const f = FACTS.rows;
  assert.deepEqual({ ...f.get(sz(1))! }, { name: "票1", pct: 10, zt: true, dt: false, broke: false, halted: false, st_up: false, boards: 3, seal: "14:02", cap: 60, amount: 1e8, tags: ["机器人", "减速器"] });
  assert.equal(f.get(sz(3))!.tags, null);
  assert.deepEqual([f.get(sz(4))!.broke, f.get(sz(4))!.zt, f.get(sz(4))!.pct], [true, false, 7.5]);
  assert.deepEqual([f.get(sz(7))!.halted, f.get(sz(7))!.zt, f.get(sz(7))!.pct, f.get(sz(7))!.boards], [true, false, null, 0]);
  assert.equal(f.get(sz(8))!.dt, true);
  assert.equal(panelFacts(panelRaw(DAY, [{ n: 1, pct: 10, zt: true }]), DAY)!.rows.get(sz(1))!.boards, 1);
  assert.equal(panelFacts(panelRaw("2026-03-04", ROWS), DAY), null, "不是这一天的不用");
  assert.equal(panelFacts({ date: DAY, cols: ["code"], rows: [] }, DAY), null);
});

test("此刻事实:现价在涨停价上算涨停,到过涨停价没封住算炸板,连板数和首封读涨停梯队", () => {
  const q = (price: number, high: number) => ({ name: "某票", price, pct: (price / 10 - 1) * 100, high, last_close: 10, amount: 5, limit_up: 11, limit_down: 9, float_cap: 30 });
  const f = liveFacts(DAY, "2026-03-05T02:10:00.000Z", [[sz(1), q(11, 11)], [sz(2), q(10.6, 11)], [sz(3), q(9, 10)], [sz(4), q(11, 11)], [sz(5), { ...q(10.2, 10.3), limit_up: null, limit_down: undefined, float_cap: undefined }]],
    new Map([["000001", { boards: 2, first_seal: "093500" }]]));
  assert.equal(f.live, true);
  assert.deepEqual([f.rows.get(sz(1))!.zt, f.rows.get(sz(1))!.boards, f.rows.get(sz(1))!.seal], [true, 2, "09:35"]);
  assert.deepEqual([f.rows.get(sz(2))!.zt, f.rows.get(sz(2))!.broke, f.rows.get(sz(2))!.pct], [false, true, 6]);
  assert.equal(f.rows.get(sz(3))!.dt, true);
  assert.deepEqual([f.rows.get(sz(4))!.boards, f.rows.get(sz(4))!.seal], [0, null], "梯队里还没有它:连板先空着(withBoards 推算),首封不编");
  assert.equal(f.ladder, true);
  assert.deepEqual([f.rows.get(sz(5))!.zt, f.rows.get(sz(5))!.broke, f.rows.get(sz(5))!.cap], [false, false, null]);
  assert.equal(f.rows.get(sz(1))!.tags, null, "盘中没有涨停原因");
  // 上市头几天没有涨跌幅限制的新股:源站的涨停价是 -1,涨两倍的、跌着的都不算涨停,也不算炸板
  const fresh = liveFacts(DAY, null, [[sz(6), { ...q(31, 33), name: "N新股", limit_up: -1, limit_down: -1 }], [sz(7), { ...q(9.8, 10.6), name: "C次新", limit_up: -1, limit_down: -1 }]], null).rows;
  assert.deepEqual([6, 7].map((n) => { const r = fresh.get(sz(n))!; return [r.zt, r.dt, r.broke, r.pct]; }), [[false, false, false, 210], [false, false, false, -2]]);
});

test("此刻涨停、梯队里没有的:上一日 n 板今天就是 n+1 板,上一日没涨停按 1 板;梯队里有的、收盘读数不动", () => {
  const q = (price: number) => ({ name: "某票", price, pct: 10, high: price, last_close: 10, amount: 5, limit_up: 11, limit_down: 9 });
  const f = liveFacts(DAY, null, [[sz(1), q(11)], [sz(2), q(11)], [sz(3), q(11)], [sz(4), q(10.2)]], new Map([["000001", { boards: 4, first_seal: "093000" }]]));
  const prev = new Map([[sz(1), 1], [sz(2), 2], [sz(4), 3]]);
  const out = withBoards(f, prev);
  assert.deepEqual([1, 2, 3, 4].map((n) => out.rows.get(sz(n))!.boards), [4, 3, 1, 0]);
  assert.equal(withBoards(f, prev), out, "同一份报价、同一份名单只算一次");
  assert.deepEqual([2, 3].map((n) => withBoards(f, null).rows.get(sz(n))!.boards), [1, 1], "上一日没有记录:按 1 板");
  assert.equal(f.rows.get(sz(2))!.boards, 0, "不改原来那份");
  assert.equal(withBoards(FACTS, prev), FACTS, "收盘读数的连板数是定稿的");
  assert.equal(liveFacts(DAY, null, [], null).ladder, false);
});

// ---------------------------------------------------------------- 数出来

test("一条链的盘面:家数、排序、位置、近几日涨停、没归进环节的", () => {
  const idx = indexUniverse(UNI, CHAINS);
  const { chain, expanded } = chainBody(idx, "robot", FACTS, RECENT, "减速器")!;
  // 总数:12 只里 10 号没行情、7 号停牌;其余 10 只涨跌幅合计 31.5,等权平均 3.15
  assert.deepEqual(chain.totals, { stocks: 12, priced: 10, up: 7, down: 2, limit_up: 3, limit_down: 1, broke: 1, halted: 1, avg_pct: 3.15, highest: 3 });
  assert.deepEqual(chain.trend, [{ date: "2026-03-03", limit_up: 1 }, { date: "2026-03-04", limit_up: 2 }, { date: DAY, limit_up: 3 }]);
  assert.deepEqual(chain.stages.map((s) => [s.name, s.segments.map((g) => g.name)]), [["零部件", ["减速器", "电机"]], ["本体", ["整机"]]]);
  const jsq = chain.stages[0]!.segments[0]!;
  assert.deepEqual(jsq.stat, { stocks: 3, priced: 3, up: 3, down: 0, limit_up: 3, limit_down: 0, broke: 0, halted: 0, avg_pct: 10, highest: 3 });
  // 涨停在前:连板多的先,同板数首封早的先
  assert.deepEqual(jsq.stocks.map((r) => r.code), ["000001", "000002", "000003"]);
  assert.equal(jsq.more, 0);
  assert.deepEqual(jsq.trend.map((t) => t.limit_up), [1, 1, 3]);
  const one = jsq.stocks[0]!;
  assert.deepEqual({ ...one }, {
    code: "000001", name: "票1", pct: 10, limit: "up", boards: 3, first_seal: "14:02", broke: false, halted: false, st_up: false, cap_yi: 60, recent: 3,
    reasons: ["机器人", "减速器"], roles: ["龙一"], facts: ["链上最高 3 板", "近 5 日涨停 3 次，链上最多"], segments: ["减速器"],
  });
  assert.deepEqual(jsq.stocks[1]!.roles, ["龙二"]);
  assert.deepEqual(jsq.stocks[1]!.facts, ["首封最早 09:31"]);
  assert.deepEqual(jsq.stocks[2]!.segments, ["减速器", "电机"]);
  // 电机:涨停的 3 号在前,炸板的 4 号跟着
  const dj = chain.stages[0]!.segments[1]!;
  assert.deepEqual(dj.stocks.map((r) => [r.code, r.limit, r.broke]), [["000003", "up", false], ["000004", null, true]]);
  assert.deepEqual(dj.stocks[1]!.facts, ["未涨停里涨幅第一"]);
  // 前排:龙一、龙二,再是其余有标签的
  assert.deepEqual(chain.lead.map((r) => r.code), ["000001", "000002", "000004"]);
  // 近几日涨停最多、但当天在跌的,不算前排
  const faded = chainBody(idx, "robot", FACTS, { ...RECENT, zt: [new Map([[sz(5), 1]]), new Map([[sz(5), 2]]), new Map()] })!.chain;
  assert.deepEqual(faded.stages[1]!.segments[0]!.stocks.find((r) => r.code === "000005")!.facts, ["近 5 日涨停 2 次，链上最多"]);
  assert.equal(faded.lead.some((r) => r.code === "000005"), false);
  // 涨停原因:这条链的涨停股里各标签出现几次
  assert.deepEqual(chain.reasons, [{ tag: "减速器", count: 2 }, { tag: "机器人", count: 1 }]);
  // 接力:上一日(03-04)涨停的 1 号(2 板)、9 号(1 板),今天一只再封、一只 +3%
  assert.deepEqual(chain.follow, {
    date: "2026-03-04", count: 2, limit_up: 1, limit_down: 0, broke: 0, up: 2, down: 0, halted: 0, avg_pct: 6.5, more: 0,
    stocks: [
      { code: "000001", name: "票1", prev_boards: 2, pct: 10, limit: "up", boards: 3, broke: false, halted: false },
      { code: "000009", name: "票9", prev_boards: 1, pct: 3, limit: null, boards: 0, broke: false, halted: false },
    ],
  });
  assert.deepEqual(chain.fallen, [{ code: "000008", name: "票8", segments: [], prev_boards: 0 }]);
  assert.equal(chainBody(idx, "chips", FACTS, RECENT)!.chain.follow, null, "上一日这条链没有涨停:不给");
  // 没归进环节的:涨幅高的在前,没行情的、停牌的在最后;按申万二级行业数
  assert.deepEqual(chain.rest!.stocks.map((r) => r.code), ["000009", "000006", "000008", "000010", "000007"]);
  assert.deepEqual(chain.rest!.stocks.at(-2), { code: "000010", name: "名000010", pct: null, limit: null, boards: 0, first_seal: null, broke: false, halted: false, st_up: false, cap_yi: null, recent: 0, reasons: [], roles: [], facts: [], segments: [] });
  assert.deepEqual(chain.rest!.industries, [{ name: "其他", stocks: 3, limit_up: 0 }, { name: "通用设备", stocks: 2, limit_up: 0 }]);
  assert.deepEqual(chain.missing, ["没有的板块"]);
  assert.deepEqual(expanded, { name: "减速器", stocks: jsq.stocks });
  assert.equal(chainBody(idx, "robot", FACTS, RECENT, REST_SEGMENT)!.expanded!.stocks.length, 5);
  assert.equal(chainBody(idx, "nope", FACTS, RECENT), null);
});

test("环节里票多:先给前 8 只,涨停超过 8 只就把涨停的都给上(最多 16),其余记在 more", () => {
  const many = Array.from({ length: 30 }, (_, i) => 100 + i);
  const u = universe(DAY, [theme("芯片", many.map(sz))]);
  const day = (zt: number) => panelFacts(panelRaw(DAY, many.map((n, i) => (i < zt ? { n, pct: 10, zt: true, lb: 1, seal: 930 + i } : { n, pct: 5 - i * 0.1 }))), DAY)!;
  const seg = (zt: number) => chainBody(indexUniverse(u, CHAINS), "chips", day(zt), { dates: [DAY], zt: [new Map()] })!.chain.stages[0]!.segments[0]!;
  assert.deepEqual([seg(2).stocks.length, seg(2).more], [8, 22]);
  assert.deepEqual([seg(11).stocks.length, seg(11).more], [11, 19]);
  assert.deepEqual([seg(20).stocks.length, seg(20).more], [16, 14]);
  assert.equal(seg(11).stocks.every((r) => r.limit === "up"), true);
});

test("前几天的涨停记录没读全:近几日涨停给 null,不按 0 算", () => {
  const { chain } = chainBody(indexUniverse(UNI, CHAINS), "robot", FACTS, { dates: ["2026-03-04", DAY], zt: [null, RECENT.zt[2]!] })!;
  assert.deepEqual(chain.trend, [{ date: "2026-03-04", limit_up: null }, { date: DAY, limit_up: 3 }]);
  assert.equal(chain.stages[0]!.segments[0]!.stocks[0]!.recent, null);
  assert.deepEqual(chain.stages[0]!.segments[0]!.stocks[0]!.facts, ["链上最高 3 板"]);
  assert.equal(chain.follow, null, "上一日的记录没读到:接力那一块不给,不按 0 算");
});

test("ST:涨停、炸板不计入,不排龙一龙二领涨,名单里照样标出来;跌停照算(和盯盘、复盘同一口径)", () => {
  // 1 号改成 ST、7 连板,涨幅也最高;4 号改成 ST 炸板;8 号改成 ST 跌停
  const rows = ROWS.map((r) => (r.n === 1 ? { ...r, name: "*ST票1", lb: 7, pct: 10.5 } : r.n === 4 ? { ...r, name: "ST票4", pct: 9 } : r.n === 8 ? { ...r, name: "ST票8" } : r));
  const facts = panelFacts(panelRaw(DAY, rows), DAY)!;
  assert.deepEqual([facts.rows.get(sz(1))!.zt, facts.rows.get(sz(1))!.st_up, facts.rows.get(sz(1))!.boards, facts.rows.get(sz(4))!.broke, facts.rows.get(sz(8))!.dt], [false, true, 0, false, true]);
  const { chain } = chainBody(indexUniverse(UNI, CHAINS), "robot", facts, { dates: [DAY], zt: [new Map([[sz(2), 1], [sz(3), 1]])] })!;
  assert.deepEqual([chain.totals.limit_up, chain.totals.broke, chain.totals.limit_down, chain.totals.highest], [2, 0, 1, 1]);
  assert.deepEqual(chain.lead.map((r) => [r.code, r.roles]), [["000002", ["龙一"]], ["000003", ["龙二"]], ["000009", []]], "前排里没有 ST");
  const st = chain.stages[0]!.segments[0]!.stocks.find((r) => r.code === "000001")!;
  assert.deepEqual([st.limit, st.st_up, st.roles, st.facts], [null, true, [], []]);
  assert.equal(chain.fallen[0]!.name, "ST票8");
  // 盘中也一样
  const q = (name: string, price: number, high: number) => ({ name, price, pct: (price / 10 - 1) * 100, high, last_close: 10, amount: 5, limit_up: 11, limit_down: 9, float_cap: 30 });
  const now = liveFacts(DAY, null, [[sz(1), q("*ST甲", 11, 11)], [sz(2), q("ST乙", 10.5, 11)], [sz(3), q("ST丙", 9, 10)]], new Map([["000001", { boards: 5, first_seal: "093000" }]])).rows;
  assert.deepEqual([1, 2, 3].map((n) => { const r = now.get(sz(n))!; return [r.zt, r.st_up, r.broke, r.dt, r.boards]; }), [[false, true, false, false, 0], [false, false, false, false, 0], [false, false, false, true, 0]]);
});

test("每条链一行、全市场涨停有多少在链上、不在链上的集中在哪(同一批票只留一个板块,ST 不算)", () => {
  const idx = indexUniverse(UNI, CHAINS);
  assert.deepEqual(chainBriefs(idx, FACTS), [
    { key: "robot", stocks: 12, limit_up: 3, limit_down: 1, up: 7, down: 2, priced: 10, highest: 3, avg_pct: 3.15, top_segment: { name: "减速器", limit_up: 3 } },
    { key: "chips", stocks: 3, limit_up: 1, limit_down: 0, up: 2, down: 1, priced: 3, highest: 2, avg_pct: 3.17, top_segment: { name: "芯片", limit_up: 1 } },
  ]);
  // 全市场 8 只涨停(另有 ST52 不算):1、2、3、40 在链上;50、51、53、20 不在
  assert.deepEqual(coverageOf(idx, FACTS), { market_limit_up: 8, on_chains: 4, uncovered: [
    { name: "别的方向", code: "t-别的方向", members: 5, limit_up: 3, stocks: [{ code: "000050", name: "票50" }, { code: "000051", name: "票51" }, { code: "000053", name: "票53" }] },
  ] });
  // 只有两只凑在一个板块里的不说「集中」
  const two = panelFacts(panelRaw(DAY, ROWS.filter((r) => r.n !== 53)), DAY)!;
  assert.deepEqual(coverageOf(idx, two), { market_limit_up: 7, on_chains: 4, uncovered: [] });
  assert.deepEqual(statOf([sz(999)], FACTS.rows), { stocks: 1, priced: 0, up: 0, down: 0, limit_up: 0, limit_down: 0, broke: 0, halted: 0, avg_pct: null, highest: 0 });
});

// ---------------------------------------------------------------- 视图

function world(t: test.TestContext, days: string[], uniDates: string[] = days.slice(-1)) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sector-chain-"));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); resetSectorChain(); });
  resetSectorChain();
  const repo = path.join(root, "repo"), data = path.join(root, "data");
  fs.mkdirSync(path.dirname(chainsFile(repo)), { recursive: true });
  fs.writeFileSync(chainsFile(repo), JSON.stringify({ chains: CHAINS }));
  for (const d of days) {
    const file = path.join(data, "tactics", "panel", d.slice(0, 4), `${d}.json.gz`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 最后一天用上面那份;之前每天只有 1 号涨停
    fs.writeFileSync(file, gzipSync(JSON.stringify(panelRaw(d, d === days.at(-1) ? ROWS : [{ n: 1, pct: 10, zt: true, lb: 1, seal: 935 }, { n: 2, pct: 1 }]))));
  }
  for (const d of uniDates) { fs.mkdirSync(path.dirname(universeFile(data, d)), { recursive: true }); fs.writeFileSync(universeFile(data, d), JSON.stringify({ ...UNI, date: d })); }
  return { ctx: { repoRoot: repo, dataRoot: data, python: "python", node: process.execPath }, data };
}
const DAYS6 = ["2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04", DAY];
const noLive = { live: async () => null, now: () => new Date("2026-03-05T12:00:00Z") };

test("视图:没带日期给最新一个有收盘读数的交易日;带日期给那一天;近 5 个交易日的涨停数", async (t) => {
  const { ctx } = world(t, DAYS6);
  const b = await sectorChainView(ctx, { key: "robot" }, undefined, noLive);
  assert.deepEqual([b.available, b.date, b.live, b.as_of], [true, DAY, false, null]);
  assert.deepEqual(b.universe, { date: DAY, source: "测试名单" });
  assert.deepEqual(b.days, DAYS6.slice(1));
  assert.deepEqual(b.chain!.trend.map((x) => x.limit_up), [1, 1, 1, 1, 3]);
  assert.equal(b.chain!.stages[0]!.segments[0]!.stocks[0]!.recent, 5);
  assert.deepEqual(b.chains.map((c) => c.key), ["robot", "chips"]);
  assert.equal(b.coverage!.market_limit_up, 8);
  assert.deepEqual(b.notes, ["这几个板块在 2026-03-05 的名单里没找到，没算进来：没有的板块"]);
  assert.equal(b.expanded, null);
  const old = await sectorChainView(ctx, { key: "robot", date: "2026-03-04" }, undefined, noLive);
  assert.deepEqual([old.date, old.chain!.totals.limit_up, old.days.length], ["2026-03-04", 1, 5]);
  // 只要每条链一行:不给 key
  const brief = await sectorChainView(ctx, {}, undefined, noLive);
  assert.deepEqual([brief.chain, brief.chains.length], [null, 2]);
  // 展开一个环节
  const full = await sectorChainView(ctx, { key: "robot", seg: "电机" }, undefined, noLive);
  assert.deepEqual(full.expanded!.stocks.map((r) => r.code), ["000003", "000004"]);
});

test("视图:问错了直接拒绝;没有的日子写明原因,不给 0", async (t) => {
  const { ctx } = world(t, DAYS6);
  await assert.rejects(sectorChainView(ctx, { key: "nope" }, undefined, noLive), code("bad_query"));
  await assert.rejects(sectorChainView(ctx, { key: "robot", date: "20260305" }, undefined, noLive), code("bad_query"));
  await assert.rejects(sectorChainView(ctx, { key: "robot", seg: "没有的环节" }, undefined, noLive), code("bad_query"));
  await assert.rejects(sectorChainView(ctx, { seg: "减速器" }, undefined, noLive), code("bad_query"));
  const late = await sectorChainView(ctx, { key: "robot", date: "2026-03-06" }, undefined, noLive);
  assert.deepEqual([late.available, late.chains.length, late.chain], [false, 0, null]);
  assert.match(late.reason!, /2026-03-06 的收盘读数还没出来（交易日 17:30 之后更新），现在最新到 2026-03-05/);
  const gap = await sectorChainView(ctx, { key: "robot", date: "2026-03-01" }, undefined, noLive);
  assert.match(gap.reason!, /2026-03-01 没有收盘读数/);
});

test("视图:一份收盘读数都没有、名单没建好、环节表坏了,各自写明", async (t) => {
  const empty = world(t, [], []);
  assert.match((await sectorChainView(empty.ctx, { key: "robot" }, undefined, noLive)).reason!, /收盘读数还没有/);
  const noList = world(t, DAYS6, []);
  assert.match((await sectorChainView(noList.ctx, { key: "robot" }, undefined, noLive)).reason!, /题材名单还没建好/);
  const broken = world(t, DAYS6);
  fs.writeFileSync(chainsFile(broken.ctx.repoRoot), "{");
  assert.match((await sectorChainView(broken.ctx, { key: "robot" }, undefined, noLive)).reason!, /环节表读不出来/);
});

test("视图:看的那天之前没有留存的名单,用最早的一份并写明", async (t) => {
  const { ctx } = world(t, DAYS6, ["2026-03-04", DAY]);
  const b = await sectorChainView(ctx, { key: "robot", date: "2026-03-02" }, undefined, noLive);
  assert.equal(b.universe!.date, "2026-03-04");
  assert.ok(b.notes.includes("成分股用的是 2026-03-04 的名单（2026-03-02 当天的名单没有留存）"));
  assert.equal(b.notes.some((n) => n.includes("东财的补充板块")), false, "名单没记这一项:不说");
  // 名单里东财的补充一个都没有:写明成分会偏少
  fs.writeFileSync(universeFile(ctx.dataRoot, DAY), JSON.stringify({ ...UNI, date: DAY, counts: { ...UNI.counts, em_concept: 0 } }));
  assert.ok((await sectorChainView(ctx, { key: "robot", date: DAY }, undefined, noLive)).notes.includes("2026-03-05 的名单缺东财的补充板块，有的环节成分股会比平时少"));
  // 有不晚于那天的名单:用最近的一份
  assert.equal((await sectorChainView(ctx, { key: "robot", date: DAY }, undefined, noLive)).universe!.date, DAY);
});

const liveSource = (day: string, uni: string): LiveSource => ({
  facts: liveFacts(day, `${day}T02:30:00.000Z`, [[sz(1), { name: "票1", price: 11, pct: 10, high: 11, last_close: 10, amount: 3, limit_up: 11, limit_down: 9 }], [sz(2), { name: "票2", price: 10.5, pct: 5, high: 11, last_close: 10, amount: 2, limit_up: 11, limit_down: 9 }]], new Map([["000001", { boards: 4, first_seal: "092500" }]])),
  universe: { date: uni },
});

test("视图:有比收盘读数更新的此刻报价就用它;同一天两样都有用收盘的", async (t) => {
  const { ctx } = world(t, DAYS6);
  const at = { now: () => new Date("2026-03-06T02:31:00Z") };
  const b = await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => liveSource("2026-03-06", DAY) });
  assert.deepEqual([b.date, b.live, b.as_of], ["2026-03-06", true, "2026-03-06T02:30:00.000Z"]);
  assert.deepEqual(b.days, [...DAYS6.slice(2), "2026-03-06"]);
  const top = b.chain!.stages[0]!.segments[0]!.stocks;
  assert.deepEqual(top.map((r) => [r.code, r.limit, r.boards, r.first_seal, r.broke, r.reasons.length]), [["000001", "up", 4, "09:25", false, 0], ["000002", null, 0, null, true, 0], ["000003", null, 0, null, false, 0]]);
  assert.deepEqual(b.chain!.trend.map((x) => x.limit_up), [1, 1, 1, 3, 1]);
  assert.ok(b.notes.some((n) => n.startsWith("这是此刻的报价")));
  // 收盘后、第二天休市时扫的:还是那一天的价,不说成此刻
  for (const as_of of ["2026-03-06T07:01:00.000Z", "2026-03-07T02:30:00.000Z"]) {
    const over = await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => { const s = liveSource("2026-03-06", DAY); return { ...s, facts: { ...s.facts, as_of } }; } });
    assert.ok(over.notes.some((n) => n.startsWith("这是收盘时的报价")), as_of);
    assert.equal(over.notes.some((n) => n.startsWith("这是此刻的报价")), false, as_of);
  }
  // 指名要今天:也是此刻的
  assert.equal((await sectorChainView(ctx, { key: "robot", date: "2026-03-06" }, undefined, { ...at, live: async () => liveSource("2026-03-06", DAY) })).live, true);
  // 指名要昨天:收盘的
  assert.equal((await sectorChainView(ctx, { key: "robot", date: DAY }, undefined, { ...at, live: async () => liveSource("2026-03-06", DAY) })).live, false);
  // 报价日已经有收盘读数了:用收盘的(有炸板、涨停原因)
  const settled = await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => liveSource(DAY, DAY) });
  assert.deepEqual([settled.date, settled.live], [DAY, false]);
  // 梯队没取到:连板按上一交易日推算(03-05 是 3 板,今天就是 4 板),并写明
  const bare = await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => {
    const src = liveSource("2026-03-06", DAY), rows = new Map([...src.facts.rows].map(([k, r]) => [k, { ...r, boards: 0, seal: null }] as const));
    return { ...src, facts: { ...src.facts, ladder: false, rows } };
  } });
  assert.deepEqual([bare.chain!.stages[0]!.segments[0]!.stocks[0]!.boards, bare.chain!.stages[0]!.segments[0]!.stocks[0]!.first_seal], [4, null]);
  assert.ok(bare.notes.includes("涨停梯队暂时没取到：连板数按上一个交易日的收盘记录推算，首封时刻先空着"));
  assert.equal(b.notes.some((n) => n.includes("梯队暂时没取到")), false);
  // 接力:03-05 涨停的 1、2、3 号,今天 1 号再封、2 号炸板、3 号没有报价
  assert.deepEqual([b.chain!.follow!.date, b.chain!.follow!.count, b.chain!.follow!.limit_up, b.chain!.follow!.broke, b.chain!.follow!.up], [DAY, 3, 1, 1, 2]);
  // 此刻读数取的时候出错:当作没有
  assert.equal((await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => { throw new Error("x"); } })).live, false);
});

test("视图:今天开市、已经开盘却没有此刻的报价,写明显示的是哪天", async (t) => {
  const { ctx, data } = world(t, DAYS6);
  const facts = { last_trading_day: "2026-03-06", previous_trading_day: DAY, is_today_trading_day: true, session_phase: "trading" as const };
  t.after(() => resetCalendarCache());
  rememberCalendar(data, "2026-03-06", facts, [...DAYS6, "2026-03-06"]);
  const open = await sectorChainView(ctx, { key: "robot" }, undefined, { live: async () => null, now: () => new Date("2026-03-06T02:31:00Z") });
  assert.equal(open.behind, "今天的读数暂时没取到，先显示 2026-03-05 的收盘读数");
  // 还没开盘:不说
  const early = await sectorChainView(ctx, { key: "robot" }, undefined, { live: async () => null, now: () => new Date("2026-03-06T00:30:00Z") });
  assert.equal(early.behind, null);
  // 今天不开市:不说
  rememberCalendar(data, "2026-03-07", { ...facts, is_today_trading_day: false, session_phase: "non_trading_day" as const }, DAYS6);
  const weekend = await sectorChainView(ctx, { key: "robot" }, undefined, { live: async () => null, now: () => new Date("2026-03-07T03:00:00Z") });
  assert.equal(weekend.behind, null);
});

test("视图:收盘读数缺了几天,不拿更早的一天当「上个交易日」", async (t) => {
  // 收盘读数只到 03-05,今天是 03-10:中间 03-06、03-09 两天没有
  const { ctx, data } = world(t, DAYS6);
  t.after(() => resetCalendarCache());
  const today = "2026-03-10", gap = [...DAYS6, "2026-03-06", "2026-03-09", today];
  rememberCalendar(data, today, { last_trading_day: today, previous_trading_day: "2026-03-09", is_today_trading_day: true, session_phase: "trading" as const }, gap);
  const at = { now: () => new Date(`${today}T02:31:00Z`), live: async () => liveSource(today, DAY) };
  const b = await sectorChainView(ctx, { key: "robot" }, undefined, at);
  assert.deepEqual([b.date, b.live], [today, true]);
  assert.deepEqual(b.days, ["2026-03-04", DAY, "2026-03-06", "2026-03-09", today]);
  // 没有的那两天是「没有」,不是 0,也不往前挪
  assert.deepEqual(b.chain!.trend.map((x) => x.limit_up), [1, 3, null, null, 1]);
  assert.equal(b.chain!.follow, null);
  assert.equal(b.chain!.fallen.every((r) => r.prev_boards === 0), true);
  assert.ok(b.notes.includes("2026-03-09 的收盘读数还没有，上个交易日涨停的今天怎么样先不列"));
  // 梯队也没取到:说清连板数没有依据
  const bare = await sectorChainView(ctx, { key: "robot" }, undefined, { ...at, live: async () => {
    const src = liveSource(today, DAY), rows = new Map([...src.facts.rows].map(([k, r]) => [k, { ...r, boards: 0, seal: null }] as const));
    return { ...src, facts: { ...src.facts, ladder: false, rows } };
  } });
  assert.ok(bare.notes.some((n) => n.includes("连板数先都按 1 板写")));
  // 看的是一整段都有的往日:日历和收盘读数排出来一样
  const old = await sectorChainView(ctx, { key: "robot", date: DAY }, undefined, at);
  assert.deepEqual(old.days, DAYS6.slice(1));
  assert.equal(old.chain!.follow!.date, "2026-03-04");
});

test("登记的视图:没带日期给最新一个有收盘读数的交易日", async (t) => {
  const { ctx } = world(t, DAYS6);
  const b = await runView(ctx, "sector_chain", { key: "robot" }, AbortSignal.timeout(10_000)) as SectorChainBody;
  assert.deepEqual([b.available, b.date, b.live, b.chain!.totals.limit_up], [true, DAY, false, 3]);
});

test("真实形状的面板原文:列多、顺序不同也读得出", () => {
  const raw = { date: DAY, cols: ["name", "mkt", "code", "o", "pc", "c", "zt", "dt", "extra"], rows: [["甲", "sh", "600001", 9.9, 10, 11, true, false, 1], ["乙", "bj", "830001", 1, 10, 7, false, true, 1], ["丙", "hk", "00001", 1, 10, 7, false, false, 1]] };
  const f: DayFacts = panelFacts(raw, DAY)!;
  assert.deepEqual([...f.rows.keys()], ["sh600001", "bj830001"]);
  assert.deepEqual([f.rows.get("sh600001")!.boards, f.rows.get("sh600001")!.seal, f.rows.get("sh600001")!.broke, f.rows.get("bj830001")!.pct], [1, null, false, -30]);
});
