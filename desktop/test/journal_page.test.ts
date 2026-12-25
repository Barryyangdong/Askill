// 交易日志页:用后端真算出来的视图(合成交易,不是任何人的持仓)渲染,断言用户看得到什么、隐私模式遮了什么。
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { MASK } from "../src/verticals/finance/lib/privacy.ts";
import { importReview } from "../src/verticals/finance/journal/importReviewModel.ts";
import {
  boardText, dayRecap, equityChart, lossLeaders, fillsPayload, journalDays, pickJournalDay, withDividends, maskJournalText, parseNum, rowState, ruleValueText, violationText,
  type EnvRow, type JournalRow, type JournalView, type Violation,
} from "../src/verticals/finance/lib/journal.ts";

const VIEW = JSON.parse(readFileSync(new URL("./fixtures/journal-view.json", import.meta.url), "utf8")) as Extract<JournalView, { available: true }>;
const keyOf = (symbol: string) => VIEW.rows.find((r) => r.symbol === symbol)!.key;
const envRow = (symbol: string, extra: Partial<EnvRow>): EnvRow => ({
  key: keyOf(symbol), date: VIEW.rows.find((r) => r.symbol === symbol)!.date,
  mood: "中性", score: 50, money_effect: null, board: "没碰涨停", boards: null, first_seal: null, broken_times: null, industry: null, why: null, ...extra,
});
const ENV = {
  available: true, gaps: ["1 笔的入场日还没有收盘数据（每个交易日 17:30 更新），更新后自动补上"], note: "按入场那天收盘后的情况分。",
  rows: [
    envRow("600001", { mood: "高潮", score: 85.2, money_effect: 1.2, board: "首板", boards: 1, first_seal: "09:31:05", broken_times: 1, industry: "半导体" }),
    envRow("002002", { mood: "冰点", score: 9.7, money_effect: -2.5, board: "炸板", broken_times: 2, industry: "银行" }),
    envRow("300003", { mood: null, score: null, board: null, why: "pending" }),
  ],
  by_mood: [{ key: "高潮", count: 1, scored: 1, money_scored: 1, net_pnl: 984.29, win_rate: 1, avg: 9.84, best: 9.84, worst: 9.84 }],
  by_board: [{ key: "首板", count: 1, scored: 1, money_scored: 1, net_pnl: 984.29, win_rate: 1, avg: 9.84, best: 9.84, worst: 9.84 }],
};
const done = <T>(data: T) => ({ state: "done" as const, data });
const noop = async () => undefined;

async function render(file: string, name: string, props: Record<string, unknown>): Promise<{ html: string; text: string }> {
  return withRenderer(async (r) => {
    const mod = await r.load(`/src/verticals/finance/journal/${file}`);
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => createElement(MemoryRouter, null, createElement(mod[name], props)), {});
    return { html, text: textOf(html) };
  });
}

/* ---------------- 纯函数 ---------------- */

test("成交草稿:整行空的跳过;填了一半报出第几笔、哪里不对;费用可不填", () => {
  const blank = { type: "buy" as const, date: "2026-10-09", price: "", shares: "", fee: "" };
  assert.deepEqual(fillsPayload([blank]), { error: "至少要填一笔成交（价格和股数）" });
  assert.deepEqual(fillsPayload([{ ...blank, price: "10.5", shares: "100" }, blank]), { fills: [{ type: "buy", date: "2026-10-09", price: 10.5, shares: 100 }] });
  assert.deepEqual(fillsPayload([{ ...blank, price: "10", shares: "100", fee: "0" }]), { fills: [{ type: "buy", date: "2026-10-09", price: 10, shares: 100, fee: 0 }] });
  assert.match((fillsPayload([blank, { ...blank, price: "10", shares: "100.5" }]) as { error: string }).error, /^第 2 笔成交：股数要是正整数/);
  assert.match((fillsPayload([{ ...blank, price: "0", shares: "100" }]) as { error: string }).error, /价格要是大于 0/);
  assert.match((fillsPayload([{ ...blank, price: "10", shares: "100", fee: "-1" }]) as { error: string }).error, /费用要是不小于 0/);
  assert.match((fillsPayload([{ ...blank, date: "", price: "10", shares: "100" }]) as { error: string }).error, /日期没填/);
});

test("输入框的数:空是没填,写错是 undefined,盈亏可以带 %", () => {
  assert.equal(parseNum(""), null);
  assert.equal(parseNum("  "), null);
  assert.equal(parseNum("3.2%"), 3.2);
  assert.equal(parseNum("-5 ％"), -5);
  assert.equal(parseNum("abc"), undefined);
});

test("隐私模式:后端句子里的「N 元」和「中位仓位(N)」遮掉,百分比和笔数不遮", () => {
  assert.equal(maskJournalText("另有 1 笔没写计划止损、占用本金 4,500 元，最坏情况无从估计", true), `另有 1 笔没写计划止损、占用本金 ${MASK} 元，最坏情况无从估计`);
  assert.equal(maskJournalText("占用 12,000.5 元，是你中位仓位（8,000）的 1.5 倍", true), `占用 ${MASK} 元，是你中位仓位（${MASK}）的 1.5 倍`);
  assert.equal(maskJournalText("亏 -7.6%，超过你自己写的单笔上限 5%", true), "亏 -7.6%，超过你自己写的单笔上限 5%");
  assert.equal(maskJournalText("占用 12,000 元", false), "占用 12,000 元");
  const day: Violation = { date: "2026-09-10", rule: "max_loss_per_day_pct", label: "单日最大亏损", limit: 8, actual: 9.1, detail: "当日净亏 18,200 元，占账户 9.1%" };
  assert.equal(violationText(day, true), "当日净亏占账户 9.1%", "日期另有一列，这句话里不重复");
  assert.equal(violationText(day, false), day.detail);
});

test("板位、规矩的写法和行状态", () => {
  assert.equal(boardText(undefined), "—");
  assert.equal(boardText(ENV.rows[0]), "首板 · 首封 09:31 · 炸 1 次 · 半导体");
  assert.equal(boardText({ ...ENV.rows[0]!, board: "3板及以上", boards: 4, first_seal: null, broken_times: 0, industry: null }), "4板");
  assert.equal(boardText({ ...ENV.rows[0]!, board: "2板", boards: 2, broken_times: null }), "2板 · 首封 09:31 · 半导体");
  assert.equal(boardText(ENV.rows[1]), "炸板 2 次 · 银行");
  assert.equal(boardText({ ...ENV.rows[1]!, broken_times: null, industry: null }), "炸板");
  assert.equal(boardText(ENV.rows[2]), "—");
  assert.equal(ruleValueText("max_unplanned_ratio", 0.2), "20%");
  assert.equal(ruleValueText("max_positions", 3), "3 只");
  assert.equal(ruleValueText("max_loss_per_trade_pct", 5), "5%");
  const states = VIEW.rows.map((r: JournalRow) => [r.symbol, rowState(r)]);
  assert.deepEqual(states, [["600004", "open"], ["300003", "open"], ["002002", "closed"], ["600001", "closed"], ["000001", "manual"]]);
});

/* ---------------- 交易记录 ---------------- */

test("交易备注的正文和悬停提示都遵循隐私模式", async () => {
  const v = { ...VIEW, rows: VIEW.rows.map((row, i) => i === 0 ? { ...row, note: "买入100股，占用12000元" } : row) };
  const hidden = await render("RecordsTab.tsx", "RecordsTab", { v, env: done(ENV), hide: true, act: noop });
  assert.doesNotMatch(hidden.html, /100股|12000元/);
  assert.match(hidden.html, /买入••••股，占用••••元/);
  const visible = await render("RecordsTab.tsx", "RecordsTab", { v, env: done(ENV), hide: false, act: noop });
  assert.match(visible.html, /买入100股，占用12000元/);
});

test("成交已写入的部分失败锁住当前表单，普通失败仍可重试", async () => {
  await withRenderer(async (r) => {
    const { partialRecordState } = await r.load("/src/verticals/finance/journal/forms.tsx");
    const { ApiError } = await r.load("/src/verticals/finance/lib/backend.ts");
    const partial = new ApiError("成交已记上，标注没写", 500, "partial");
    assert.equal(partialRecordState(false, { type: "failed", error: partial, mode: "fills" }), true);
    assert.equal(partialRecordState(true, { type: "failed", error: new Error("网络"), mode: "fills" }), true);
    assert.equal(partialRecordState(false, { type: "failed", error: new Error("网络"), mode: "fills" }), false);
    assert.equal(partialRecordState(false, { type: "failed", error: partial, mode: "manual" }), false);
    assert.equal(partialRecordState(true, { type: "new" }), false);
  });
});

test("刷新后待核对标记仍阻止录入，存储不可用时也保持锁定", async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "request-id" } });
    const locked = await render("forms.tsx", "RecordForm", { today: VIEW.today, playbooks: VIEW.playbooks, hide: false, act: noop, openShares: () => undefined });
    assert.match(locked.text, /上次提交的结果需要核对/);
    assert.match(locked.html, /disabled/);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => { throw new Error("blocked"); } } });
    const blocked = await render("forms.tsx", "RecordForm", { today: VIEW.today, playbooks: VIEW.playbooks, hide: false, act: noop, openShares: () => undefined });
    assert.match(blocked.text, /上次提交的结果需要核对/);
  } finally {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("待核对请求在确认前或确认期间变化时不能继续取消", async () => {
  await withRenderer(async (r) => {
    const { confirmPendingTarget } = await r.load("/src/verticals/finance/journal/forms.tsx");
    let stored = "B";
    let prompts = 0;
    const confirm = () => { prompts++; return true; };
    assert.equal(confirmPendingTarget("A", () => stored, confirm), "changed");
    assert.equal(prompts, 0);
    stored = "A";
    assert.equal(confirmPendingTarget("A", () => stored, () => { stored = "B"; return true; }), "changed");
    assert.equal(stored, "B");
    stored = "A";
    assert.equal(confirmPendingTarget("A", () => stored, () => true), "confirmed");
  });
});

test("最近做了什么:进门是最近一个有交易的日子;逐笔里的情绪和板位都画出来,红涨绿跌", async () => {
  const { html, text } = await render("RecordsTab.tsx", "RecordsTab", { v: VIEW, env: done(ENV), hide: false, act: noop });
  const days = journalDays(VIEW.rows);
  assert.match(text, new RegExp(`${days[0]} 周. 做了什么`));
  // 逐笔:情绪 + 赚钱效应、板位、没卖完的股数、补记、事后补
  assert.match(text, /高潮 · 赚钱效应 \+1\.20%/);
  assert.match(html, /title="入场那天收盘后情绪 85\.2 分（0–100）/);
  assert.match(text, /首板 · 首封 09:31 · 炸 1 次 · 半导体/);
  assert.match(text, /炸板 2 次 · 银行/);
  assert.match(text, /冰点 · 赚钱效应 -2\.50%/);
  assert.match(text, /收盘后补上/);
  assert.match(html, /class="[^"]*text-danger[^"]*">\+9\.84%</);
  // 一笔都没卖的写占用(VA 同),卖过一部分的写已卖部分
  assert.match(text, /没卖完 · 300 股 · 占用 4,500/);
  assert.match(text, /没卖完 · 500 股 · 占用 15,000/);
  assert.match(text, /示例银行 000001 半路 [^|]*\+3\.20% 补记/);
  assert.match(text, /止损 9\.5/);
  // 表头能排序、Chip 能筛;改标注、补成交收进单笔详情
  assert.match(html, /aria-sort="none"/);
  assert.match(text, /全部5还没卖完2亏的1计划外1|全部 ?5.*还没卖完 ?2/);
  assert.doesNotMatch(text, /补成交/);
  // 手上还没卖的在险资金也在这一页
  assert.match(text, /按计划止损估算的在险资金/);
  assert.match(text, /占用本金 4,500 元/);
});

test("哪里亏的:体检读数、分组表、权益曲线都在,亏损是绿色", async () => {
  const { html, text } = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done(ENV), excursion: { state: "loading" }, hide: false });
  assert.match(text, /自我体检/);
  assert.match(text, /共 5 笔（3 笔有盈亏）/);
  assert.match(html, /class="[^"]*text-success[^"]*">-2,055\.71</);
  assert.match(html, /class="[^"]*text-danger[^"]*">\+9\.84%</);
  for (const t of ["按当时情绪", "按当时板位", "按打法", "按持有周期", "已实现损益曲线 · 含部分卖出", "最近还在状态上吗", "值得回头看一眼的"]) assert.match(text, new RegExp(t));
  assert.match(text, /打板 1\/1 样本少/);
  assert.match(text, /1 笔的入场日还没有收盘数据/);
  assert.match(html, /class="[^"]*text-success[^"]*">−3,040</, "回撤用跌色");
  assert.match(text, /最大浮盈浮亏加载中…/);
});

test("记一笔、费率收进抽屉:费率还是初值要标出来;新记一笔的打法默认不填", async () => {
  const fee = await render("forms.tsx", "FeeSettings", { settings: VIEW.settings, act: noop });
  assert.match(fee.text, /还在用初值/);
  const rec = await render("forms.tsx", "RecordForm", { today: VIEW.today, playbooks: VIEW.playbooks, hide: false, act: noop, openShares: () => undefined });
  assert.match(rec.html, /<option value="" selected="">打法（不填）<\/option>/);
});

test("交易记录:隐私模式下金额、股数、止损价遮掉,百分比照常", async () => {
  const { text } = await render("RecordsTab.tsx", "RecordsTab", { v: VIEW, env: done(ENV), hide: true, act: noop });
  for (const s of ["2,055.71", "984.29", "3,040", "300 股", "9.5", "4,500", "15,000"]) assert.ok(!text.includes(s), `隐私模式下还露出 ${s}`);
  assert.match(text, new RegExp(`没卖完 · ${MASK} 股 · 占用 ${MASK}`));
  assert.match(text, new RegExp(`止损 ${MASK}`));
  assert.match(text, /\+9\.84%/);
  assert.match(text, /-7\.60%/);
});

test("哪里亏的:环境视图还在取写「加载中」,没取到写原因;其余照常", async () => {
  const loading = await render("LossTab.tsx", "LossTab", { v: VIEW, env: { state: "loading" }, excursion: { state: "loading" }, hide: false });
  assert.match(loading.text, /按入场日环境分组加载中…/);
  assert.match(loading.text, /按打法/);
  const failed = await render("LossTab.tsx", "LossTab", { v: VIEW, env: { state: "failed", why: "东财接口 502" }, excursion: { state: "loading" }, hide: false });
  assert.match(failed.text, /按入场日环境分组这次没取到：东财接口 502/);
  assert.doesNotMatch(failed.text, /高潮/);
  const none = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done({ available: false, reason: "全市场收盘数据还没准备好，情绪和板位暂时分不出来" }), excursion: { state: "loading" }, hide: false });
  assert.match(none.text, /按当时情绪 \/ 当时板位 ?全市场收盘数据还没准备好/);
});

test("交易记录:情绪没取到照实写,从期初持仓记起的不写「收盘后补上」;没填简称只写一次代码", async () => {
  const v = { ...VIEW, rows: VIEW.rows.map((r) => (r.symbol === "600004" ? { ...r, name: "" } : r)) };
  const env = { ...ENV, rows: [envRow("600004", { mood: "没取到", score: null, money_effect: -1.85 }), envRow("300003", { mood: null, score: null, board: null, why: "opening" })] };
  const { html, text } = await render("RecordsTab.tsx", "RecordsTab", { v, env: done(env), hide: false, act: noop });
  assert.match(text, /没取到 · 赚钱效应 -1\.85%/);
  assert.match(html, /title="从期初持仓记起，不知道真实买入日">—</);
  assert.doesNotMatch(text, /收盘后补上/);
  assert.doesNotMatch(text, /600004 600004/);
  assert.match(text, /2026-\d\d-\d\d 600004 /);
});

/* ---------------- 风险与纪律 ---------------- */

test("交易记录:没卖完但卖过一部分的写已卖部分,不写占用", async () => {
  const v = { ...VIEW, rows: VIEW.rows.map((r) => (r.symbol === "600004" && r.episode ? { ...r, episode: { ...r.episode, realized_pnl: 120 } } : r)) };
  const { text } = await render("RecordsTab.tsx", "RecordsTab", { v, env: done(ENV), hide: false, act: noop });
  assert.match(text, /没卖完 · 300 股 · 已卖部分 \+120/);
  assert.doesNotMatch(text, /占用 4,500/);
  assert.match(text, /没卖完 · 500 股 · 占用 15,000/);
});

test("按计划了吗:纪律、规矩、归因都在;隐私模式遮掉金额", async () => {
  const attribution = done({ available: false, reason: "最近还没有对完账的验证条件", gaps: [], skipped_no_read: 2 });
  const shown = await render("PlanTab.tsx", "PlanTab", { v: VIEW, attribution, hide: false, act: noop });
  assert.match(shown.text, /计划外交易的代价/);
  assert.match(shown.text, /按是否按计划/);
  assert.match(shown.text, /示例乙 亏 -7\.6% ?（上限 -5%）/, "不说成「你的上限」：还没改过的是程序给的初值");
  assert.match(shown.text, /最多同时持仓没法完整核对/);
  assert.match(shown.text, /还在用初值 · 改成你自己的/);
  assert.match(shown.text, /最近还没有对完账的验证条件/);
  assert.match(shown.text, /2 笔那天前一晚没写验证条件/);
  assert.match(shown.html, /href="\/shortline\/verify"[^>]*>去写次日验证</, "算不出来时给去处");
  const one = VIEW.risk.violations.violations[0]!;
  const many = { ...VIEW, risk: { ...VIEW.risk, violations: { ...VIEW.risk.violations, violation_count: 12, violations: Array.from({ length: 12 }, (_, i) => ({ ...one, date: `2026-07-${10 + i}` })) } } };
  const long = await render("PlanTab.tsx", "PlanTab", { v: many, attribution, hide: false, act: noop });
  assert.equal(long.text.split("（上限 -5%）").length - 1, 10, "先列 10 条");
  assert.match(long.text, /显示全部 12 条/);
  assert.match(long.text, /07-21.*07-12/, "新的在前");
  assert.doesNotMatch(long.text, /07-1[01]\b/, "最早的两条收在按钮后面");
  assert.doesNotMatch(shown.text, /显示全部/, "不到 10 条的不摆按钮");
  const hidden = await render("PlanTab.tsx", "PlanTab", { v: VIEW, attribution, hide: true, act: noop });
  for (const s of ["3,040", "2,055.71", "984.29"]) assert.ok(!hidden.text.includes(s), `隐私模式下还露出 ${s}`);
});

test("按计划了吗:一笔都没标过,只说怎么标,不摆两张只有「没标」一行的表", async () => {
  const none = { count: 0, win_rate: null, avg_pct: null, net_pnl: null };
  const v = { ...VIEW, risk: { ...VIEW.risk, discipline: { ...VIEW.risk.discipline, planned: none, unplanned: none, untagged: { ...none, count: 29 } } } };
  const attribution = done({ available: false, reason: "最近还没有对完账的验证条件", gaps: [], skipped_no_read: 0 });
  const r = await render("PlanTab.tsx", "PlanTab", { v, attribution, hide: false, act: noop });
  assert.match(r.text, /29 笔都还没标是按计划还是计划外。到 ?交易记录 ?点开一笔，选「改标注」就能标/);
  assert.match(r.html, /href="\/journal\/records"/);
  assert.doesNotMatch(r.text, /按是否按计划|只做按计划的/);
});

test("隐私模式:在险资金和权益曲线遮掉金额,曲线不画", async () => {
  const records = await render("RecordsTab.tsx", "RecordsTab", { v: VIEW, env: done(ENV), hide: true, act: noop });
  assert.match(records.text, new RegExp(`占用本金 ${MASK} 元`));
  assert.match(records.html, /type="password"/, "账户规模输入框换成密码样式");
  assert.ok(!records.text.includes("200000"));
  const loss = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done(ENV), excursion: { state: "loading" }, hide: true });
  for (const s of ["3,040", "2,055.71", "984.29"]) assert.ok(!loss.text.includes(s), `隐私模式下还露出 ${s}`);
  // 🔴 金额曲线的形状本身就是金额大小:隐私模式下不画,也不往图表里传金额序列
  assert.match(loss.text, /隐私模式下不画曲线/);
  const shown = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done(ENV), excursion: { state: "loading" }, hide: false });
  assert.doesNotMatch(shown.text, /隐私模式下不画曲线/);
  const pts = [{ date: "2026-10-08", cum_pnl: 984.29, drawdown: 0 }, { date: "2026-10-09", cum_pnl: -2055.71, drawdown: 3040 }];
  assert.equal(equityChart(pts, {} as never, true), null);
  assert.ok(JSON.stringify(equityChart(pts, {} as never, false)).includes("984.29"));
});

test("最近还在状态上吗:不够数的窗口和终身是同一份数,不重复摆;够了才出那一列", async () => {
  const w = VIEW.risk.rolling as Extract<typeof VIEW.risk.rolling, { available: true }>;
  const at = (n: number, enough: boolean) => ({ ...w.lifetime, trades: n, enough });
  const show = async (windows: Record<string, unknown>) => (await render("LossTab.tsx", "LossTab", {
    v: { ...VIEW, risk: { ...VIEW.risk, rolling: { ...w, windows } } }, env: done(ENV), excursion: { state: "loading" }, hide: false,
  })).text;
  const few = await show({ 10: at(2, false), 20: at(2, false), 50: at(2, false) });
  assert.match(few, /满 10 笔后，会多一列最近 10 笔的对照/);
  assert.doesNotMatch(few, /近 (10|20|50) 笔 /);
  const some = await show({ 10: at(10, true), 20: at(20, true), 50: at(29, false) });
  assert.match(some, /终身 ?近 10 笔 ?近 20 笔 ?笔数/);
  assert.match(some, /满 50 笔后，会多一列最近 50 笔的对照/);
});

/* ---------------- 复查 / 打法 ---------------- */

test("哪里亏的:收件箱的标记、慢视图的加载", async () => {
  const { text } = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done(ENV), excursion: { state: "loading" }, hide: false });
  assert.match(text, /值得回头看一眼的 2 \/ 5 笔/);
  assert.match(text, /还在手上，但没写计划止损/);
  assert.match(text, /亏 -7\.6%，超过你自己写的单笔上限 5%/);
  assert.match(text, /最大浮盈浮亏加载中…/);
});

test("收件箱备注在隐私模式下遮住金额和股数", async () => {
  assert.equal(VIEW.inbox.available, true);
  if (!VIEW.inbox.available) return;
  const inbox = { ...VIEW.inbox, items: VIEW.inbox.items.map((item, i) => i === 0 ? { ...item, note: "买入100股，占用12000元" } : item) };
  const { text } = await render("LossTab.tsx", "LossTab", { v: { ...VIEW, inbox }, env: done(ENV), excursion: { state: "loading" }, hide: true });
  assert.doesNotMatch(text, /100股|12000元/);
  assert.match(text, /备注：••••/);
});

test("打法(mode_card):版本表、样本不足不比较", async () => {
  const { text } = await render("ModesTab.tsx", "ModesTab", { modes: VIEW.modes, playbooks: VIEW.playbooks, act: noop });
  assert.match(text, /我这套打法/);
  assert.match(text, /首板早封 打板 1 个版本 · 对上 1 笔/);
  assert.match(text, /v1 2026-08-25 打板 1\*/);
  assert.match(text, /不到 \d+ 笔/);
  assert.match(text, /新建打法/);
  assert.doesNotMatch(text, /模式卡/, "页面上叫打法");
});

/* ---------------- 进门、某一天、单笔详情 ---------------- */

test("栏目:地址里的旧键还认;只写 /journal 回到上次看的栏目", async () => {
  await withRenderer(async (r) => {
    const { journalTab } = await r.load("/src/verticals/finance/journal/tabs.ts");
    assert.equal(journalTab(undefined, null), "records");
    assert.equal(journalTab(undefined, "review"), "review");
    assert.equal(journalTab(undefined, "garbage"), "records");
    assert.equal(journalTab("plans", "review"), "plans");
    assert.equal(journalTab("risk", null), "plans", "旧的「风险与纪律」落到「按计划了吗」");
    assert.equal(journalTab("nope", "review"), "records");
  });
});

test("某一天:有成交的日子新的在前;顶栏钉的日子没交易就退到更早最近的一天", () => {
  const days = journalDays(VIEW.rows);
  assert.deepEqual(days, [...days].sort().reverse());
  assert.ok(days.includes("2026-08-20"), "补记按记的日子算");
  assert.equal(pickJournalDay(days, null), days[0]);
  assert.equal(pickJournalDay(days, "2026-09-12"), days.find((d) => d <= "2026-09-12"));
  assert.equal(pickJournalDay(days, "2000-01-01"), days[days.length - 1]);
  assert.equal(pickJournalDay([], "2026-09-12"), null);
});

test("某一天:分两天卖的按卖出那天分开落袋;当天违反的规矩和被点名的单子跟着列出", () => {
  const base = VIEW.rows.find((r) => r.symbol === "002002")!;
  const ep = base.episode!;
  const split = {
    ...base, key: "split-row",
    episode: {
      ...ep, fills: [ep.fills[0]!, { ...ep.fills[1]!, trade_id: "s1", shares: 1000 }, { ...ep.fills[1]!, trade_id: "s2", date: "2026-09-12", shares: 1000 }],
      last_sell: "2026-09-12", realized_by_date: { "2026-09-11": -1520, "2026-09-12": -1520 },
    },
  };
  const v = {
    rows: [split],
    risk: { violations: { ...VIEW.risk.violations, available: true as const, violations: [{ date: "2026-09-11", rule: "max_loss_per_day_pct" as const, label: "单日最大亏损", limit: 2, actual: 3, detail: "当日净亏 1,520 元，占账户 3%" }] } },
    inbox: { ...VIEW.inbox, available: true as const, items: [{ key: "split-row", date: "2026-09-10", symbol: "002002", name: "示例乙", playbook: null, pnl_pct: -7.6, note: "", closed: true, flags: [{ key: "x", text: "亏得多" }] }] },
  } as never;
  const d11 = dayRecap(v, "2026-09-11");
  assert.equal(d11.realized, -1520);
  assert.equal(d11.sells, 1);
  assert.equal(d11.closedLoss, 0, "这天还没卖完,不算卖完亏的");
  assert.equal(d11.violations.length, 1);
  assert.equal(d11.flags.length, 1);
  const d12 = dayRecap(v, "2026-09-12");
  assert.equal(d12.realized, -1520);
  assert.equal(d12.closedLoss, 1);
  assert.equal(d12.violations.length, 0);
  const d10 = dayRecap(v, "2026-09-10");
  assert.equal(d10.realized, null, "只买没卖的那天没有落袋");
  assert.equal(d10.lines[0]!.entry, true);
  assert.equal(d10.lines[0]!.bought, 2000);
});

test("分红:不进盈亏,但详情里给出算上分红的结果", () => {
  const ep = VIEW.rows.find((r) => r.symbol === "002002")!.episode!;
  assert.equal(withDividends(ep), null);
  assert.equal(withDividends({ ...ep, dividends: 500 }), -2540);
  assert.equal(withDividends(null), null);
});

test("单笔详情:成交逐笔、价位小图、算上分红;隐私模式遮价和量、不画图", async () => {
  const base = VIEW.rows.find((r) => r.symbol === "002002")!;
  const r = { ...base, episode: { ...base.episode!, dividends: 500 } };
  const shown = await render("TradeDetail.tsx", "TradeDetail", { r, v: VIEW, env: done(ENV), hide: false, act: noop });
  assert.match(shown.text, /成交（2 笔）/);
  assert.match(shown.html, /<svg[^>]*aria-label="这一轮成交价位的先后"/);
  assert.match(shown.text, /18\.5/);
  assert.match(shown.text, /算上分红是 -2,540 元/);
  assert.match(shown.text, /炸板 2 次 · 银行/);
  assert.match(shown.text, /改标注/);
  assert.doesNotMatch(shown.text, /补成交/, "卖完的没有补成交");
  const hidden = await render("TradeDetail.tsx", "TradeDetail", { r, v: VIEW, env: done(ENV), hide: true, act: noop });
  assert.doesNotMatch(hidden.html, /<svg[^>]*aria-label="这一轮成交价位的先后"/);
  for (const t of ["18.5", "2,000", "3,040", "2,540", "500 元"]) assert.ok(!hidden.text.includes(t), `隐私模式下还露出 ${t}`);
  assert.match(hidden.text, /-7\.60%/);
  const open = VIEW.rows.find((x) => x.episode && !x.episode.closed)!;
  const o = await render("TradeDetail.tsx", "TradeDetail", { r: open, v: VIEW, env: done(ENV), hide: false, act: noop });
  assert.match(o.text, /补成交/);
});

test("单笔详情:北交所换代码以前买的写一句当时代码,换代码以后买的和沪深的不写", async () => {
  const base = VIEW.rows.find((r) => r.symbol === "002002")!;
  const text = async (symbol: string, date: string) => (await render("TradeDetail.tsx", "TradeDetail", { r: { ...base, symbol, date }, v: VIEW, env: done(ENV), hide: false, act: noop })).text;
  assert.match(await text("920932", "2025-09-26"), /920932 当时代码 831832/);
  for (const [symbol, date] of [["920932", "2025-10-09"], ["002002", "2025-09-26"]] as const) assert.doesNotMatch(await text(symbol, date), /当时代码/);
});

test("在险资金:送转前写的止损标出来,在险写不知道", async () => {
  assert.ok(VIEW.at_risk.available);
  if (!VIEW.at_risk.available) return;
  const at_risk = { ...VIEW.at_risk, positions: VIEW.at_risk.positions.map((p, i) => (i === 0 ? { ...p, stop_before_split: true, at_risk: null, at_risk_pct: null, bounded: false } : p)) };
  const { text } = await render("RecordsTab.tsx", "RecordsTab", { v: { ...VIEW, at_risk }, env: done(ENV), hide: false, act: noop });
  assert.match(text, /送转前写的/);
  assert.match(text, /不知道/);
});

test("哪里亏的:首屏按平均每笔 % 排出亏得最多的几组,样本不够、未标注的不算", async () => {
  const g = (key: string, scored: number, avg: number | null) => ({ key, count: scored, scored, money_scored: scored, net_pnl: null, win_rate: 0.2, avg, best: null, worst: null });
  const leaders = lossLeaders([
    { dim: "情绪", groups: [g("冰点", 6, -2.5), g("高潮", 6, 3), g("没取到", 9, -9)] },
    { dim: "打法", groups: [g("接力", 4, -4), g("未标注", 9, -9), g("低吸", 2, -8)] },
    { dim: "持有", groups: [g("隔日", 5, -1)] },
  ]);
  assert.deepEqual(leaders.map((l) => `${l.dim}${l.group.key}`), ["打法接力", "情绪冰点", "持有隔日"]);
  const { text } = await render("LossTab.tsx", "LossTab", { v: VIEW, env: done(ENV), excursion: { state: "loading" }, hide: false });
  assert.match(text, /亏得最多的几种情况/);
  assert.match(text, /还没有哪一组平均是亏的/, "样例里每组都不到 3 笔");
  assert.ok(text.indexOf("亏得最多的几种情况") < text.indexOf("自我体检"), "进来先说亏在哪种情况，再看回撤和总数");
  assert.match(text, /总赚 ÷ 总亏/);
  assert.doesNotMatch(text, /Profit Factor/);
});

test("没有交易:只展示导入与记账操作并说明数据范围", async () => {
  const { text } = await render("RecordsTab.tsx", "RecordsTab", { v: { ...VIEW, rows: [] }, env: done(ENV), hide: false, act: noop });
  assert.match(text, /还没有交易记录/);
  assert.match(text, /同花顺或券商导出的成交单.*Excel.*CSV.*粘贴表格/);
  assert.match(text, /自动匹配入场当天的情绪和板位.*成交只存在.*记一笔/);
  assert.match(text, /记进来以后能看到.*个人报告.*盈亏分析.*亏钱集中在什么时候.*按计划了吗.*我的打法/, "空着的时候说清楚导进来图什么");
  assert.doesNotMatch(text, /1 · 把成交记进来/);
  assert.match(text, /导入成交单/);
});

test("交易日志：空账本只在起步页导入，记过交易后页头直接显示导入按钮", async () => {
  await withRenderer(async r => {
    const { Journal } = await r.load("/src/verticals/finance/pages/Journal.tsx");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
    const client = r.queryClient();
    const page = (rows: JournalRow[], at = "/journal") => {
      client.setQueryData(queryKeys.own.any("journal"), { ...VIEW, rows });
      return r.html(() => createElement(MemoryRouter, { initialEntries: [at] }, createElement(Routes, null, createElement(Route, { path: "/journal/:tab?", element: createElement(Journal) }))), {}, { client });
    };
    const empty = page([]);
    assert.equal(textOf(empty).match(/导入成交单/g)?.length, 1);
    assert.doesNotMatch(textOf(empty.split("</header>")[0]!), /导入成交单/);
    const existing = page(VIEW.rows);
    assert.equal(textOf(existing).match(/导入成交单/g)?.length, 1);
    assert.match(textOf(existing.split("</header>")[0]!), /导入成交单.*记一笔/);
    // 一笔都没有时，个人报告、盈亏分析也说怎么开始，不让人去「选择其他时段」
    for (const tab of ["profile", "review"]) {
      const text = textOf(page([], `/journal/${tab}`));
      assert.match(text, /还没有交易记录/, tab);
      assert.doesNotMatch(text, /选择其他时段|分析范围/, tab);
    }
    assert.match(textOf(page(VIEW.rows, "/journal/profile")), /分析范围/);
  });
});

test("导入后的去向只看这批流水，只有已实现盈亏才给分析入口", async () => {
  await withRenderer(async r => {
    const { ImportNextSteps } = await r.load("/src/verticals/finance/pages/Journal.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const show = (ids: string[], rows = VIEW.rows) => r.html(() => createElement(MemoryRouter, null,
      createElement(ImportNextSteps, { rows, ids, hide: false, onOpen: noop })), {});
    const sold = VIEW.rows.find(row => row.episode?.closed)!;
    const soldId = sold.episode!.trade_ids.at(-1)!;
    assert.match(textOf(show(sold.episode!.trade_ids)), /无须逐笔标注.*自动分析交易模式/);
    assert.doesNotMatch(textOf(show([soldId])), /自动分析交易模式/);
    assert.match(textOf(show([soldId])), /查看盈亏分析.*查看交易记录/);
    assert.match(textOf(show([soldId], [{ ...sold, realized_pnl: 0 }])), /查看盈亏分析/, "已实现盈亏为零也能统计");
    const open = VIEW.rows.find(row => row.episode && row.realized_pnl === null)!;
    const onlyBuy = textOf(show(open.episode!.trade_ids));
    assert.match(onlyBuy, /还没有已实现盈亏.*查看交易记录/);
    assert.doesNotMatch(onlyBuy, /查看盈亏分析/);
    const other = show(["etf"]);
    assert.doesNotMatch(textOf(other), /查看盈亏分析|查看交易记录/);
    assert.match(textOf(other), /没有可统计的 A 股股票交易.*查看交易流水/);
    assert.match(other, /href="\/my-stocks\?tab=hold"/);
  });
});

test("本次导入复盘只算这批完整清仓的轮次，按已扣费净额和收益率分别统计", () => {
  const ids = VIEW.rows.flatMap(r => r.episode?.trade_ids ?? []);
  const v = importReview(VIEW.rows, [...ids, "unmatched", ...ids]);
  assert.equal(v.matched.length, 4, "略过补记，重复收到同一个编号不多记一轮");
  assert.equal(v.unmatched, 1);
  assert.equal(v.excluded.未清仓, 2);
  assert.deepEqual([v.count, v.wins, v.losses, v.flat, v.rate, v.net], [2, 1, 1, 0, .5, -2055.71]);
  assert.equal(v.estimated, 1);
  assert.equal(v.largest?.symbol, "002002");
  assert.equal(v.withoutLargest, 984.29);
  assert.deepEqual(v.periods.map(g => [g.label, g.net]), [["隔日", -3040], ["2–3 天", 984.29]]);
  assert.deepEqual(v.playbooks.map(g => [g.label, g.rate]), [["低吸", 0], ["打板", 1]]);
  assert.deepEqual(v.plans.map(g => [g.label, g.net]), [["计划外", -3040], ["按计划", 984.29]]);
  const flat = importReview(VIEW.rows.map(row => ({ ...row, realized_pnl: 0, pnl_pct: 0 })), ids);
  assert.deepEqual([flat.net, flat.rate, flat.flat, flat.largest], [0, null, 2, null]);
});

test("现金分红不改变本次完整买卖的净额，单独补分红也不重报旧盈亏", () => {
  const sold = VIEW.rows.find(row => row.episode?.closed)!;
  const e = sold.episode!;
  const row = { ...sold, episode: { ...e, has_split: false, dividends: 7, trade_ids: [...e.trade_ids, "div"] } };
  assert.equal(importReview([row], e.trade_ids).net, sold.realized_pnl);
  assert.equal(importReview([row], ["div"]).matched.length, 0);
  assert.equal(importReview([{ ...row, episode: { ...row.episode, has_split: true } }], e.trade_ids).count, 0);
});

test("跨批次、底仓未核、期初持仓、明细缺失、部分卖出的金额不能混进本次结果", () => {
  const sold = VIEW.rows.find(row => row.episode?.closed)!;
  const ep = sold.episode!;
  const ids = ep.trade_ids;
  for (const [fields, reason] of [
    [{ settlement_warning: "待核" }, "底仓未核"],
    [{ from_opening: true }, "期初持仓"],
    [{ fills: ep.fills.slice(1) }, "明细不全"],
    [{ closed: false }, "未清仓"],
    [{ trade_ids: [...ids, "prior"] }, "跨批次"],
  ] as const) {
    const v = importReview([{ ...sold, episode: { ...ep, ...fields } }], ids);
    assert.equal(v.excluded[reason], 1);
    assert.equal(v.count, 0);
    assert.equal(v.net, null);
    assert.equal(v.rate, null);
    assert.equal(v.largest, null);
  }
});

test("本次导入复盘：有清仓可看分组和补标注，隐私模式遮金额并隐藏单笔金额排名", async () => {
  const rows = VIEW.rows.map(r => r.symbol === "600001" ? { ...r, playbook: null, as_planned: null } : r);
  const ids = rows.flatMap(r => r.episode?.trade_ids ?? []);
  const props = { review: importReview(rows, ids), editing: { act: noop, playbooks: VIEW.playbooks } };
  const shown = await render("ImportReview.tsx", "ImportReview", { ...props, hide: false });
  assert.match(shown.text, /本次导入复盘.*完整清仓 2 轮.*净盈亏（元） -2,055.71.*胜率 50%/);
  assert.match(shown.text, /盈利合计 \+984.29 元.*亏损合计 -3,040 元/);
  assert.match(shown.text, /1 轮含估算费用.*未清仓 2 轮.*单笔影响最大.*示例乙.*-3,040 元.*其余 1 轮合计 \+984.29/);
  assert.match(shown.text, /按持有天数.*隔日.*按打法.*低吸.*按计划执行情况.*计划外.*1 轮标注不全.*补充打法和执行情况/);
  const hidden = await render("ImportReview.tsx", "ImportReview", { ...props, hide: true });
  assert.doesNotMatch(hidden.html, /2,055|2055|984\.29|3,040|3040|单笔影响最大|示例乙|trade-/);
  assert.match(hidden.text, /净盈亏（元） ••••.*胜率 50%/);
  const untagged = rows.map(r => ({ ...r, playbook: null, as_planned: null }));
  const fresh = await render("ImportReview.tsx", "ImportReview", { ...props, review: importReview(untagged, ids), hide: false });
  assert.match(fresh.html, /aria-label="待标注的交易"/);
  assert.match(fresh.text, /2 轮标注不全.*示例乙.*示例甲.*补充打法和执行情况/);
  assert.doesNotMatch(fresh.text, /按打法|按计划执行情况/, "未标注时不猜用户打法或计划");
  const cross = await render("ImportReview.tsx", "ImportReview", { review: importReview(rows, [rows.find(r => r.episode?.closed)!.episode!.trade_ids[0]!]), hide: false });
  assert.match(cross.text, /暂不计算本批盈亏和胜率.*跨批次 1 轮/);
  assert.doesNotMatch(cross.text, /净盈亏（元）|胜率 0%|单笔影响最大/);
});

test("逐笔表:隐私模式下金额列不给排序", async () => {
  const { html } = await render("RecordsTab.tsx", "RecordsTab", { v: VIEW, env: done(ENV), hide: true, act: noop });
  assert.match(html, /<button[^>]*disabled=""[^>]*title="隐私模式下不按这一列排序[^"]*"[^>]*>金额 \/ 持有/);
});

/* ---------------- 合规 ---------------- */

test("交易日志不登记 AI 页面上下文:个人交易数据不进 AI", () => {
  const dir = new URL("../src/verticals/finance/journal/", import.meta.url);
  const files = [new URL("../src/verticals/finance/pages/Journal.tsx", import.meta.url), ...readdirSync(dir).map((f) => new URL(f, dir))];
  // 注释里会写「不调 useAiPage」,所以只查真正的导入和调用
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /ai\/pageContext["']|\buseAiPage\s*\(/, `${f.pathname} 不该接 AI 页面上下文`);
});

test("🔴 隐私模式:编辑标注、补成交、记一笔里的价位 / 股数 / 费用输入框换成密码样式(2026-10-11 审计)", async () => {
  const row = { ...VIEW.rows.find((r) => r.episode && r.episode.open_shares > 0)!, planned_stop: 9.5, planned_target: 12.3 };
  const typeOf = (html: string, label: string) => {
    const tag = html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`))?.[0];
    assert.ok(tag, `没找到输入框 ${label}`);
    return tag.match(/type="(\w+)"/)?.[1];
  };
  for (const hide of [true, false]) {
    const want = hide ? "password" : "text";
    const tag = await render("forms.tsx", "TagEditor", { row, playbooks: VIEW.playbooks, hide, act: noop, onDone: noop });
    assert.equal(typeOf(tag.html, "计划止损价"), want);
    assert.equal(typeOf(tag.html, "计划目标价"), want);
    const fill = await render("forms.tsx", "AppendFill", { row, today: VIEW.today, hide, act: noop, onDone: noop });
    for (const label of ["成交价", "股数", "费用"]) assert.equal(typeOf(fill.html, label), want, label);
    assert.equal(fill.text.includes(MASK), hide, "旁边的「现在还有 N 股」跟着遮");
    const rec = await render("forms.tsx", "RecordForm", { today: VIEW.today, playbooks: VIEW.playbooks, hide, act: noop, openShares: () => undefined });
    for (const label of ["计划止损价", "计划目标价", "第 1 笔成交价", "第 1 笔股数", "第 1 笔费用"]) assert.equal(typeOf(rec.html, label), want, label);
    // 代码、日期、备注不是金额,不遮
    assert.notEqual(typeOf(rec.html, "代码"), "password");
  }
});
