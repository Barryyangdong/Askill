/**
 * 多空辩论的短线档案:四块的拼装、缺口写原因不写 0、日期不晚于资料日、不带个人数据,
 * 资料包按份数分字数,数字复核与结构化结论能认短线档案的编号和数值,大文件按页读取。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { advanceDebate, allotBudget, getDebate, renderDossier, resetDebates, startDebate } from "../src/debate.ts";
import { DOCUMENT_LIMITS, partialNote, readPublicDocument, resetRefusedDocuments } from "../src/debate_documents.ts";
import { parseVerdict } from "../src/debate_verdict.ts";
import { FINANCE_DEBATE } from "../src/finance/debate_policy.ts";
import {
  DOSSIER_ORDER, SHORTLINE_BLOCKS, dragonBlock, marketBlock, panelHasDay, readingsTier, shrinkAnnouncements, shrinkFinancials, stockBlock, themeBlock,
  type DayBar, type MarketInput, type QuoteFacts,
} from "../src/finance/debate_shortline.ts";
import type { DossierDay, StockDossier } from "../src/finance/contract/stock.ts";
import { linesOf, type DayLines } from "../src/finance/shortline/theme_line_day.ts";
import type { LadderView } from "../src/finance/shortline/theme_lines.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const made: string[] = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// ---------------------------------------------------------------- 夹具:一只连续三个一字板的票(虚构)

const SYM = "000888";
const DATE = "2026-12-11";
const WINDOW = Array.from({ length: 20 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 10, 12) + i * 86_400_000);
  return d.toISOString().slice(0, 10);
}).slice(0, 19).concat(DATE);
const day = (date: string, boards: number | null, extra: Partial<DossierDay> = {}): DossierDay => ({
  date, limit_up: boards !== null, boards, label: boards ? `${boards}板` : null, first_seal: boards ? "09:25:00" : null, last_seal: boards ? "09:25:00" : null,
  broken_times: boards ? 0 : null, seal_fund: boards ? 5e8 : null, reason: boards ? "冰雪旅游+机场通航" : null, tags: boards ? ["冰雪旅游", "机场通航"] : [], missing: null, ...extra,
});
const DAYS = WINDOW.map((d, i) => day(d, i === 17 ? 1 : i === 18 ? 2 : i === 19 ? 3 : null, i === 0 ? { missing: "源站给空池" } : {}));
const DOSSIER: StockDossier = {
  symbol: SYM, name: "某某旅游", date: DATE, window: WINDOW, days: DAYS, limit_up_count: 3, last_limit_up: DAYS[19]!, streak: 3,
  themes: [], theme_date: DATE,
  dragon: [{ date: WINDOW[18]!, board: "日涨幅偏离值达7%", pct: 10, span: 1, total_net: 1.2e8, hot_net: 5e7, institution_net: -2e7,
    hot: [{ name: "某游资", seat: "某营业部", buy: 6e7, sell: 1e7, net: 5e7 }] }],
  alerts: [], sentence: "", gaps: ["龙虎榜有 1 天没核验（11-20）"], generated_at: "2026-12-11T08:00:00Z",
};
const QUOTE: QuoteFacts = { period: DATE, price: 14.42, last_close: 13.11, open: 14.42, high: 14.42, low: 14.42, change_pct: 9.99, turnover_rate: 3.33,
  amount_wan: 25314, volume_ratio: 0.38, limit_up: 14.42, limit_down: 11.8, float_cap_yi: 75.98, name: "某某旅游" };
const BARS: DayBar[] = (() => {
  const dates = [...Array.from({ length: 10 }, (_, i) => `2026-11-0${i}`.replace("-0", "-0").slice(0, 10)).map((_, i) => `2026-10-${String(20 + i).padStart(2, "0")}`), ...WINDOW];
  let close = 10;
  return dates.map((date, i) => {
    const pct = i >= dates.length - 3 ? 0.1 : (i % 3) * 0.004 - 0.004;
    const prev = close; close = Math.round(prev * (1 + pct) * 100) / 100;
    return { date, open: prev, high: Math.max(prev, close), low: Math.min(prev, close), close, volume: 100000 + i };
  });
})();
const ABNORMAL = { as_of: DATE, since: WINDOW[0]!, abnormal: { days: 3, up: 10.66, down: null, limit: [20, -20], reached: null },
  severe10: { days: 10, up: 41.16, down: null, limit: [100, -50], reached: null }, severe30: { days: 30, up: 49.61, down: null, limit: [200, -70], reached: null }, same_dir: { up: 1, down: 0, need: 4 }, recent: [{ date: WINDOW[18]!, kind: "abnormal", dir: "up" }], level: 0.53, notes: [] };

type Ev = { id: string; field: string; value: string | number; unit?: string; period: string; note?: string; record_key?: string };
const all = (b: { evidence: Ev[] }) => b.evidence;
const field = (b: { evidence: Ev[] }, f: string) => b.evidence.find((e) => e.field === f);
/** 证据的资料日不晚于资料日:单日或「起~止」都按止日看 */
const notAfter = (evs: Ev[], date: string) => evs.every((e) => (e.period.split("~").pop() ?? "") <= date);

// ---------------------------------------------------------------- 四块

test("个股块:连板、封板细节、封成比、板型、异常波动都在,编号稳定,日期不晚于资料日", () => {
  const { block, gaps } = stockBlock({ symbol: SYM, dossier: DOSSIER, quote: QUOTE, bars: BARS, abnormal: ABNORMAL as never, notices: [{ period: DATE, title: "股票交易异常波动公告" }] });
  assert.equal(block.script, "shortline_stock");
  assert.equal(field(block, "当日连板数")?.value, 3);
  assert.equal(field(block, "最近一次涨停的首次封板时间")?.value, "09:25:00");
  assert.equal(field(block, "最近一次涨停的收盘封单额")?.value, 5);
  assert.equal(field(block, "封成比（收盘封单额 ÷ 当日成交额）")?.value, 1.98);
  assert.match(String(field(block, "当日板型")?.value), /^一字板/);
  assert.equal(field(block, "3个交易日累计偏离值")?.value, 10.66);
  assert.equal(field(block, "异动 / 监管类公告标题")?.value, "股票交易异常波动公告");
  assert.ok(all(block).every((e) => /^ev-sl-[0-9a-f]{12}$/.test(e.id)));
  assert.equal(new Set(all(block).map((e) => e.id)).size, all(block).length, "同一块里编号不重复");
  assert.ok(notAfter(all(block), DATE));
  // 第一天涨停池没取到:写进说明,不当成没涨停
  assert.match(String(field(block, "近20个交易日涨停次数")?.note), /另有 1 天涨停池没取到/);
  // 重取一遍编号不变
  const again = stockBlock({ symbol: SYM, dossier: DOSSIER, quote: QUOTE, bars: BARS, abnormal: ABNORMAL as never, notices: [] });
  assert.equal(field(again.block, "当日连板数")?.id, field(block, "当日连板数")?.id);
  assert.deepEqual(gaps, []);
});

test("个股块:取不到的读数写原因进缺口,不写成 0", () => {
  const { block, gaps } = stockBlock({ symbol: SYM, dossier: null, dossierWhy: "没在时限内取到", quote: null, bars: [], barsWhy: "源站超时", abnormal: { error: "日 K 没取到" }, notices: [] });
  assert.equal(block.evidence.length, 0);
  assert.ok(gaps.includes("短线档案：近 20 个交易日涨停记录没取到（没在时限内取到）"));
  assert.ok(gaps.some((g) => /当日行情没取到/.test(g)));
  assert.ok(gaps.some((g) => /日 K 没取到（源站超时）/.test(g)));
  assert.ok(gaps.some((g) => /异常波动接近度没算出来（日 K 没取到）/.test(g)));
  assert.ok(gaps.every((g) => g.startsWith("短线档案：")));
});

type Hit = [code: string, boards: number, first: string, tags: string];
/** 一天的连板天梯:涨停的,和昨天的票今天没接上的去哪了 */
const LADDER = (hits: Hit[], fell: [string, string][] = []): LadderView => ({ available: true, prev_available: true, reason_available: true, reason_missing: [], total_limit_up: hits.length,
  levels: [{ boards: 1, stocks: hits.map(([code, boards, first_seal, tags]) => ({ code, name: `票${code}`, boards, label: `${boards}板`, first_seal, broken_times: 0, tags: tags.split("+") })),
    fell: fell.map(([code, outcome]) => ({ code, name: `票${code}`, outcome, ret: -2 })) }] });
const LINES = (ladders: LadderView[], end = DATE): DayLines => {
  const window = WINDOW.slice(0, WINDOW.indexOf(end) + 1).slice(-ladders.length), got = linesOf(window, ladders);
  assert.ok(!("why" in got), JSON.stringify(got));
  return got;
};
const CONSUMER: Hit[] = Array.from({ length: 6 }, (_, i) => [`60010${i}`, i ? 1 : 4, "09:30:00", "大消费"]);
const EMPTY = LADDER([]);
/** 昨天冰雪旅游 4 只:今天 2 只接着涨停、1 只炸板、1 只没涨停;今天新来 1 只,写的是「冰雪旅游概念」 */
const PREV_DAY = LADDER([[SYM, 2, "09:25:00", "冰雪旅游+机场通航"], ["600003", 1, "10:00:00", "冰雪旅游"], ["600004", 1, "10:00:00", "冰雪旅游"], ["600005", 1, "10:00:00", "冰雪旅游"]]);
const TODAY = LADDER([...CONSUMER, ["600002", 1, "10:15:00", "冰雪旅游概念"], [SYM, 3, "09:25:00", "冰雪旅游+机场通航"], ["600003", 2, "09:40:00", "冰雪旅游"]], [["600004", "炸板"], ["600005", "没涨停"]]);
const NOW = LINES([EMPTY, EMPTY, LADDER([[SYM, 1, "09:25:00", "冰雪旅游+机场通航"]]), PREV_DAY, TODAY]);

test("题材块:位置、题材里的地位和近 5 日轮动都按题材线数,几种写法并在一起", () => {
  const { block, gaps } = themeBlock(SYM, DOSSIER, new Map([[DATE, NOW]]));
  assert.deepEqual(gaps, []);
  const read = (name: string) => field(block, name)?.value;
  assert.deepEqual([read("题材当日涨停家数"), read("题材按涨停家数的排名"), read("题材最高板"), read("题材状态")], [3, 2, 3, "延续"]);
  assert.equal(read("这条题材线并了哪些涨停原因写法"), "冰雪旅游 2 家、冰雪旅游概念 1 家");
  assert.match(String(read("它在题材里")), /3板，是题材最高板/);
  assert.deepEqual([read("题材内按板数排第几"), read("题材内按首次封板时间排第几"), read("题材最早封板时间")], [1, 1, "09:25:00"]);
  assert.deepEqual([read("前一交易日该题材涨停家数"), read("前一交易日该题材涨停股今日仍涨停"), read("题材延续率（前一日涨停股今日仍涨停的比例）"), read("前一交易日该题材涨停股今日炸板")], [4, 2, 50, 1]);
  assert.deepEqual(block.evidence.filter((e) => e.field === "题材日涨停家数").map((e) => [e.period, e.value]), WINDOW.slice(-5).map((d, i) => [d, [0, 0, 1, 4, 3][i]]));
  assert.equal(read("题材连续有涨停的天数"), 3);
  // 票全在「冰雪旅游」里的「机场通航」不另列一条
  assert.equal(new Set(block.evidence.filter((e) => e.field === "题材当日涨停家数").map((e) => e.record_key)).size, 1);
  // 名单没取到:没有位置,写明为什么;不写 0
  const miss = themeBlock(SYM, DOSSIER, new Map(), `${DATE} 当天的涨停原因没取到`);
  assert.equal(miss.block.evidence.length, 0);
  assert.deepEqual(miss.gaps, [`短线档案：题材线没排全（${DATE} 当天的涨停原因没取到），题材的位置和近 5 日轮动缺一部分`]);
});

test("题材块:涨停原因写的是少见的叫法,照样归到它所在的线,写明原文", () => {
  const rare: StockDossier = { ...DOSSIER, last_limit_up: { ...DAYS[19]!, reason: "冰雪旅游装备+定增", tags: ["冰雪旅游装备", "定增"] } };
  const { block } = themeBlock(SYM, rare, new Map([[DATE, LINES([EMPTY, PREV_DAY, LADDER([[SYM, 3, "09:25:00", "冰雪旅游装备+定增"], ["600003", 2, "09:40:00", "冰雪旅游"]])])]]));
  assert.equal(field(block, "题材当日涨停家数")?.record_key, "冰雪旅游");
  assert.equal(field(block, "它的涨停原因里写的是")?.value, "冰雪旅游装备");
  // 只有公司自己的事:没有位置,把原因写出来
  const own: StockDossier = { ...DOSSIER, last_limit_up: { ...DAYS[19]!, reason: "定增", tags: ["定增"] } };
  const none = themeBlock(SYM, own, new Map([[DATE, LINES([EMPTY, LADDER([[SYM, 3, "09:25:00", "定增"], ...CONSUMER])])]]));
  assert.equal(none.block.evidence.length, 0);
  assert.match(none.gaps[0]!, /的原因「定增」不属于哪条题材线（公司自己的事不算题材）/);
});

test("断板的票:资料日没有和它同题材的涨停时,用它最近一次涨停那天的位置,写明是哪天的;资料日的近 5 日照样看得到它退了", () => {
  const PREV = WINDOW[18]!;
  const broke: StockDossier = { ...DOSSIER, days: DAYS.map((x, i) => (i === 19 ? day(x.date, null) : x)), last_limit_up: DAYS[18]!, limit_up_count: 2, streak: null, theme_date: PREV };
  const { block, gaps } = themeBlock(SYM, broke, new Map([[PREV, LINES([EMPTY, EMPTY, PREV_DAY], PREV)], [DATE, LINES([EMPTY, PREV_DAY, LADDER(CONSUMER, [["600004", "炸板"]])])]]));
  assert.equal(field(block, "题材当日涨停家数")?.period, PREV);
  assert.equal(field(block, "题材当日涨停家数")?.value, 4);
  assert.match(String(field(block, "它在题材里")?.value), /2板/);
  assert.ok(gaps.includes(`短线档案：${DATE} 没有和它同题材的涨停，题材位置用的是它最近一次涨停那天（${PREV}）的`), gaps.join(" / "));
  assert.deepEqual(block.evidence.filter((e) => e.field === "题材日涨停家数").map((e) => [e.period, e.value]), [[WINDOW[17], 0], [PREV, 4], [DATE, 0]]);
  assert.equal(field(block, "题材轮动状态")?.value, "今天没有涨停");
});

test("龙虎榜块:净额换成亿元;有没核验的日子也照样给已核验的上榜天数", () => {
  const { block, gaps } = dragonBlock(SYM, DOSSIER);
  assert.equal(field(block, "上榜买卖席位合计净额")?.value, 1.2);
  assert.equal(field(block, "机构专用席位净额")?.value, -0.2);
  assert.match(gaps[0]!, /龙虎榜有 1 天没核验/);
  const none = dragonBlock(SYM, { ...DOSSIER, dragon: [] });
  assert.equal(field(none.block, "近20个交易日上龙虎榜天数（已核验的日子）")?.value, 0);
  assert.match(String(field(none.block, "近20个交易日上龙虎榜天数（已核验的日子）")?.note), /没核验的日子不算在内/);
});

const MARKET: MarketInput = {
  date: DATE, intraday: false,
  counts: { limit_up: 57, broken: 15, limit_down: 6 },
  emotion: { promote_all: 0.268, promote_1: 0.256, promote_2: 0.429, highest: 5, yzt_avg: 2.19, yzt_median: 1.94, yzt_positive: 0.61, consec_median: 1.94 },
  series: [{ date: WINDOW[18]!, values: { limit_up: 61, highest_board: 5, broken_rate: 0.22, money_effect: 1.2, promotion_1to2: 0.3, deep_loss: 20 }, status: "ok" },
    { date: DATE, values: { limit_up: 57, highest_board: 5, broken_rate: 0.2083, money_effect: 1.94, promotion_1to2: 0.256, deep_loss: 25 }, status: "ok" }],
  tiers: [{ date: WINDOW[18]!, index: 62, tier: "活跃", from: "panel" }],
  tiersWhy: "面板还没算到这天",
  breadth: { up: 2817, down: 2403, flat: 166 },
};

test("大环境块:计数、晋级率换成百分数、近 5 日走向;没有的写原因", () => {
  const { block, gaps } = marketBlock(SYM, MARKET);
  assert.equal(field(block, "全市场涨停家数")?.value, 57);
  assert.equal(field(block, "炸板率（炸板 ÷（涨停 + 炸板））")?.value, 20.83);
  assert.equal(field(block, "连板晋级率（整体）")?.value, 26.8);
  assert.equal(field(block, "上涨占比")?.value, 52.3);
  assert.ok(block.evidence.some((e) => e.field === "近5日·涨停家数" && e.period === WINDOW[18]));
  assert.ok(block.evidence.some((e) => e.field === "近5日·情绪指数" && e.value === 62));
  assert.ok(gaps.includes("短线档案：2026-12-11 情绪指数与档位没有（面板还没算到这天）"));
  assert.ok(notAfter(all(block), DATE));
  const cold = marketBlock(SYM, { ...MARKET, intraday: true, counts: null, countsWhy: "东财池子拒连", emotion: null, emotionWhy: "没取到", series: [], seriesWhy: "没在时限内取到", breadth: null, breadthWhy: "源站只给当天" });
  assert.equal(field(cold.block, "全市场涨停家数"), undefined, "没取到不写 0");
  assert.ok(cold.gaps.some((g) => /盘中读数，收盘前还会变/.test(g)));
  assert.ok(cold.gaps.includes("短线档案：2026-12-11 涨停 / 炸板 / 跌停家数没取到（东财池子拒连）"));
  assert.ok(cold.gaps.includes("短线档案：近 5 日情绪走向没取到（没在时限内取到）"));
});

test("情绪指数:战法面板里没有这天时,用本块的当日读数按开仓读数同一公式现算", () => {
  const t = readingsTier(DATE, MARKET.counts, MARKET.emotion, MARKET.breadth)!;
  // 涨停 57 家、炸板率 20.83%、晋级率 26.8%、昨日涨停中位 1.94%、上涨占比 52.3%、跌停 6 家 → 按权重平均 63.8 分,落在「活跃」
  assert.equal(t.from, "readings");
  assert.ok(Math.abs(t.index - 63.8) <= 0.1, String(t.index));
  assert.equal(t.tier, "活跃");
  assert.match(t.used ?? "", /涨停家数 57家/);
  const m = marketBlock(SYM, { ...MARKET, tiers: [t] });
  const e = field(m.block, "情绪指数")!;
  assert.equal(e.value, t.index);
  assert.match(String((e as { source?: string }).source), /同一公式.*现算/);
  assert.ok(!m.gaps.some((g) => /情绪指数/.test(g)));
  // 读数太少(有数的分项权重不到一半)就不出分,照实写缺口
  assert.equal(readingsTier(DATE, { limit_up: 57, broken: null, limit_down: null }, null, null), null);
  // 面板只认 meta 里记着的日子;没有面板不起 Python
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-panel-"));
  made.push(root);
  assert.equal(panelHasDay({ dataRoot: root }, DATE), false);
  fs.mkdirSync(path.join(root, "tactics", "panel"), { recursive: true });
  fs.writeFileSync(path.join(root, "tactics", "panel", "meta.json"), JSON.stringify({ day_info: { [DATE]: {} } }));
  assert.equal(panelHasDay({ dataRoot: root }, DATE), true);
  assert.equal(panelHasDay({ dataRoot: root }, WINDOW[18]!), false);
});

test("不带个人数据:四块里没有持仓、成本、自选这类字段;取数只用个股档案的公共部分", () => {
  const blocks = [
    stockBlock({ symbol: SYM, dossier: DOSSIER, quote: QUOTE, bars: BARS, abnormal: ABNORMAL as never, notices: [] }).block,
    themeBlock(SYM, DOSSIER, new Map([[DATE, NOW]])).block, dragonBlock(SYM, DOSSIER).block, marketBlock(SYM, MARKET).block,
  ];
  assert.deepEqual(blocks.map((b) => b.script), [...SHORTLINE_BLOCKS]);
  const text = JSON.stringify(blocks);
  for (const word of ["持仓", "成本", "盈亏", "成交记录", "自选", "watchlist", "holding", "position"]) assert.ok(!text.includes(word), word);
  // 「绝不能出现」类:取数模块不引用任何个人台账、持仓或自选的读写
  const src = fs.readFileSync(path.join(HERE, "../src/finance/debate_shortline.ts"), "utf8");
  const imports = src.split("\n").filter((l) => /\bimport\b/.test(l)).join("\n");
  assert.doesNotMatch(imports, /ledger|holdings|positions|watchlist|journal|portfolio/);
  // 本地版档案的异动只收不因持仓才记下的（alertVisible），自选可以给 AI（AGENTS.md §6.2）
  assert.match(src, /stockShortline\(/);
});

test("中长线资料压成摘要:财务只留最近一期和上年同期并算同比,公告标题限条数", () => {
  const fin = shrinkFinancials({ script: "fetch_financials", evidence: [
    { id: "ev-1", field: "revenue_cum", value: 120, unit: "亿元", period: "2026-09-30", note: "长说明" },
    { id: "ev-2", field: "revenue_cum", value: 100, unit: "亿元", period: "2025-09-30" },
    { id: "ev-3", field: "revenue_cum", value: 90, unit: "亿元", period: "2026-06-30" },
    { id: "ev-4", field: "total_assets", value: 500, unit: "亿元", period: "2026-09-30" },
  ] }, SYM);
  const rows = fin.evidence as Ev[];
  assert.deepEqual(rows.filter((e) => e.field === "revenue_cum").map((e) => e.period).sort(), ["2025-09-30", "2026-09-30"]);
  assert.ok(!rows.some((e) => e.field === "total_assets"));
  const yoy = rows.find((e) => /同比/.test(e.field));
  assert.equal(yoy?.value, 20);
  const ann = shrinkAnnouncements({ script: "cninfo_announcements", evidence: Array.from({ length: 30 }, (_, i) => ({ id: `ev-a${i}`, field: "title", value: `普通事项 ${i}`, period: DATE })) });
  assert.ok((ann.evidence ?? []).length <= 12);
});

// ---------------------------------------------------------------- 资料包的字数分配

test("按份数分字数:用不完的额度分给还不够的来源", () => {
  assert.deepEqual(allotBudget([100, 5000, 5000], [1, 1, 1], 6000), [100, 2950, 2950]);
  assert.deepEqual(allotBudget([100, 200], [3, 1], 10000), [100, 200]);
  const [a, b] = allotBudget([9000, 9000], [3, 1], 8000);
  assert.equal(a, 6000); assert.equal(b, 2000);
});

test("资料包:短线档案排最前、份额大;中长线来源被压缩时短线档案仍完整", () => {
  const shortline = { script: "shortline_stock", evidence: Array.from({ length: 30 }, (_, i) => ({ id: `ev-sl-${String(i).padStart(12, "0")}`, field: `读数${i}`, value: i + 0.5, unit: "%", period: DATE })) };
  const long = { script: "fetch_profile", evidence: Array.from({ length: 400 }, (_, i) => ({ id: `ev-p${i}`, field: "资料", value: `第 ${i} 段：${"很长的公司介绍".repeat(20)}`, period: DATE })) };
  const r = renderDossier([shortline, long], FINANCE_DEBATE.budget);
  assert.ok(r.text.indexOf("### shortline_stock") < r.text.indexOf("### fetch_profile"));
  for (const e of shortline.evidence) assert.ok(r.ids.includes(e.id), e.id);
  assert.ok(r.truncated);
  assert.ok(r.text.length <= FINANCE_DEBATE.budget!.total + 2000);
  assert.equal(r.sections.find((s) => s.script === "shortline_stock")?.chars, r.sections.find((s) => s.script === "shortline_stock")?.need);
  assert.equal(DOSSIER_ORDER[0], "shortline_stock");
});

// ---------------------------------------------------------------- 数字复核与结构化结论认短线档案

const made2 = () => { resetDebates(); const d = fs.mkdtempSync(path.join(os.tmpdir(), "vra-debate-sl-")); made.push(d); return d; };

test("数字复核核到短线档案的数值;结论的关键数字和观察点引用短线编号能通过", async () => {
  const D = made2();
  const stock = stockBlock({ symbol: SYM, dossier: DOSSIER, quote: QUOTE, bars: BARS, abnormal: ABNORMAL as never, notices: [] }).block;
  const market = marketBlock(SYM, MARKET).block;
  const seal = field(stock, "封成比（收盘封单额 ÷ 当日成交额）")!;
  const boards = field(stock, "当日连板数")!;
  const promote = field(market, "1进2晋级率")!;
  const id = "shortline-audit";
  await startDebate({ dataRoot: D, id, symbol: SYM, depth: "1", envelopes: [stock, market], gaps: [] });
  const verdict = {
    lean: "pro", confidence: "medium", headline: "地位和封板质量占优", holds_if: ["次日题材涨停家数守住"], breaks_if: ["次日开板不回封"],
    pro: [{ title: "一字三连板", basis: "连板 3 板、封成比 1.98 倍", status: "stands", ev: [boards.id, seal.id] }],
    con: [{ title: "晋级率偏低", basis: "1进2晋级率 25.6%", status: "stands", ev: [promote.id] }],
    agreed: [], gaps: [],
    numbers: [{ value: "1.98倍", label: "封成比", favors: "pro", ev: [seal.id] }, { value: "25.6%", label: "1进2晋级率", favors: "con", ev: [promote.id] }],
    watch: [{ what: "次日封成比是否守住", metric: "封成比", threshold: "不低于 1.98 倍", favors: "pro", ev: [seal.id] }],
  };
  const answers: Record<string, string> = {
    bull: `## 初步倾向\n偏多。\n## 核心论点\n1. **一字三连板**：〔地位与辨识度〕当日连板 3 板，封成比 1.98 倍 [${seal.id}]。`,
    bear: `## 初步倾向\n偏空。\n## 核心论点\n1. **晋级率偏低**：〔情绪周期位置〕1进2晋级率 25.6% [${promote.id}]。`,
    referee: `## 综合判断\n倾向：偏多。封成比 1.98 倍 [${seal.id}]，地位领先。\n\`\`\`verdict\n${JSON.stringify(verdict)}\n\`\`\``,
  };
  const opts = { repoRoot: process.cwd(), dataRoot: D };
  for (const stage of (await getDebate(D, id))!.stages) await advanceDebate(opts, { id, stageId: stage.id }, async () => answers[stage.id]!);
  const st = (await getDebate(D, id))!;
  assert.equal(st.outcome, "completed");
  for (const s of st.stages) {
    assert.equal(s.audit?.loose, 0, `${s.id} 的数字都该核得上：${JSON.stringify(s.audit)}`);
    assert.ok((s.audit?.bound ?? 0) > 0);
  }
  assert.deepEqual(st.verdict?.numbers.map((n) => n.value), ["1.98倍", "25.6%"]);
  assert.equal(st.verdict?.watch[0]?.threshold, "不低于 1.98 倍");
  // 引用资料包里没有的短线编号:这一条被去掉并说明
  const bad = parseVerdict(`x\n\`\`\`verdict\n${JSON.stringify({ ...verdict, numbers: [{ value: "1.98倍", label: "封成比", favors: "pro", ev: ["ev-sl-000000000000"] }] })}\n\`\`\``, { ids: [seal.id, boards.id, promote.id], numberOk: () => true });
  assert.equal(bad.verdict?.numbers.length, 0);
  assert.ok(bad.notes.some((n) => /没有的证据编号/.test(n)));
});

// ---------------------------------------------------------------- 大文件按页读取

/** 拼一份 n 页、每页一行英文的最小 PDF(偏移量按字节算) */
function tinyPdf(pages: number): Buffer {
  const objs: string[] = [];
  const pageIds = Array.from({ length: pages }, (_, i) => 4 + i * 2);
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] /Count ${pages} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pageIds.forEach((p, i) => {
    const body = `BT /F1 12 Tf 72 720 Td (Page ${i + 1} body text ${"x".repeat(2000)}) Tj ET`;
    objs[p] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${p + 1} 0 R >>`;
    objs[p + 1] = `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) { offsets[i] = Buffer.byteLength(out); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("超过整份下载上限的 PDF 按区间只读前几页,缺口写清读了第几页到第几页", async () => {
  const pdf = tinyPdf(12);
  let ranges = 0, whole = 0;
  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
    if (!m) { whole++; res.writeHead(200, { "content-length": pdf.length }); res.end(pdf); return; }
    ranges++;
    const a = Number(m[1]), b = Math.min(Number(m[2]), pdf.length - 1);
    res.writeHead(206, { "content-range": `bytes ${a}-${b}/${pdf.length}`, "content-length": b - a + 1 });
    res.end(pdf.subarray(a, b + 1));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const saved = { ...DOCUMENT_LIMITS };
  try {
    Object.assign(DOCUMENT_LIMITS, { wholeBytes: 4096, rangeChunk: 2048, rangePages: 3 });
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/a.pdf`;
    const r = await readPublicDocument(url);
    assert.equal(r.pages, 12);
    assert.equal(r.readPages, 3);
    assert.equal(r.ranged, true);
    assert.match(r.text, /第 1 页：Page 1 body text/);
    assert.ok(ranges >= 1);
    assert.equal(partialNote("年度报告", r), "年度报告：正文只读了第 1 页到第 3 页（全文 12 页，文件超过 8MB，只取了前面几页），不代表全文核查");
    // 不支持区间读取的服务器:照实说没读到
    Object.assign(DOCUMENT_LIMITS, { wholeBytes: 4096 });
    const plain = http.createServer((_req, res) => { res.writeHead(200, { "content-length": pdf.length }); res.end(pdf); });
    await new Promise<void>((r2) => plain.listen(0, "127.0.0.1", r2));
    try {
      await assert.rejects(readPublicDocument(`http://127.0.0.1:${(plain.address() as { port: number }).port}/b.pdf`), /文档超过 8MB，按页读取也没成（文档不支持按区间读取/);
    } finally { plain.close(); }
    // 分发节点头一次出错(503):隔一下再要一次就给了;请求头像浏览器、来源页是站点自己
    let refused = 0;
    const seen: { ua?: string; referer?: string }[] = [];
    const picky = http.createServer((req, res) => {
      seen.push({ ua: req.headers["user-agent"], referer: req.headers.referer });
      const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
      if (!m) { res.writeHead(200, { "content-length": pdf.length }); res.end(pdf); return; }
      if (refused++ === 0) { res.writeHead(503); res.end(); return; }
      const a = Number(m[1]), b = Math.min(Number(m[2]), pdf.length - 1);
      res.writeHead(206, { "content-range": `bytes ${a}-${b}/${pdf.length}`, "content-length": b - a + 1 });
      res.end(pdf.subarray(a, b + 1));
    });
    await new Promise<void>((r2) => picky.listen(0, "127.0.0.1", r2));
    try {
      const port = (picky.address() as { port: number }).port;
      const got = await readPublicDocument(`http://127.0.0.1:${port}/c.pdf`);
      assert.equal(got.ranged, true);
      assert.match(got.text, /第 1 页：Page 1 body text/);
      assert.ok(refused >= 2);
      assert.ok(seen.every((h) => /Mozilla/.test(h.ua ?? "") && h.referer === `http://127.0.0.1:${port}/`));
    } finally { picky.close(); }
    // 拒绝(403):不重试;同一个地址几个小时内不再去要,直接说没读
    let hits = 0;
    const deny = http.createServer((req, res) => { hits++; if (!req.headers.range) { res.writeHead(200, { "content-length": pdf.length }); res.end(pdf); return; } res.writeHead(403); res.end(); });
    await new Promise<void>((r2) => deny.listen(0, "127.0.0.1", r2));
    try {
      const u = `http://127.0.0.1:${(deny.address() as { port: number }).port}/d.pdf`;
      await assert.rejects(readPublicDocument(u), /按页读取也没成（文档站点拒绝读取（HTTP 403））/);
      assert.equal(hits, 2, "整份一次、区间一次,403 不重试");
      await assert.rejects(readPublicDocument(u), /拒绝读取/);
      assert.equal(hits, 2, "记住了,不再去要");
    } finally { deny.close(); resetRefusedDocuments(); }
  } finally { Object.assign(DOCUMENT_LIMITS, saved); server.close(); }
  assert.ok(whole >= 1);
  assert.equal(partialNote("年报", { pages: 5, readPages: 5 }), "年报：正文较长，只摘了一段，不代表全文核查");
});
