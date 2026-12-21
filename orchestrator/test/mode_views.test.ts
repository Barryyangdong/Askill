import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { tacticsAction, tacticsDeps, tacticsIdle, tacticsPanelIdle, tacticsSideIdle, resetTacticsPyCache, readStore as readTactics, type PyReply } from "../src/finance/tactics.ts";
import { advanceBook, exampleId, examples, mutateModes, readModes, tacticModesIdle, weekdaysBetween } from "../src/finance/tactic_modes.ts";
import { appendRecords, planDeadline, readRecords, recordBook, verifyChain, type BookLike, type ModeRecord } from "../src/finance/mode_records.ts";
import { modeCatalogDeps } from "../src/finance/mode_catalog.ts";
import { bandOfIndex, intradayRules, modeRules, plainCond, sellTexts, STATEMENT, dayWithWeek, holdSellPlain, latestSellPlain, openReasonPlain, restWhy, screeningLine, shortBuyReasonText } from "../src/finance/mode_plain.ts";
import {
  INTRADAY_ID, checkWizard, modeViewDeps, planNoticeJob, firstPlanTiming, forDayFrom, nextPlanNote, sendPlanNotices, tunedTactic, wizardSpec,
  type HomeView, type RecordView, type RulesView, type TodayView, type WizardLoad,
} from "../src/finance/mode_views.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews, runView, runViewAction } from "../src/views.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { notifyInboxItem } from "../src/notify.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/mode_catalog.json", import.meta.url));
const signal = new AbortController().signal;
const code = (c: string) => (e: unknown) => e instanceof ServiceError && e.code === c;

// ---- 交易日：最近 30 个工作日，DAYS[0] 是最新已收盘的那天（今天不开市） ----
const TODAY = clockOf(new Date()).day;
const DAYS = weekdaysBetween(null, new Date(Date.parse(`${TODAY}T00:00:00Z`) - 60 * 86_400_000).toISOString().slice(0, 10),
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)).reverse().slice(0, 30);
const FACTS = { last_trading_day: DAYS[0]!, previous_trading_day: DAYS[1]!, is_today_trading_day: false, session_phase: "non_trading_day" as const };

const AST = (name: string) => ({
  name, scope: "stock", stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] }, rank: { by: "amount", dir: "desc", top: 5 },
  fill: { at: "open", skip_limit_open: true, defer_days: 0 }, exits: [{ type: "board_break", when: "same_day" }, { type: "stop_loss", pct: 7 }],
  hold_days: [1, 3, 5], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
});

type Handler = (req: Record<string, unknown>) => PyReply | Promise<PyReply>;
/** Python 的替身：模式记账每次推进一天，次日计划里一只候选、一只持仓；当天买进的是上一天计划里的那只 */
function fakePython(state: { last: string; emotion?: number }, over: Record<string, Handler> = {}): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  const base: Record<string, Handler> = {
    presets: () => ({ ok: true, result: { note: "", presets: ["first_board", "second_board", "ice_turnover_first"].map((id) => ({ id, note: "", description: id, tactic: AST(id === "first_board" ? "首板" : id === "second_board" ? "二板" : "冰点首板"), valid: true, rules_text: ["【选股范围】独立个股", "【择股】当天涨停", "【排序】成交额降序取前 5"] })) } }),
    indicators: () => ({ ok: true, result: { indicators: [], not_in_phase1: [], note: "" } }),
    panel_status: () => { const sessions = [...DAYS].reverse().filter((d) => d <= state.last); return { ok: true, result: { empty: false, first: sessions[0], last: state.last, days: sessions.length, ready: true, updating: null, sessions, coverage: {} } }; },
    validate: (req) => ({ ok: true, result: { valid: true, errors: [], rules: [], rules_text: ["【择股】当天涨停"], tactic: req.tactic } }),
    open_gate: () => ({ ok: true, result: { emotion: { index: state.emotion ?? 12, tier_label: "冰点" } } }),
    // 模式回测：近 10 个交易日，一笔卖了、一笔还拿着
    mode_run: () => {
      const days = DAYS.slice(0, 10).reverse();
      const equity = [200000, 201000, 203000, 199950, 202000, 204000, 205000, 206000, 208000, 210000];
      return { ok: true, result: {
        header: { range: { start: days[0], end: days[9] }, trading_days: 10, data_as_of: days[9] },
        stats: { trades: 2, n: 1, win_rate: 100 },
        capital: { initial: 200000, final: 210000, total_return_pct: 5, max_drawdown: { pct: 1.5 } },
        curve: days.map((date, i) => ({ date, equity: equity[i] })),
        trade_columns: ["买入日", "代码", "名称", "买价", "卖出日", "卖价", "盈亏%", "因为什么买", "因为什么卖"],
        trade_rows: [[days[1], "600001", "甲股份", 10, days[3], 10.5, 5, "打首板：按「成交额」从大到小排在该战法当天第 1 名", "到期卖出"],
          [days[7], "600002", "乙股份", 11, null, null, null, "二板：按「成交额」从大到小排在该战法当天第 1 名", null]],
        samples: [], rules_text: [],
      } };
    },
    mode_validate: (req) => {
      const mode = req.mode as { strategies: Record<string, unknown>[] };
      return { ok: true, result: { valid: true, errors: [], rules: [], rules_text: [], mode: { max_holdings: 5, default_tier: 10, ...mode, strategies: mode.strategies.map((s) => ({ enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0, ...s })) } } };
    },
    mode_book: (req) => {
      const asOf = req.as_of as string;
      const prev = (req.state as { as_of?: string } | null)?.as_of ?? null;
      const steps = ((req.state as { n?: number } | null)?.n ?? 0) + 1;
      const equity = 200000 + steps * 1000;
      const plan = {
        based_on: asOf, open: true, open_reason: "仓位上限 6 成（第 1 档条件满足）", cap_tenths: 6, cap_amount: 120000, tier: 0, free_slots: 2, max_holdings: 3,
        candidates: [{ order: 1, code: "600001", name: "甲股份", strategy: 0, strategy_name: "打首板", rank_text: "按「成交额」从大到小排在该战法当天第 1 名", event_date: asOf, planned_amount: 60000, themes: ["机器人"], deferred: false, note: null,
          facts: [{ label: "连板", text: "首板" }, { label: "当天涨幅", text: "+10.02%" }], checks: [{ text: "收盘涨停：是", reading: "是" }, { text: "换手率 < 5%", reading: "" }] }],
        holdings: [{ code: "600000", name: "乙股份", buy_date: DAYS[9], hold_days: 1, max_hold_days: 3, days_left: 2, latest_sell_text: "最晚第 3 天收盘卖", sell_conditions: [{ type: "stop_loss", price: 9.3, text: "止损：最低价跌到 9.30 元（买入价下方 7%）" }] }],
        screening: [],
      };
      return {
        ok: true, result: {
          statement: STATEMENT, state: { as_of: asOf, n: steps },
          steps: [{ date: asOf, equity, day_pnl: 1000, cap: 6, no_new: false, position_pct: 30,
            buys_list: prev ? [{ code: "600001", name: "甲股份", event_date: prev, price: 10.1, at: "开盘" }] : [],
            sells_list: [], skipped_list: [] }],
          sim: { as_of: asOf, start: req.start, days: steps, equity, total_pnl: equity - 200000, total_pnl_pct: 1, position_pct: 30, holdings: [{ code: "600000", name: "乙股份", float_pnl: 500, hold_float_pct: 2.5 }], plan },
        },
      };
    },
  };
  tacticsDeps.python = async (_ctx, req) => { calls.push(req); return (over[String(req.action)] ?? base[String(req.action)] ?? (() => ({ ok: false, error: `没有替身：${String(req.action)}` })))(req); };
  return calls;
}

interface Env { user: string; ctx: ServiceContext }
async function withEnv(fn: (env: Env) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-mode-views-"));
  const user = path.join(root, ".local");
  fs.mkdirSync(user, { recursive: true });
  const originalPy = tacticsDeps.python, originalBackfill = tacticsDeps.backfill, originalFile = modeCatalogDeps.file, originalIndex = modeViewDeps.index;
  tacticsDeps.backfill = async () => ({ ok: true, result: {} });
  modeCatalogDeps.file = FIXTURE;
  modeViewDeps.index = async () => ({ name: "上证指数", closes: [...DAYS].reverse().map((day, i) => ({ day, close: 3000 + i * 10 })) });
  resetTacticsPyCache(); resetCalendarCache();
  rememberCalendar(user, TODAY, FACTS, [...DAYS].reverse());
  const ctx: ServiceContext = { repoRoot: REPO, python: "python3", node: process.execPath, dataRoot: user };
  try { await fn({ user, ctx }); }
  finally {
    await tacticsIdle(); await tacticsPanelIdle(); await tacticModesIdle(); await tacticsSideIdle();
    tacticsDeps.python = originalPy; tacticsDeps.backfill = originalBackfill; modeCatalogDeps.file = originalFile; modeViewDeps.index = originalIndex;
    resetTacticsPyCache(); resetCalendarCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const run = <T>(id: string, ctx: ServiceContext, q: Record<string, string> = {}) => runView(ctx, id, q, signal) as Promise<T>;
const act = <T>(ctx: ServiceContext, body: Record<string, unknown>) => runViewAction(ctx, "my_modes", body, signal) as Promise<T>;
const WIZ = { name: "我的冰点首板", archetypes: ["first_board"], regimes: ["normal", "light", "off", "off", "off"], max_holdings: 3, per_stock: 2, stop_loss: 5, max_hold: 3 };

// ---------------------------------------------------------------- 实跑记录

test("实跑记录：只追加、每条带上一条的哈希，改过一个字就核不上", async () => withEnv(async ({ ctx, user }) => {
  const id = "11111111-2222-4333-8444-555555555555";
  await appendRecords(ctx, id, [{ kind: "plan", day: "2026-11-02", version: 1, body: { plan: { open: true } } }]);
  await appendRecords(ctx, id, [{ kind: "fill", day: "2026-11-03", version: 1, body: { equity: 201000 } }, { kind: "fill", day: "2026-11-04", version: 1, body: { equity: 202000 } }]);
  const all = await readRecords(ctx, id);
  assert.deepEqual(all.map((r) => [r.seq, r.kind]), [[1, "plan"], [2, "fill"], [3, "fill"]]);
  assert.equal(all[0]!.prev, null);
  assert.equal(all[1]!.prev, all[0]!.hash);
  assert.deepEqual(verifyChain(all), { ok: true, broken_at: null });
  // 直接改文件里的一个数：从那条起接不上
  const file = path.join(user, "tactics", "records", `${id}.jsonl`);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("201000", "209000"));
  assert.deepEqual(verifyChain(await readRecords(ctx, id)), { ok: false, broken_at: 2 });
  await assert.rejects(readRecords(ctx, "../x"), /模式编号不合法/);
}));

test("从账本补记：当天记下的计划、之后的成交、重算后不一样另记更正，原条目不动", async () => withEnv(async ({ ctx }) => {
  const id = "21111111-2222-4333-8444-555555555555";
  const d = ["2026-11-02", "2026-11-03", "2026-11-04"];
  const planOf = (codes: string[]) => ({ open: true, cap_tenths: 6, candidates: codes.map((c) => ({ code: c })), holdings: [] });
  const book: BookLike = {
    as_of: d[2]!, calendar: d,
    originals: {
      [d[0]!]: { plan: planOf(["600000"]), version: 1, recorded_at: "2026-11-01T00:00:00.000Z", source: "replay" },
      [d[1]!]: { plan: planOf(["600001"]), version: 1, recorded_at: "2026-11-03T09:00:00.000Z", source: "latest" },
      [d[2]!]: { plan: planOf(["600002"]), version: 1, recorded_at: "2026-11-05T02:00:00.000Z", source: "latest" },
    },
    days: { [d[1]!]: { plan: planOf(["600001"]) }, [d[2]!]: { plan: planOf(["600002"]) } },
    steps: { [d[0]!]: { equity: 200000 }, [d[1]!]: { equity: 200500 }, [d[2]!]: { equity: 201000, buys_list: [{ code: "600001", price: 10.1, event_date: d[1] }] } },
  };
  const now = new Date("2026-11-05T12:00:00.000Z");
  const first = await recordBook(ctx, id, book, 1, "重算", now);
  // 事后倒推的（replay）不记；第一条计划那天以前的成交不记
  assert.deepEqual(first.map((r) => [r.kind, r.day]), [["plan", d[1]], ["plan", d[2]], ["fill", d[2]]]);
  assert.equal(first[0]!.body.late, false, "11-03 收盘后记、11-04 09:15 前记下，按时");
  assert.equal(first[1]!.body.late, true, "11-04 的计划到 11-05 10:00（北京时间）才记下，不算按时");
  assert.equal(first[0]!.body.imported, true);
  assert.equal(planDeadline(d[1]!, d), "2026-11-04T01:15:00.000Z");
  // 原样再补一次：什么都不加
  assert.deepEqual(await recordBook(ctx, id, book, 1, "重算", now), []);
  // 重算后计划变了：另记一条更正，写明改前改后和原因；原条目不动
  book.days[d[1]!] = { plan: planOf(["600009"]) };
  // 改了规矩（第 2 版）重算出的不一样：是规矩不同，不是当初记错，第 1 版的记录不更正
  assert.deepEqual(await recordBook(ctx, id, book, 2, "规则变了（模式从 v1 改到 v2）", now), []);
  const fix = await recordBook(ctx, id, book, 1, "行情事后更正", now);
  assert.equal(fix.length, 1);
  assert.equal(fix[0]!.kind, "correction");
  assert.deepEqual([fix[0]!.body.ref, fix[0]!.body.target, fix[0]!.body.reason], [1, "plan", "行情事后更正"]);
  assert.deepEqual((fix[0]!.body.before as { candidates: string[] }).candidates, ["600001"]);
  assert.deepEqual((fix[0]!.body.after as { candidates: string[] }).candidates, ["600009"]);
  assert.deepEqual(await recordBook(ctx, id, book, 1, "x", now), [], "同样的更正不重复记");
  // 成交重算后不一样也记
  book.steps[d[2]!] = { equity: 199000, buys_list: [] };
  const fill = await recordBook(ctx, id, book, 1, "口径升级", now);
  assert.deepEqual(fill.map((r) => [r.kind, r.body.target, r.body.ref]), [["correction", "fill", 3]]);
  const all = await readRecords(ctx, id);
  assert.equal(all.length, 5);
  assert.deepEqual((all[0]!.body.plan as { candidates: unknown[] }).candidates, [{ code: "600001" }], "首记原样留着");
  assert.ok(verifyChain(all).ok);
}));

// ---------------------------------------------------------------- 大白话

test("规矩：四句大白话，每句可展开精确条件；盘中版四句加四组各一句", () => {
  const spec = wizardSpec({ ...WIZ, regimes: ["normal", "light", "off", "off", "off"] } as never, [{ kind: "tactic", id: "t", version: 1 }]) as unknown as Record<string, unknown>;
  const tactic = tunedTactic(AST("首板"), { ...WIZ, regimes: [] } as never, "我的冰点首板·打首板");
  const rules = modeRules({ spec, strategies: [{ name: "打首板", tactic, rules_text: ["【择股】当天涨停", "【风控】不显示"], enabled: true, lot: 2, gate: null, pick_cap: "auto", reserve: 0 }],
    wizard: WIZ as never, archetypes: [{ key: "first_board", label: "打首板", blurb: "当天第一次涨停，第二天买" } as never], capital: 200000 });
  assert.deepEqual(rules.map((r) => r.title), ["什么行情出手", "买什么", "怎么卖", "下多大注"]);
  assert.equal(rules[0]!.text, "行情冰点时正常出手，低迷时轻仓，中性、活跃、高潮时休息");
  assert.match(rules[0]!.detail.join("\n"), /冰点（情绪指数 < 20）：正常出手\n低迷（情绪指数 ≥ 20 且 < 40）：轻仓/);
  assert.equal(rules[1]!.text, "打首板：当天涨停，每天最多 5 只");
  assert.match(rules[1]!.detail.join("\n"), /开盘买，开盘就涨停则放弃/);
  assert.doesNotMatch(rules[1]!.detail.join("\n"), /风控/);
  assert.equal(rules[2]!.text, "跌 5% 止损；哪天收盘没涨停，下一个交易日开盘卖；最多拿 3 天；哪条先到按哪条卖");
  assert.equal(rules[3]!.text, "最多同时拿 3 只，每只最多 2 成");
  assert.doesNotMatch(JSON.stringify(rules), /目标价/);
  const intraday = intradayRules();
  assert.equal(intraday.rules.length, 4);
  assert.deepEqual(intraday.groups.map((g) => g.name), ["容量补涨", "底仓试探", "强股回流", "早盘接力"]);
  assert.match(intraday.rules[2]!.text, /09:50 复核/);
  assert.deepEqual(sellTexts({ exits: [{ type: "trailing", pct: 8 }], hold_days: [1, 3], expire_at: "open" }).short, ["从买入后最高价回落 8% 卖", "最多拿 3 天"]);
  assert.deepEqual([0, 19.9, 20, 59, 80, 100].map(bandOfIndex), [0, 0, 1, 2, 4, 4]);
});

test("规矩说准：全市场条件都进「什么行情出手」，「买什么」写选股条件和取前几只，「怎么卖」逐条翻译、不出现「自定义条件」", () => {
  const info = (name: string, tactic: Record<string, unknown>, rules_text: string[], extra: Record<string, unknown> = {}) =>
    ({ name, tactic, rules_text, enabled: true, lot: 2, gate: null, pick_cap: "auto", reserve: 0, ...extra });
  // 照内置的冰点换手首板（backtest/tactics/presets.json）
  const ice = info("冰点换手首板", {
    timing: { mode: "all", items: [{ ind: "zt_count", op: "<=", value: 35 }] },
    stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }, { ind: "zt", op: "is", value: false, offset: -1 }, { ind: "yz", op: "is", value: false }, { ind: "turnover", op: ">=", value: 5 }] },
    rank: { by: "amount", dir: "desc", top: 3 },
    exits: [{ type: "custom", mode: "all", when: "observe", items: [{ ind: "hold_days", op: ">=", value: 1 }, { ind: "zt", op: "is", value: false }] }, { type: "stop_loss", pct: 7 }],
    hold_days: [1, 3, 5, 10], default_hold: 10, expire_at: "close",
  }, ["【择时】（全部满足）涨停家数 ≤ 35 家", "【择股】（全部满足）收盘涨停：是；上个交易日（T−1）收盘涨停：否；一字涨停：否；换手率 ≥ 5%",
    "【每天取前几只】先去掉前一交易日曾达标的，再按「成交额」从大到小取前 3 只（同值按代码顺序）"]);
  const spec = { tiers: [], default_tier: 10, max_holdings: 3, max_per_stock: 3 };
  const one = modeRules({ spec, strategies: [ice], wizard: null, archetypes: [], capital: 200000 });
  assert.equal(one[0]!.text, "全市场涨停不超过 35 家的日子才出手");
  assert.equal(one[1]!.text, "冰点换手首板：当天首板、不是一字板、换手率至少 5%，按成交额从大到小取前 3 只");
  assert.equal(one[2]!.text, "哪天收盘没涨停，下一个交易日开盘卖；跌 7% 止损；最多拿 10 天；哪条先到按哪条卖");
  assert.doesNotMatch(one.map((r) => r.text).join(""), /自定义条件/);
  // 几条打法各带各的全市场条件：逐条列；没有条件的写「每天都看」；模式给它设的出手条件一并算
  const narrow = info("分歧日缩量窄幅", {
    timing: { mode: "all", items: [{ ind: "up_ratio", op: ">=", value: 50 }, { ind: "zt_premium", op: "<", value: 0 }] },
    stock: { mode: "all", items: [{ ind: "vol_ratio", op: "<", value: 1 }, { ind: "ma_dist_n", op: ">", value: 0, param: 20 }, { ind: "mystery", op: ">", value: 1 }] },
    rank: { by: "amp", dir: "asc", top: 5 }, exits: [], hold_days: [1], default_hold: 1, expire_at: "open",
  }, ["【择股】（全部满足）量比 < 1；距 20 日均线 > 0%；神秘读数 > 1", "【每天取前几只】先去掉前一交易日曾达标的，再按「振幅」从小到大取前 5 只（同值按代码顺序）"], { pick_cap: 2 });
  const plainOne = info("首板", { stock: { mode: "all", items: [{ ind: "lb", op: "between", value: [1, 1] }] }, rank: { by: "amount", dir: "desc", top: 5 }, exits: [], hold_days: [5], default_hold: 5 }, [],
    { gate: { mode: "all", items: [{ ind: "emotion_index", op: "<", value: 20 }] } });
  const many = modeRules({ spec, strategies: [ice, narrow, plainOne], wizard: null, archetypes: [], capital: 200000 });
  assert.equal(many[0]!.text, "冰点换手首板：全市场涨停不超过 35 家；分歧日缩量窄幅：上涨家数占比至少 50%、昨天涨停的票今天平均收跌；首板：情绪指数不到 20 分");
  assert.match(many[1]!.text, /分歧日缩量窄幅：缩量（量比不到 1）、站上 20 日均线、神秘读数 > 1，按振幅从小到大取前 2 只/, "翻不了的条件用精确条件原文；取前几只按模式里的名额");
  assert.match(many[2]!.text, /分歧日缩量窄幅：不设止损止盈，买入后第 1 个交易日开盘卖/);
  // 一条全市场条件都没有：每天都看
  assert.equal(modeRules({ spec, strategies: [plainOne].map((x) => ({ ...x, gate: null })), wizard: null, archetypes: [], capital: 200000 })[0]!.text, "每天都看，有符合规矩的票就出手");
  // 按行情分档定仓位
  const tiered = modeRules({ spec: { ...spec, tiers: [{ weight: 9, conditions: [{ ind: "up_ratio", op: ">=", value: 60 }] }], default_tier: 4.5 }, strategies: [plainOne], wizard: null, archetypes: [], capital: 200000 });
  assert.equal(tiered[0]!.text, "仓位按行情定：上涨家数占比至少 60%时仓位上限 9 成；其余时候仓位上限 4.5 成；情绪指数不到 20 分的日子才出手");
  // 区间并成一句；当天涨停 + 首板并成「当天首板」
  assert.equal(plainCond({ ind: "turnover", op: "between", value: [5, 15] }), "换手率在 5% 到 15% 之间");
  assert.equal(plainCond({ ind: "zt", op: "is", value: false }, "exit"), "哪天收盘没涨停");
  assert.equal(plainCond({ ind: "zt", op: "is", value: true, offset: -2 }), "前天涨停");
  assert.equal(plainCond({ ind: "nothing", op: ">", value: 1 }), null);
});

// ---------------------------------------------------------------- 三步向导

test("向导：选项变成模式定义 —— 五档各一档仓位、算不出行情时休息；止损、持有天数改到战法上", () => {
  const spec = wizardSpec({ ...WIZ, archetypes: ["first_board", "second_board"], max_holdings: 4, per_stock: 3 } as never,
    [{ kind: "tactic", id: "a", version: 1 }, { kind: "tactic", id: "b", version: 2 }]) as unknown as Record<string, unknown>;
  assert.deepEqual((spec.tiers as { weight: number }[]).map((t) => t.weight), [10, 5, 0, 0, 0]);
  assert.deepEqual((spec.tiers as { conditions: unknown[] }[])[0]!.conditions, [{ ind: "emotion_index", op: "<", value: 20 }]);
  assert.deepEqual((spec.tiers as { conditions: unknown[] }[])[4]!.conditions, [{ ind: "emotion_index", op: ">=", value: 80 }]);
  assert.deepEqual([spec.default_tier, spec.max_holdings, spec.max_per_stock, spec.take_order, spec.max_turnover_pct], [0, 4, 3, "round_robin", null]);
  assert.deepEqual((spec.strategies as { lot: number }[]).map((s) => s.lot), [3, 3]);
  const kept = tunedTactic(AST("x"), { ...WIZ, stop_loss: null } as never, "n");
  assert.deepEqual(kept.exits, [{ type: "board_break", when: "same_day" }, { type: "stop_loss", pct: 7 }], "不设止损沿用原来的");
  const set = tunedTactic(AST("x"), WIZ as never, "n");
  assert.deepEqual(set.exits, [{ type: "stop_loss", pct: 5 }, { type: "board_break", when: "same_day" }]);
  assert.deepEqual([set.hold_days, set.default_hold, set.name], [[3], 3, "n"]);
  const arch = [{ key: "first_board" }] as never;
  assert.throws(() => checkWizard({ ...WIZ, archetypes: [] }, arch), /1 到 3 个/);
  assert.throws(() => checkWizard({ ...WIZ, archetypes: ["nope"] }, arch), /不在打法列表/);
  // 五档都不做也能存（照规矩一直休息）
  assert.deepEqual(checkWizard({ ...WIZ, regimes: ["off", "off", "off", "off", "off"] }, arch).regimes, ["off", "off", "off", "off", "off"]);
  const filters = (JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as { filters: never[] }).filters;
  assert.deepEqual(checkWizard({ ...WIZ, filters: { cap: 1, pos: 0, turnover: 3 } }, arch, filters).filters, { cap: 1, turnover: 3 });
  assert.equal(checkWizard({ ...WIZ, filters: { cap: 0 } }, arch, filters).filters, undefined, "全是不限等于没选");
  assert.throws(() => checkWizard({ ...WIZ, filters: { cap: 4 } }, arch, filters), /不在选项里/);
  assert.throws(() => checkWizard({ ...WIZ, filters: { size: 1 } }, arch, filters), /三组/);
  const narrowed = tunedTactic(AST("x"), WIZ as never, "n", [{ ind: "float_mv", op: "<", value: 50 }]);
  assert.deepEqual((narrowed.stock as { items: unknown[] }).items, [{ ind: "zt", op: "is", value: true }, { ind: "float_mv", op: "<", value: 50 }]);
  assert.throws(() => checkWizard({ ...WIZ, per_stock: 2.3 }, arch), /半成一档/);
  assert.throws(() => checkWizard({ ...WIZ, max_holdings: 6 }, arch), /1 到 5/);
  assert.throws(() => checkWizard({ ...WIZ, name: "" }, arch), /名字/);
  assert.equal(checkWizard({ ...WIZ, stop_loss: undefined }, arch).stop_loss, null);
});

test("第一份计划：面板最近收盘日 d 的下一个交易日没开盘就当场记 d 的计划，开过盘只算预演、从下一个交易日起记", () => {
  // 交易日历：12-17 周四、12-18 周五、12-21 周一、12-22 周二
  const days = ["2026-12-22", "2026-12-21", "2026-12-18", "2026-12-17"];
  const w = (today: string, todayTrading: boolean | null) => ({ today, todayTrading, days: days.filter((d) => d <= today) });
  // 周六定的、面板到周五：周一还没开盘 → 当场记周五的计划
  assert.deepEqual(firstPlanTiming("2026-12-18", w("2026-12-19", false), "10:00"), { start: "2026-12-18", live: true, preview_of: null });
  // 周一 09:14 还算没开盘；09:15 起就开了，周五的计划只作预演，第一条记录在周一收盘后
  assert.equal(firstPlanTiming("2026-12-18", w("2026-12-21", true), "09:14").live, true);
  assert.deepEqual(firstPlanTiming("2026-12-18", w("2026-12-21", true), "09:15"), { start: "2026-12-21", live: false, preview_of: "2026-12-18" });
  // 北京时间周二凌晨 00:35，面板到周一：周二还没开盘 → 当场记周一的计划（不是「从 12-23 起」）
  assert.deepEqual(firstPlanTiming("2026-12-21", w("2026-12-22", true), "00:35"), { start: "2026-12-21", live: true, preview_of: null });
  // 周二收盘后面板还没更新（还停在周一）：周二已经开过盘 → 预演，第一条在周二收盘后
  assert.deepEqual(firstPlanTiming("2026-12-21", w("2026-12-22", true), "16:30"), { start: "2026-12-22", live: false, preview_of: "2026-12-21" });
  // 面板落后好几天：已经过去的日子不补，从下一趟 17:45 那天起记
  assert.deepEqual(firstPlanTiming("2026-12-17", w("2026-12-22", true), "10:00"), { start: "2026-12-22", live: false, preview_of: "2026-12-17" });
  // 北京时间周二凌晨，面板只到上周五：周一已经开过盘、也收过盘了，第一条在周二收盘后（不是已经过去的周一）
  assert.deepEqual(firstPlanTiming("2026-12-18", w("2026-12-22", true), "01:00"), { start: "2026-12-22", live: false, preview_of: "2026-12-18" });
  // 周二 18:00 面板还停在周一：今天这趟 17:45 已经过了，第一条在周三收盘后
  assert.equal(firstPlanTiming("2026-12-21", w("2026-12-22", true), "18:00").start, "2026-12-23");
  // 周六，面板落后到周四：下周一
  assert.equal(firstPlanTiming("2026-12-17", w("2026-12-19", false), "10:00").start, "2026-12-21");
  // 没有面板：下一趟 17:45 所在的交易日
  assert.equal(firstPlanTiming(null, w("2026-12-22", true), "10:00").start, "2026-12-22");
  assert.equal(firstPlanTiming(null, w("2026-12-22", true), "18:00").start, "2026-12-23");
  assert.equal(firstPlanTiming(null, w("2026-12-19", false), "10:00").start, "2026-12-21");
});

test("向导保存：当场记下第一份计划；改规矩是新版本、战法加新版本不另建；本机我的模式个数不限、可以同时记多个", async () => withEnv(async (env) => {
  // 面板只从 11-04 起（本机只有最近一段），打法目录从 11-02 起（随包发布的长历史）
  const calls = fakePython({ last: DAYS[0]! }, { panel_status: () => {
    const sessions = [...DAYS].reverse();
    return { ok: true, result: { empty: false, first: "2026-11-04", last: DAYS[0], days: sessions.length, ready: true, updating: null, sessions, coverage: {} } };
  } });
  // 新建的默认值：5 只、每只 2 成、最多拿几天 = 打法自己的持有天数
  const fresh = await act<WizardLoad>(env.ctx, { action: "wizard_load" });
  assert.deepEqual([fresh.options.max_holdings, fresh.options.per_stock, fresh.options.max_hold], [5, 2, 5]);
  assert.deepEqual(fresh.archetypes.map((a) => a.hold_days), [5, 5]);
  assert.deepEqual(fresh.archetypes[0]!.sell, ["哪天收盘没涨停，下一个交易日开盘卖", "跌 7% 止损"], "打法原来的卖法逐条写出来");
  const saved = await act<{ ok: true; id: string; version: number; start: string; record_note: string | null; first_plan: { state: string; based_on: string; preview: boolean } }>(env.ctx, { action: "wizard_save", ...WIZ });
  assert.equal(saved.version, 1);
  assert.equal(saved.record_note, null);
  const store = await readModes(env.ctx);
  const mode = store.modes[0]!;
  assert.equal(mode.origin, "wizard");
  assert.deepEqual(mode.versions[0]!.wizard?.regimes, WIZ.regimes);
  assert.equal(store.books[saved.id]!.enabled, true);
  assert.equal(store.books[saved.id]!.start, saved.start);
  // 面板到 DAYS[0]、今天不开市：下一个交易日还没开盘，DAYS[0] 的计划当场算，就是第一条实跑记录
  assert.equal(saved.start, DAYS[0]);
  assert.deepEqual([saved.first_plan.state, saved.first_plan.based_on, saved.first_plan.preview], ["computing", DAYS[0], false]);
  const tactics = await readTactics(env.ctx);
  assert.equal(tactics.tactics.length, 1);
  assert.equal(tactics.tactics[0]!.from_preset, "first_board");
  assert.deepEqual(tactics.tactics[0]!.versions[0]!.tactic.exits, [{ type: "stop_loss", pct: 5 }, { type: "board_break", when: "same_day" }]);
  assert.deepEqual(mode.versions[0]!.spec.strategies[0]!.ref, { kind: "tactic", id: tactics.tactics[0]!.id, version: 1 });
  await tacticModesIdle(); await tacticsIdle();
  // 保存后那次回测：打法目录整段和面板现有区间的交集 —— 目录起点早于面板第一天时按面板第一天起跑，不报错
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as { dates: string[] };
  assert.equal(fixture.dates[0], "2026-11-02");
  assert.deepEqual(calls.find((c) => c.action === "mode_run")?.range, { start: "2026-11-04", end: fixture.dates.at(-1) });
  const after = (await readModes(env.ctx)).books[saved.id]!;
  assert.deepEqual([after.error, after.pending, after.first_plan ?? null], [null, null, null]);
  const first = (await readRecords(env.ctx, saved.id)).filter((r) => r.kind === "plan");
  assert.deepEqual(first.map((r) => [r.day, r.body.late]), [[DAYS[0], false]], "按时记下的正式第一条");
  // 刚记下的就是最新的计划，本机直接看
  const mine = await run<TodayView>("mode_today", env.ctx, { id: saved.id });
  assert.deepEqual([mine.plan_status, mine.preview, mine.day, mine.replayed], ["ready", false, DAYS[0], false]);
  const home = await run<{ mine: { id: string; record: { note: string | null } | null }[] }>("modes_home", env.ctx, {});
  assert.equal(home.mine.find((x) => x.id === saved.id)?.record?.note, `已经开始记，第一条是 ${DAYS[0]} 的计划`);
  // 带着现值改规矩：读回选项
  const loaded = await act<WizardLoad>(env.ctx, { action: "wizard_load", id: saved.id });
  assert.deepEqual([loaded.base_version, loaded.options.name, loaded.options.max_hold], [1, WIZ.name, 3]);
  assert.equal(loaded.archetypes.length, 2);
  assert.equal("tactic_ids" in loaded.options, false);
  const v2 = await act<{ version: number }>(env.ctx, { action: "wizard_save", id: saved.id, base_version: 1, ...WIZ, stop_loss: null, archetypes: ["first_board", "second_board"], filters: { cap: 1, turnover: 2 } });
  assert.equal(v2.version, 2);
  const reloaded = await act<WizardLoad>(env.ctx, { action: "wizard_load", id: saved.id });
  assert.deepEqual(reloaded.options.filters, { cap: 1, turnover: 2 }, "带着现值改规矩读回再挑一挑");
  assert.deepEqual(reloaded.filters.map((f) => [f.key, f.options.length]), [["cap", 4], ["pos", 3], ["turnover", 4]]);
  const appended = (await readTactics(env.ctx)).tactics[0]!.versions[1]!.tactic.stock as { items: unknown[] };
  assert.deepEqual(appended.items.slice(-2), [{ ind: "float_mv", op: "<", value: 50 }, { ind: "turnover", op: "between", value: [5, 15] }], "选中项的条件原样追加到个股条件");
  const t2 = await readTactics(env.ctx);
  assert.equal(t2.tactics.length, 2, "首板那条加了新版本，二板另建一条");
  assert.equal(t2.tactics[0]!.versions.length, 2);
  await assert.rejects(act(env.ctx, { action: "wizard_save", id: saved.id, base_version: 1, ...WIZ }), code("tactic_conflict"));
  // 本机只有一个使用者：再建一个照样存、照样开始记
  const second = await act<{ id: string; record_note: string | null }>(env.ctx, { action: "wizard_save", ...WIZ, name: "第二个" });
  assert.equal(second.record_note, null, "可以同时记多个");
  const stored = await readModes(env.ctx);
  assert.deepEqual([stored.modes.length, stored.books[saved.id]?.enabled, stored.books[second.id]?.enabled], [2, true, true]);
  await tacticModesIdle(); await tacticsIdle();
}));

test("定模式时已经开盘：当场按最近收盘日算一份预演（不进实跑记录），第一条记录在下一趟 17:45；内置模式没有记录时也给预演", async () => withEnv(async (env) => {
  fakePython({ last: DAYS[3]! });
  const saved = await act<{ id: string; start: string; first_plan: { state: string; based_on: string; preview: boolean; note: string } }>(env.ctx, { action: "wizard_save", ...WIZ });
  // 这套环境里今天不开市：下一趟 17:45 在下一个工作日
  let next = TODAY;
  do next = new Date(Date.parse(`${next}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); while ([0, 6].includes(new Date(`${next}T00:00:00Z`).getUTCDay()));
  assert.equal(saved.start, next, "已经过去的日子不补，从下一趟 17:45 那天起记");
  assert.deepEqual([saved.first_plan.state, saved.first_plan.based_on, saved.first_plan.preview], ["computing", DAYS[3], true]);
  assert.match(saved.first_plan.note, new RegExp(`第一条记录在 ${next} 收盘后（约 17:45）记下`));
  await tacticModesIdle();
  const t = await run<TodayView>("mode_today", env.ctx, { id: saved.id });
  assert.deepEqual([t.plan_status, t.preview, t.day, t.days, t.action], ["preview", true, DAYS[3], [DAYS[3]], "trade"]);
  assert.equal(t.headline, `预演 · 按 ${DAYS[3]} 收盘算：可以出手，1 只符合`);
  assert.match(String(t.preview_note), new RegExp(`按 ${DAYS[3]} 收盘算的，定模式时已经开盘，不计入实跑记录；第一条记录在 ${next} 收盘后`));
  assert.equal(t.candidates[0]?.facts.length, 2, "预演的候选也带读数");
  assert.equal((await readRecords(env.ctx, saved.id)).length, 0, "预演不进实跑记录");
  const home = await run<HomeView>("modes_home", env.ctx);
  assert.deepEqual(home.mine[0]!.today, { day: DAYS[3], for_day: DAYS[2], action: "trade", text: "可以出手，1 只符合", preview: true });
  assert.equal(t.for_day, DAYS[2], "预演也写对哪个交易日生效（信号日的下一个交易日）");
  assert.equal(t.next_note, null, "预演不说下一份什么时候记");
  // 内置模式：还没有记录和账本时，按最近收盘日算一份预演（上面打开首屏时就开始算了，算好之后都读这一份）
  const ex = examples[0]!;
  await tacticModesIdle();
  const again = await run<TodayView>("mode_today", env.ctx, { id: ex.id });
  assert.deepEqual([again.plan_status, again.preview, again.day], ["preview", true, DAYS[3]]);
  assert.match(String(again.preview_note), /预演，还没有当天记下的实跑记录，不计入战绩/);
  // 预演还没算出来时：正在算（页面隔几秒再取）
  fs.rmSync(path.join(env.user, "tactics", "previews"), { recursive: true, force: true });
  const busy = await run<TodayView>("mode_today", env.ctx, { id: ex.id });
  assert.deepEqual([busy.plan_status, busy.day, busy.headline], ["computing", null, "正在算第一份计划，几秒到几十秒"]);
  await tacticModesIdle();
}));

test("打法数据还没放进来：向导回「打法数据还没准备好」，别的视图照常", async () => withEnv(async (env) => {
  fakePython({ last: DAYS[0]! });
  modeCatalogDeps.file = path.join(env.user, "no-such.json");
  await assert.rejects(act(env.ctx, { action: "wizard_save", ...WIZ }), (e: unknown) => code("catalog_unavailable")(e) && /打法数据还没准备好/.test((e as Error).message));
  await assert.rejects(act(env.ctx, { action: "wizard_load" }), code("catalog_unavailable"));
  const home = await run<HomeView>("modes_home", env.ctx);
  assert.equal(home.showcase.length, examples.length + 1);
}));

test("内置模式定成我的：复制一份，标上来历，能进向导改", async () => withEnv(async (env) => {
  fakePython({ last: DAYS[0]! });
  const rot = examples.find((m) => m.example.key === "rotation")!;
  // 夹具里没有情绪轮动引用的这几条打法：原样复制定义
  const r = await act<{ ok: true; id: string }>(env.ctx, { action: "adopt", id: rot.id });
  const mine = (await readModes(env.ctx)).modes.find((m) => m.id === r.id)!;
  assert.equal(mine.origin, "showcase:rotation");
  assert.equal(mine.versions[0]!.spec.strategies[0]!.ref.kind, "preset");
  // 下线的冰点首板模式：按编号或 key 都回「已下线」
  for (const id of [exampleId("ice_relay", 2), "ice_relay"]) {
    await assert.rejects(act(env.ctx, { action: "adopt", id }), code("mode_retired"));
  }
  await tacticModesIdle(); await tacticsIdle();
}));

// ---------------------------------------------------------------- 今天、战绩、首屏

async function recordedMode(env: Env, planOver?: (plan: Record<string, unknown>) => void): Promise<string> {
  const state = { last: DAYS[2]! };
  fakePython(state);
  if (planOver) {
    // 记账替身给的次日计划按用例改一改（没有候选、每条打法各自的筛选结果……）
    const inner = tacticsDeps.python;
    tacticsDeps.python = async (ctx, req, opts) => {
      const r = await inner(ctx, req, opts);
      const sim = req.action === "mode_book" && r.ok ? (r.result as { sim?: { plan?: Record<string, unknown> } }).sim : undefined;
      if (sim?.plan) planOver(sim.plan);
      return r;
    };
  }
  const saved = await act<{ id: string; backtest: { status: string } }>(env.ctx, { action: "wizard_save", ...WIZ });
  assert.equal(saved.backtest.status, "running", "存好就跑一次回测");
  await tacticModesIdle(); await tacticsIdle();
  // 把开始日挪到过去，一天一天往后记，每天收盘后当天记下
  await mutateModes(env.ctx, (s) => { s.books[saved.id]!.start = DAYS[6]!; });
  for (const d of [DAYS[2]!, DAYS[1]!, DAYS[0]!]) { state.last = d; await advanceBook(env.ctx, saved.id); }
  return saved.id;
}

test("今天：看最新记下的计划，逐只写为什么、怎么买、怎么卖；过去的日子带上之后发生了什么", async () => withEnv(async (env) => {
  const id = await recordedMode(env);
  const records = await readRecords(env.ctx, id);
  assert.deepEqual(records.filter((r) => r.kind === "plan").map((r) => r.day), [DAYS[2], DAYS[1], DAYS[0]]);
  assert.deepEqual(records.filter((r) => r.kind === "fill").map((r) => r.day), [DAYS[1], DAYS[0]]);
  const m = await run<TodayView>("mode_today", env.ctx, { id });
  assert.deepEqual([m.day, m.replayed, m.action, m.past], [DAYS[0], false, "trade", false]);
  assert.equal("locked" in m, false, "本机不锁日子");
  // 最近这天之后的交易日这套环境的日历里没有：不按工作日猜，标题退回「哪天收盘后记下的计划」
  assert.deepEqual([m.for_day, m.next_note], [null, null]);
  assert.equal(m.headline, `${DAYS[0]!.slice(5)} 收盘后记下的计划：可以出手，1 只符合`);
  assert.deepEqual([m.provenance.name, m.provenance.version, m.statement], [WIZ.name, 1, STATEMENT]);
  assert.equal(m.reason.regime.day, m.day, "行情档位用记下计划那天（信号日）收盘的读数");
  assert.deepEqual([m.reason.regime.band, m.reason.regime.label, m.reason.regime.choice, m.reason.max_holdings, m.reason.per_stock], [0, "冰点", "normal", 3, 2]);
  const c = m.candidates[0]!;
  assert.deepEqual([c.code, c.name, c.planned_amount], ["600001", "甲股份", 60000]);
  assert.deepEqual(c.reasons, ["打首板 · 当天成交额第 1", "题材：机器人"]);
  assert.equal(c.buy_text, "开盘买，开盘就涨停则放弃");
  assert.deepEqual(c.facts, [{ label: "连板", text: "首板" }, { label: "当天涨幅", text: "+10.02%" }]);
  assert.deepEqual(c.checks, [{ text: "收盘涨停：是", reading: "是" }, { text: "换手率 < 5%", reading: "缺数据" }], "读数空着写「缺数据」");
  const h = m.holdings[0]!;
  assert.deepEqual([h.code, h.state, h.float_pnl, h.float_pct], ["600000", "拿着，最多还拿 2 天", 500, 2.5]);
  assert.deepEqual(h.sell[0], { text: "止损价 9.30（买入价下方 7%）", price: 9.3, due: false });
  // 过去的日子：带上之后发生了什么
  const past = await run<TodayView>("mode_today", env.ctx, { id, date: DAYS[2]! });
  assert.equal(past.past, true);
  assert.equal(past.headline, `${dayWithWeek(DAYS[1]!)}的计划：可以出手，1 只符合`, "过去的日子写它对哪天生效");
  assert.deepEqual(past.candidates[0]!.after?.map((e) => [e.day, e.kind, e.price]), [[DAYS[1], "bought", 10.1]]);
  assert.deepEqual(m.days.slice(0, 3), [DAYS[0], DAYS[1], DAYS[2]], "能选的日子从最新的起");
  await assert.rejects(run("mode_today", env.ctx, { id, date: "2026-1-1" }), code("bad_query"));
}));

test("今天：仓位档位开着、每条打法都卡在自己的行情条件上，结论写休息、逐条写为什么；有一条行情满足只是没选出票，才写「可以出手，但没有符合规矩的票」", async () => {
  const TIMING = [
    { index: 0, name: "普涨炸板收强", shortlist: 0, missing: 0, taken: 0, reason: "择时未通过 · 上涨占比 ≥ 70%（实际 29.23%）" },
    { index: 1, name: "分歧日高开炸板", shortlist: 0, missing: 0, taken: 0, reason: "择时未通过 · 上涨占比 ≥ 50%（实际 29.23%），昨日涨停溢价 < 0%（实际 2.32%）" },
  ];
  await withEnv(async (env) => {
    const id = await recordedMode(env, (p) => { p.candidates = []; p.screening = TIMING; });
    const m = await run<TodayView>("mode_today", env.ctx, { id });
    assert.equal(m.action, "rest");
    assert.equal(m.headline, `${DAYS[0]!.slice(5)} 收盘后记下的计划：休息（行情不符合出手条件）`);
    assert.deepEqual(m.why_none, ["普涨炸板收强：上涨占比至少 70%，这天 29.23%", "分歧日高开炸板：上涨占比至少 50%，这天 29.23%；昨日涨停溢价不到 0%，这天 2.32%"]);
    assert.doesNotMatch(JSON.stringify([m.headline, m.why_none, m.empty_reason]), /择时|实际|≥|可以出手/);
    const home = await run<{ mine: { today: { action: string; text: string } | null }[] }>("modes_home", env.ctx);
    assert.deepEqual([home.mine[0]!.today?.action, home.mine[0]!.today?.text], ["rest", "休息（行情不符合出手条件）"], "首屏一句话跟着改");
  });
  await withEnv(async (env) => {
    const id = await recordedMode(env, (p) => { p.candidates = []; p.screening = [TIMING[0], { index: 1, name: "普跌日小振幅", shortlist: 0, missing: 0, taken: 0, reason: "没有股票满足选股条件" }]; });
    const m = await run<TodayView>("mode_today", env.ctx, { id });
    assert.equal(m.headline, `${DAYS[0]!.slice(5)} 收盘后记下的计划：可以出手，但没有符合规矩的票`);
    assert.deepEqual(m.why_none, ["普涨炸板收强：上涨占比至少 70%，这天 29.23%", "普跌日小振幅：行情条件满足，但没有票符合选票条件"]);
  });
});

test("每条打法没出票的原因说人话：引擎原话逐类翻译，条件里自带括号也拆得开，读数没取到写「这天没取到」", () => {
  assert.deepEqual(screeningLine({ name: "甲", reason: "择时未通过 · 上个交易日（T−1）上涨占比 ≥ 70%（实际 29.23%），涨停家数 ≤ 30（实际 41）" }),
    { text: "甲：上个交易日（T−1）上涨占比至少 70%，这天 29.23%；涨停家数最多 30，这天 41", market: "failed" });
  assert.deepEqual(screeningLine({ name: "乙", reason: "择时数据不足 · 上涨占比 ≥ 70%（实际 缺数据）" }), { text: "乙：上涨占比至少 70%，这天没取到", market: "missing" });
  assert.deepEqual(screeningLine({ name: "丙", reason: "未满足模式的战法启用条件" }), { text: "丙：这天的行情不在模式给它定的出手范围里", market: "failed" });
  assert.deepEqual(screeningLine({ name: "丁", reason: "启用条件缺数据" }).market, "missing");
  assert.deepEqual(screeningLine({ name: "戊", reason: "剔除连续入选后没有新候选" }), { text: "戊：符合条件的票前几天已经选过，没有新的", market: null });
  assert.deepEqual(screeningLine({ name: "己", reason: "择时未通过 · 看不懂的格式" }), { text: "己：这天的行情不符合它的出手条件", market: "failed" }, "格式对不上不硬拆");
  assert.equal(screeningLine({ name: "庚", reason: "", shortlist: 3 }).text, "庚：3 只入围");
});

test("战绩：实跑记录摘要、同期上证、逐笔、更正", async () => withEnv(async (env) => {
  const id = await recordedMode(env);
  const m = await run<RecordView>("mode_record", env.ctx, { id });
  assert.deepEqual([m.summary.status, m.summary.start, m.summary.trading_days, m.summary.corrections], ["recording", DAYS[2], 3, 0]);
  assert.equal(m.summary.equity, m.curve.at(-1)!.equity);
  // 账本从 DAYS[6] 起记（老的规则编辑器早就开着的那种），实跑从 DAYS[2] 第一条计划起：累计只算那以后的
  const base = m.curve[0]!.equity;
  assert.notEqual(base, 200000, "第一条计划记下时账本里已经有倒推出来的盈亏");
  assert.equal(m.curve[0]!.return_pct, 0);
  assert.equal(m.summary.return_pct, Math.round((m.summary.equity! / base - 1) * 10000) / 100);
  assert.equal(m.curve.at(-1)!.return_pct, m.summary.return_pct);
  assert.ok(m.chain.ok);
  assert.equal(m.curve[0]!.index_pct, 0);
  assert.ok((m.benchmark.return_pct ?? 0) > 0);
  assert.equal(m.entries[0]!.seq, m.entries_total, "新的在前");
  assert.equal(m.trades[0]!.code, "600001");
  assert.equal(m.trades[0]!.why_bought, "打首板 · 当天成交额第 1");
  assert.equal(m.trades[0]!.sell_date, null);
  // 向导保存时跑的那次回测：摘要、历史回测（逐年、净值线、同期上证、逐笔 9 列）
  assert.deepEqual([m.backtest?.source, m.backtest?.return_pct, m.backtest?.max_drawdown_pct], ["run", 5, 1.5]);
  const h = m.history!;
  assert.equal(m.history_note, null);
  // 正式回测的区间和估算（目录整段）不同：后端给成句说明，前端照显示
  assert.equal(h.same_as_estimate, false);
  assert.equal(h.range_note, `正式回测用的是本机面板现有的 ${DAYS[9]} 至 ${DAYS[0]}；定模式时右侧的估算用的是 2026-11-02 起的更长历史，两段时间不同，数字不能直接比`);
  assert.deepEqual([h.source, h.version, h.range, h.return_pct, h.max_drawdown_pct, h.trading_days, h.trades, h.win_rate, h.trades_file],
    ["run", 1, { start: DAYS[9], end: DAYS[0] }, 5, 1.5, 10, 2, 100, null]);
  assert.equal(h.curve.length, 10);
  assert.deepEqual([h.curve[0]!.return_pct, h.curve.at(-1)!.return_pct], [0, 5]);
  // 上证替身每天涨 10 点：从开始前一天的收盘算起
  const close = (d: string) => 3000 + [...DAYS].reverse().indexOf(d) * 10;
  assert.equal(h.index_pct, Math.round((close(DAYS[0]!) / close(DAYS[10]!) - 1) * 10000) / 100);
  assert.equal(h.by_year.reduce((n, y) => n + y.trades, 0), 2);
  assert.ok(h.by_year.every((y) => y.max_drawdown_pct !== null && y.index_pct !== null));
  assert.deepEqual(h.trade_rows[1], [DAYS[2], "600002", "乙股份", 11, null, null, null, "二板 · 当天成交额第 1", null]);
  assert.equal(h.trade_rows[0]![8], "到期卖出");
  assert.deepEqual(m.versions, [], "我的模式各版在同一条记录里");
}));

test("首屏：我的模式加内置模式（含盘中版），每个一句今天的结论", async () => withEnv(async (env) => {
  const id = await recordedMode(env);
  const m = await run<HomeView>("modes_home", env.ctx);
  assert.equal(m.mine[0]!.id, id);
  assert.deepEqual(m.mine[0]!.today, { day: DAYS[0], for_day: null, action: "trade", text: "可以出手，1 只符合", preview: false });
  assert.equal(m.mine[0]!.record?.trading_days, 3);
  assert.ok(m.showcase.some((s) => s.id === INTRADAY_ID && s.kind === "intraday"));
  assert.equal(m.showcase.length, examples.length + 1);
  assert.deepEqual(["room", "limit", "guest", "lock_days", "locked"].filter((k) => k in m), [], "本机没有名额和锁定");
  // 打法自己的天数和卖法：和向导读到的是同一份
  const load = await act<WizardLoad>(env.ctx, { action: "wizard_load" });
  assert.deepEqual(m.archetypes, load.archetypes.map((a) => ({ key: a.key, hold_days: a.hold_days, sell: a.sell })));
  const rules = await run<RulesView>("mode_rules", env.ctx, { id: examples[0]!.id });
  assert.ok(rules.rules.length > 0);
  assert.equal(rules.kind, "showcase");
  // 内置模式的历史回测摘要取打法数据的 showcase（逐笔不在主文件里，后端不读）
  const rot = examples.find((e) => e.example.key === "rotation")!;
  const rec = await run<RecordView>("mode_record", env.ctx, { id: rot.id });
  assert.deepEqual(rec.backtest, { source: "catalog", range: { start: "2026-11-02", end: "2026-11-06" }, return_pct: 12.5, max_drawdown_pct: 8.1, trades: 40, win_rate: 52.5, note: null });
  // 历史回测：打法目录里的长历史，逐笔给前端静态文件名；以前各版的实跑记录列出来，点进去只读
  const hist = rec.history!;
  assert.deepEqual([hist.source, hist.version, hist.return_pct, hist.trades, hist.index_pct, hist.trades_file, hist.trades_count, hist.trade_rows],
    ["catalog", 3, 12.5, 40, 1.2, "modeCatalog.showcase.rotation.json", 40, []]);
  // 内置模式卡片的「历史回测」和这里的长历史都是目录那段，和估算同一段
  assert.deepEqual([hist.range, hist.same_as_estimate, hist.range_note], [{ start: "2026-11-02", end: "2026-11-06" }, true, null]);
  assert.deepEqual(hist.curve.map((p) => p.return_pct), [0, 2, -1, 5, 12.5]);
  assert.deepEqual(hist.by_year[0], { year: "2026", start: "2026-11-02", end: "2026-11-06", return_pct: 12.5, max_drawdown_pct: 8.1, trades: 40, win_rate: 52.5, index_pct: 1.2 });
  assert.deepEqual(rec.versions.map((v) => [v.version, v.current]), [[1, false], [2, false], [3, true]]);
  assert.equal(rec.versions[2]!.id, rot.id);
  const old = await run<RecordView>("mode_record", env.ctx, { id: rec.versions[0]!.id });
  assert.deepEqual([old.provenance.version, old.provenance.mode_id, old.history, old.history_note], [1, rec.versions[0]!.id, null, "这是 v1 的实跑记录；历史回测看最新一版"]);
  const intraday = await run<RulesView>("mode_rules", env.ctx, { id: INTRADAY_ID });
  assert.deepEqual([intraday.kind, intraday.groups.length], ["intraday", 4]);
  await assert.rejects(run("mode_today", env.ctx, { id: INTRADAY_ID }), code("not_found"));
  // 下线的冰点首板模式（旧链接 ?m=<它以前的编号>）：首屏不列，各读取视图都回 mode_retired
  assert.ok(!m.showcase.some((s) => s.name === "冰点首板模式"));
  for (const version of [1, 2]) {
    const old = exampleId("ice_relay", version);
    for (const view of ["mode_rules", "mode_today", "mode_record"]) {
      await assert.rejects(run(view, env.ctx, { id: old }), code("mode_retired"));
    }
    for (const action of ["mode_book_get", "mode_runs"]) {
      await assert.rejects(tacticsAction(env.ctx, { action, id: old }, signal), code("mode_retired"));
    }
  }
}));

// ---------------------------------------------------------------- 提醒

test("模式的次日计划：记下新计划发一条提醒（只写结论和代码）；关了这项、开盘后才记的不发；补发按编号去重", async () => withEnv(async (env) => {
  // 面板停在 DAYS[3]（之后已经开过盘）：保存时只算预演、不记账，下面手动追加的记录不和当场记下的撞
  fakePython({ last: DAYS[3]! });
  const saved = await act<{ id: string }>(env.ctx, { action: "wizard_save", ...WIZ });
  const [rec] = await appendRecords(env.ctx, saved.id, [{ kind: "plan", day: DAYS[0]!, version: 1, body: { late: false, plan: { open: true, candidates: [{ code: "600001", planned_amount: 60000 }, { code: "000002", planned_amount: 40000 }] } } }]);
  const old = await run<TodayView>("mode_today", env.ctx, { id: saved.id });
  assert.deepEqual(old.candidates.map((c) => [c.code, c.facts, c.checks]), [["600001", [], []], ["000002", [], []]], "上线前记的计划没有读数，给空数组");
  const noticeId = `mode-plan-${saved.id}-${DAYS[0]}`;
  assert.equal(await sendPlanNotices(env.ctx, saved.id, [rec as ModeRecord]), 1);
  const item = (await notifyInboxItem(env.user, noticeId))!;
  assert.equal(item.title, `${DAYS[0]!.slice(5)} 收盘后记下的计划：可以出手，2 只符合`, "生效日日历里没有时写哪天收盘后记下");
  assert.deepEqual(item.lines.slice(0, 2), [`${WIZ.name} v1 · ${DAYS[0]} 收盘后记下`, "符合规矩：600001、000002"]);
  assert.doesNotMatch(JSON.stringify(item.lines) + item.title, /\b60000\b|\b40000\b|元|成本|持仓/);
  assert.equal(item.link, `/modes?m=${saved.id}`);
  // 17:50 那趟补发：同一天不重复
  await planNoticeJob({ ctx: env.ctx, day: DAYS[0]! });
  // 关了这项：不发
  const other = (await appendRecords(env.ctx, saved.id, [{ kind: "plan", day: DAYS[1]!, version: 1, body: { late: false, plan: { open: false, open_reason: "仓位档位是 0 成", candidates: [] } } }]))[0]!;
  fs.mkdirSync(path.join(env.user, "notify"), { recursive: true });
  fs.writeFileSync(path.join(env.user, "notify", "settings.json"), JSON.stringify({ version: 1, jobs: { mode_plan_notice: { enabled: false } } }));
  assert.equal(await sendPlanNotices(env.ctx, saved.id, [other]), 0);
  fs.rmSync(path.join(env.user, "notify", "settings.json"));
  assert.equal(await sendPlanNotices(env.ctx, saved.id, [other]), 1);
  assert.equal((await notifyInboxItem(env.user, `mode-plan-${saved.id}-${DAYS[1]}`))!.title, `${dayWithWeek(DAYS[0]!)}的计划：休息`, "写日期，不写「明天」");
  // 内置模式（不在我的模式里）不发
  assert.equal(await sendPlanNotices(env.ctx, examples[0]!.id, [other]), 0);
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "mode_plan_notice")!;
  assert.deepEqual([job.at, job.defaultEnabled], ["17:50", true]);
  await tacticModesIdle(); await tacticsIdle();
}));

// ---------------------------------------------------------------- 登记

test("登记：四个读取视图和我的模式的动作都只走本机接口", () => {
  for (const id of ["modes_home", "mode_today", "mode_record", "mode_rules", "my_modes"]) assert.ok(listViews().some((v) => v.id === id), id);
});

test("今天页的短句：生效日按日历不猜、下一份计划几点记、休息的原因说人话、买的理由和卖法缩短", () => {
  const w = { today: "2026-12-21", todayTrading: true, days: ["2026-12-18", "2026-12-17", "2026-12-16"] };
  assert.equal(forDayFrom("2026-12-18", w, {}), "2026-12-21", "周五的计划对周一生效");
  assert.equal(forDayFrom("2026-12-21", w, {}), null, "今天以后官方月历没有：不按工作日猜");
  assert.equal(forDayFrom("2026-12-21", w, { "2026-12-22": true }), "2026-12-22");
  assert.equal(forDayFrom("2026-12-31", w, { "2027-01-01": false, "2027-01-02": false, "2027-01-03": false, "2027-01-04": true }), "2027-01-04", "跳过元旦假期");
  assert.equal(forDayFrom("2026-12-18", { ...w, todayTrading: null }, {}), null, "日历没取到给 null");
  assert.equal(dayWithWeek("2026-12-21"), "12-21（周一）");
  assert.equal(nextPlanNote("2026-12-21", { day: "2026-12-21", hm: "10:00" }), "下一份计划在 12-21 收盘后（约 17:45）记下");
  assert.equal(nextPlanNote("2026-12-21", { day: "2026-12-21", hm: "18:30" }), "12-21 收盘后的计划还没记下，记下后这里换成新的一份");
  assert.equal(nextPlanNote(null, { day: "2026-12-21", hm: "10:00" }), null);
  const zero = { open: false, open_reason: "仓位档位是 0 成（第 3 档）" };
  assert.equal(openReasonPlain(zero, { label: "中性", choice: "off" }), "行情中性这一档你定的是不做");
  assert.equal(openReasonPlain({ open: true, open_reason: "仓位上限 10 成（第 2 档条件满足）" }, { label: "低迷", choice: "light" }), "行情低迷这一档你定的是轻仓，每只减半");
  assert.equal(openReasonPlain({ open: true, open_reason: "仓位上限 10 成（第 1 档条件满足）" }, { label: "冰点", choice: "normal" }), "", "正常出手不写");
  assert.equal(openReasonPlain(zero, { label: "中性", choice: null }), "按这套规矩的仓位档位，这天不开新仓");
  assert.equal(openReasonPlain({ open: false, open_reason: "连续亏损 3 笔，之后 2 个交易日不开新仓" }, { label: "冰点", choice: "normal" }), "连续亏损 3 笔，之后 2 个交易日不开新仓", "风控原话");
  assert.equal(restWhy(zero, { label: "中性", choice: "off" }), "行情中性");
  assert.doesNotMatch(JSON.stringify([openReasonPlain(zero, null), restWhy(zero, null)]), /第 \d 档|0 成/);
  assert.equal(shortBuyReasonText("冰点打首板·打首板（v1）：按「成交额」从大到小排在该战法当天第 1 名"), "打首板 · 当天成交额第 1");
  assert.equal(shortBuyReasonText("打首板 · 当天成交额第 1"), "打首板 · 当天成交额第 1", "已经缩过的不再动");
  assert.deepEqual(holdSellPlain({ type: "stop_loss", price: 15.78, text: "止损：最低价跌到 15.78 元（买入价下方 6%）" }, "2026-12-21"), { text: "止损价 15.78（买入价下方 6%）", price: 15.78, due: false });
  assert.deepEqual(holdSellPlain({ type: "pending", price: null, text: "下一个交易日开盘卖出：断板卖出（跌停卖不出就顺延）" }, "2026-12-21"), { text: "12-21 开盘卖：断板卖出（跌停卖不出就顺延）", price: null, due: true });
  assert.equal(latestSellPlain({ latest_sell_date: "2026-12-24", latest_sell_date_estimated: false, days_left: 4, latest_sell_text: "最晚再持有 4 个交易日，到期按收盘价卖出（2026-12-24，按交易所公布的休市安排）" }), "最晚 12-24 收盘卖");
});
