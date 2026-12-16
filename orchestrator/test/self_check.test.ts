// 已知答案自检:四项各自的判定、存取与告警、定时跑的时刻、加一项、命令行。取数全用假的(和页面同一条路的那几个入口换掉)。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import type { ServiceContext } from "../src/service.ts";
import type { CalendarFacts } from "../src/finance/session.ts";
import type { SelfCheckItem } from "../src/finance/contract/sources.ts";
import {
  kickSelfCheck, registerSelfCheck, resetSelfCheckState, runSelfChecks, selfCheckDeps, selfCheckDir, selfCheckRuns, selfCheckSlotDue, selfCheckSummary, SELF_CHECK_KEEP_DAYS,
} from "../src/finance/self_check.ts";

const BUILTIN = ["search_known_name", "daily_kline_latest", "limit_tiers_prev_day"];
/** 内置的全部(涨停池核对只读文件、不取数,单测里另测) */
const ALL_BUILTIN = [...BUILTIN, "limit_pools_checked"];
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-selfcheck-")), python: "python3", node: process.execPath });
const at = (s: string) => new Date(`${s}+08:00`);
const CAL: CalendarFacts = { last_trading_day: "2026-12-15", previous_trading_day: "2026-12-14", is_today_trading_day: true, session_phase: "trading" };
const real = { ...selfCheckDeps };
const restore = () => { Object.assign(selfCheckDeps, real); resetSelfCheckState(); };

interface Fake { matches?: { symbol: string; name: string }[]; searchError?: string; last?: string | null; chartError?: string; gaps?: string[]; groups?: number; viewThrows?: string }
function fakes(o: Fake = {}) {
  const seen = { search: [] as string[], chart: [] as unknown[], view: [] as unknown[] };
  selfCheckDeps.search = async (_c, q) => { seen.search.push(q); return o.searchError ? { ok: false, error: o.searchError } : { ok: true, result: { query: q, matches: o.matches ?? [{ symbol: "688256", name: "寒武纪" }], source: "东财搜索联想" } }; };
  selfCheckDeps.chart = (async (_c: unknown, req: unknown) => {
    seen.chart.push(req);
    return o.chartError ? { ok: false, error: o.chartError } : { ok: true, result: { last: o.last === undefined ? "2026-12-15" : o.last, ui_only: { series: {} } } };
  }) as unknown as typeof selfCheckDeps.chart;
  selfCheckDeps.view = (async (_c: unknown, id: string, q: unknown) => {
    seen.view.push([id, q]);
    if (o.viewThrows) throw new Error(o.viewThrows);
    return { gaps: o.gaps ?? [], groups: Array.from({ length: o.groups ?? 3 }, () => ({})), total: 61 };
  }) as unknown as typeof selfCheckDeps.view;
  return seen;
}
const item = (run: { items: SelfCheckItem[] }, id: string): SelfCheckItem => {
  const hit = run.items.find((i) => i.id === id);
  assert.ok(hit, `这一轮里没有 ${id}`);
  return hit;
};

test("三项都对:搜到 688256、日 K 最新一根是今天、上一交易日涨停分档齐;走的是页面那几条路,存成一轮", async () => {
  const ctx = tmpCtx(); const seen = fakes();
  try {
    const run = await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T09:35:10"), calendar: CAL, only: BUILTIN });
    assert.equal(run.ok, true, JSON.stringify(run.items));
    assert.deepEqual(run.items.map((i) => [i.id, i.ok]), BUILTIN.map((id) => [id, true]));
    assert.equal(item(run, "search_known_name").detail, "找到 688256 寒武纪(东财搜索联想)");
    assert.equal(item(run, "limit_tiers_prev_day").detail, "2026-12-14 分成 3 组,涨停 61 只");
    assert.deepEqual(seen.search, ["寒武纪"]);
    assert.deepEqual(seen.chart, [{ six: "600519", exchange: "SH", period: "day", adjust: "qfq" }]);
    assert.deepEqual(seen.view, [["review_tiers", { date: "2026-12-14" }]]);
    const files = fs.readdirSync(path.join(selfCheckDir(ctx.dataRoot), "2026-12-15"));
    assert.equal(files.length, 1);
    assert.match(files[0]!, /^093510-manual-[0-9a-f]{6}\.json$/);
    assert.deepEqual(selfCheckRuns(ctx.dataRoot, { now: at("2026-12-15T10:00:00") }).map((r) => r.id), [run.id]);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("日 K 最新一根该是哪天:交易日 09:25 前是上一交易日,09:25–09:30 两天都算对,09:30 起是今天;非交易日是最近一个交易日;没取到写明原因", async () => {
  const ctx = tmpCtx();
  const check = async (time: string, last: string | null, calendar: CalendarFacts | null = CAL, extra: Fake = {}) => {
    fakes({ last, ...extra });
    return item(await runSelfChecks(ctx, { trigger: "manual", now: at(time), calendar, only: ["daily_kline_latest"] }), "daily_kline_latest");
  };
  try {
    assert.equal((await check("2026-12-15T09:20:00", "2026-12-14")).ok, true);
    const early = await check("2026-12-15T09:20:00", "2026-12-15");
    assert.deepEqual([early.ok, early.detail], [false, "最新一根是 2026-12-15,应该是 2026-12-14"]);
    assert.equal((await check("2026-12-15T09:27:00", "2026-12-14")).ok, true);
    assert.equal((await check("2026-12-15T09:27:00", "2026-12-15")).ok, true);
    const late = await check("2026-12-15T09:35:00", "2026-12-14");
    assert.deepEqual([late.ok, late.expected, late.got], [false, "2026-12-15", "2026-12-14"]);
    const weekend: CalendarFacts = { last_trading_day: "2026-12-18", previous_trading_day: "2026-12-17", is_today_trading_day: false, session_phase: "non_trading_day" };
    assert.equal((await check("2026-12-19T10:00:00", "2026-12-18", weekend)).ok, true);
    assert.deepEqual(await check("2026-12-15T10:00:00", "2026-12-15", null).then((r) => [r.ok, r.detail]), [false, "交易日历没取到,判断不了最新一根该是哪天"]);
    assert.deepEqual(await check("2026-12-15T10:00:00", null, CAL, { chartError: "腾讯 K 线没取到" }).then((r) => [r.ok, r.detail]), [false, "日 K 没取到:腾讯 K 线没取到"]);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("没通过的写明取到了什么:搜不到、搜索没跑通、分档有缺口、一组都没有、视图出错;最近一次没通过的进告警,下一次通过就消", async () => {
  const ctx = tmpCtx();
  try {
    fakes({ matches: [{ symbol: "300308", name: "中际旭创" }], gaps: ["同花顺题材标签没取到,只按东财行业分"] });
    const bad = await runSelfChecks(ctx, { trigger: "schedule", slot: "09:35", now: at("2026-12-15T09:35:00"), calendar: CAL, only: BUILTIN });
    assert.equal(bad.ok, false);
    assert.equal(item(bad, "search_known_name").detail, "只找到 300308 中际旭创(东财搜索联想),没有 688256");
    assert.equal(item(bad, "limit_tiers_prev_day").detail, "2026-12-14:同花顺题材标签没取到,只按东财行业分");
    assert.equal(item(bad, "daily_kline_latest").ok, true);
    let s = selfCheckSummary(ctx.dataRoot, at("2026-12-15T09:40:00"));
    assert.equal(s.alarm, true);
    assert.deepEqual(s.failing.map((c) => [c.id, c.trigger, c.slot]), [["search_known_name", "schedule", "09:35"], ["limit_tiers_prev_day", "schedule", "09:35"]]);
    assert.deepEqual(s.slots, ["09:20", "09:35", "13:05", "15:10", "17:30"]);

    fakes({ searchError: "找标的没跑起来(退出码 1)", groups: 0 });
    const worse = await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T09:41:00"), calendar: CAL, only: BUILTIN });
    assert.equal(item(worse, "search_known_name").detail, "搜索没跑通:找标的没跑起来(退出码 1)");
    assert.equal(item(worse, "limit_tiers_prev_day").detail, "2026-12-14 的涨停分档一组都没有");
    fakes({ viewThrows: "复盘数据仓读不出" });
    const threw = await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T09:42:00"), calendar: CAL, only: ["limit_tiers_prev_day"] });
    assert.equal(item(threw, "limit_tiers_prev_day").detail, "没跑完:复盘数据仓读不出");

    fakes();
    await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T09:50:00"), calendar: CAL, only: BUILTIN });
    s = selfCheckSummary(ctx.dataRoot, at("2026-12-15T09:55:00"));
    assert.equal(s.alarm, false, "最近一次都通过:告警消掉");
    assert.equal(s.last_run_at, at("2026-12-15T09:50:00").toISOString());
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("留 14 天:更早的整天删掉;读的时候也只读近 14 天", async () => {
  const ctx = tmpCtx(); fakes();
  try {
    await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-01T10:00:00"), calendar: CAL, only: ["search_known_name"] });
    await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-10T10:00:00"), calendar: CAL, only: ["search_known_name"] });
    assert.deepEqual(fs.readdirSync(selfCheckDir(ctx.dataRoot)).sort(), ["2026-12-01", "2026-12-10"]);
    assert.equal(selfCheckRuns(ctx.dataRoot, { now: at("2026-12-14T10:00:00") }).length, 2);
    assert.equal(selfCheckRuns(ctx.dataRoot, { now: at("2026-12-15T10:00:00") }).length, 1, "12-01 已不在近 14 天里");
    await runSelfChecks(ctx, { trigger: "manual", now: at(`2026-12-${String(1 + SELF_CHECK_KEEP_DAYS)}T10:00:00`), calendar: CAL, only: ["search_known_name"] });
    assert.deepEqual(fs.readdirSync(selfCheckDir(ctx.dataRoot)).sort(), ["2026-12-10", "2026-12-15"]);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("加一项:编号不能重复、要合规;新登记的还没跑过时写明,抛错的按没通过记", async () => {
  const ctx = tmpCtx(); fakes();
  try {
    registerSelfCheck({ id: "zz_extra_ok", label: "额外一项", run: async ({ day, hm, calendar }) => ({ ok: true, detail: `${day} ${hm} ${calendar?.previous_trading_day}` }) });
    registerSelfCheck({ id: "zz_extra_throw", label: "会出错的一项", run: async () => { throw new Error("名单对不上"); } });
    assert.throws(() => registerSelfCheck({ id: "zz_extra_ok", label: "重复", run: async () => ({ ok: true, detail: "" }) }), /重复登记/);
    assert.throws(() => registerSelfCheck({ id: "Bad Id", label: "坏编号", run: async () => ({ ok: true, detail: "" }) }), /编号不合法/);
    let s = selfCheckSummary(ctx.dataRoot, at("2026-12-15T10:00:00"));
    assert.deepEqual(s.checks.map((c) => c.id), [...ALL_BUILTIN, "zz_extra_ok", "zz_extra_throw"]);
    assert.ok(s.checks.every((c) => c.detail === "还没跑过"));
    assert.equal(s.alarm, false, "还没跑过不算告警");
    const run = await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T10:00:00"), calendar: CAL });
    assert.deepEqual(run.items.map((i) => i.id), [...ALL_BUILTIN, "zz_extra_ok", "zz_extra_throw"], "不给 only 就跑全部");
    assert.equal(item(run, "zz_extra_ok").detail, "2026-12-15 10:00 2026-12-14");
    assert.deepEqual([item(run, "zz_extra_throw").ok, item(run, "zz_extra_throw").detail], [false, "没跑完:名单对不上"]);
    s = selfCheckSummary(ctx.dataRoot, at("2026-12-15T10:01:00"));
    assert.deepEqual(s.failing.map((c) => c.label), ["会出错的一项"]);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("定时跑:交易日到点后 10 分钟内跑一次,同一个时刻不重跑(换进程也看文件);非交易日、不在时刻里、模拟时钟都不跑", async () => {
  assert.deepEqual(["09:19", "09:20", "09:29", "09:30", "09:35", "13:04", "13:05", "15:14", "17:39", "17:40"].map(selfCheckSlotDue),
    [null, "09:20", "09:20", null, "09:35", null, "13:05", "15:10", "17:30", null]);
  const ctx = tmpCtx(); fakes({ last: "2026-12-14" });
  const calendarEnv = (day: string, trading: boolean) => ({ envelope: { status: "ok", evidence: [
    { field: "is_today_trading_day", value: trading, period: day }, { field: "last_trading_day", value: trading ? day : "2026-12-18" },
    { field: "previous_trading_day", value: "2026-12-14" }, { field: "session_phase", value: trading ? "pre_open" : "non_trading_day" },
  ] } });
  let calendarCalls = 0;
  try {
    const now = at("2026-12-15T09:21:00");
    selfCheckDeps.fetch = (async () => { calendarCalls++; return calendarEnv("2026-12-15", true); }) as unknown as typeof selfCheckDeps.fetch;
    assert.equal(kickSelfCheck(ctx, { now }), null, "模拟时钟(和真实时间差太远)不跑");
    const job = kickSelfCheck(ctx, { now, wallClock: () => now.getTime(), log: () => {} });
    assert.ok(job);
    const run = await job;
    // 前面那条测试登记的两项也一起跑(登记是全局的);这里只看内置的三项
    assert.deepEqual(run?.items.filter((i) => BUILTIN.includes(i.id)).map((i) => [i.id, i.ok]), BUILTIN.map((id) => [id, true]), JSON.stringify(run?.items));
    assert.deepEqual([run?.trigger, run?.slot], ["schedule", "09:20"]);
    assert.equal(calendarCalls, 1, "日历只取一次,交给各项");
    assert.match(fs.readdirSync(path.join(selfCheckDir(ctx.dataRoot), "2026-12-15"))[0]!, /^092100-schedule-0920-[0-9a-f]{6}\.json$/);
    assert.equal(kickSelfCheck(ctx, { now: at("2026-12-15T09:22:00"), wallClock: () => at("2026-12-15T09:22:00").getTime() }), null, "同一个时刻不重跑");
    resetSelfCheckState();
    assert.equal(kickSelfCheck(ctx, { now: at("2026-12-15T09:23:00"), wallClock: () => at("2026-12-15T09:23:00").getTime() }), null, "换进程(内存清空)看文件也不重跑");
    assert.equal(kickSelfCheck(ctx, { now: at("2026-12-15T09:31:00"), wallClock: () => at("2026-12-15T09:31:00").getTime() }), null, "不在时刻里");

    const sat = at("2026-12-19T09:36:00");
    selfCheckDeps.fetch = (async () => calendarEnv("2026-12-19", false)) as unknown as typeof selfCheckDeps.fetch;
    assert.equal(await kickSelfCheck(ctx, { now: sat, wallClock: () => sat.getTime(), log: () => {} }), null, "非交易日不跑");
    assert.equal(fs.existsSync(path.join(selfCheckDir(ctx.dataRoot), "2026-12-19")), false);

    // 日历没取到:工作日照样跑,各项写明日历没取到;没通过的进日志
    const wed = at("2026-12-16T13:06:00");
    selfCheckDeps.fetch = (async () => ({ envelope: { status: "failed", errors: [] } })) as unknown as typeof selfCheckDeps.fetch;
    const lines: string[] = [];
    const r2 = await kickSelfCheck(ctx, { now: wed, wallClock: () => wed.getTime(), log: (l) => lines.push(l) });
    assert.equal(r2?.ok, false);
    assert.equal(item(r2!, "daily_kline_latest").detail, "交易日历没取到,判断不了最新一根该是哪天");
    assert.match(lines.join("\n"), /2026-12-16 13:05 自检没通过/);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("命令行 status:还没跑过时逐项写明,退出码 0", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-selfcheck-cli-"));
  try {
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "finance", "self_check.ts");
    const r = spawnSync(process.execPath, [cli, "status", "--data-root", root], { encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /—— 还没跑过 {2}搜「寒武纪」能找到 688256/);
    assert.match(r.stdout, /—— 还没跑过 {2}上一交易日的涨停分档没有缺口/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("涨停池核对:过了下一个交易日 9:00 还没核对上的、最近该定稿那天按未核对定稿的没通过;还没到点的写在等;都核对过的通过", async () => {
  const ctx = tmpCtx();
  const dir = path.join(ctx.dataRoot, "shortline", "day-pools");
  const pend = (d8: string, ep: string, verdict: string, note: string) => {
    fs.mkdirSync(path.join(dir, "pending"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pending", `${d8}-${ep}.json`), JSON.stringify({ version: 1, endpoint: ep, date: d8, verdict, notes: [note], pool: [] }));
  };
  const saved = (d8: string, ep: string, result: string) => {
    fs.mkdirSync(path.join(dir, d8.slice(0, 4)), { recursive: true });
    fs.writeFileSync(path.join(dir, d8.slice(0, 4), `${d8}-${ep}.json`), JSON.stringify({ version: 2, endpoint: ep, date: d8, source: "em_push2ex", checked: { result }, pool: [] }));
  };
  const run = async (hms: string, cal: CalendarFacts = CAL) => item(await runSelfChecks(ctx, { trigger: "manual", now: at(`2026-12-15T${hms}`), calendar: cal, only: ["limit_pools_checked"] }), "limit_pools_checked");
  try {
    let r = await run("08:50:00");
    assert.deepEqual([r.ok, r.detail], [true, "没有在等核对的;2026-12-14 定稿的池子都核对过"]);
    pend("20261214", "getTopicZTPool", "em_short", "东财涨停池比同花顺的沪深名单少 2 只(600001、600002),名单可能不全");
    r = await run("08:50:00");
    assert.equal(r.ok, true, "上一交易日的还没到今天 9:00:在等");
    assert.match(r.detail, /^2026-12-14 涨停池:东财涨停池比同花顺的沪深名单少 2 只.*\(下一个交易日 9:00 前会再核对\)$/);
    r = await run("09:20:00");
    assert.equal(r.ok, false, "过了今天 9:00 还没核对上");
    assert.match(r.detail, /^2026-12-14 涨停池:东财涨停池比同花顺的沪深名单少 2 只/);
    assert.equal(r.got, "1 份没核对上");
    fs.rmSync(path.join(dir, "pending"), { recursive: true });
    saved("20261214", "getTopicZBPool", "unchecked");
    saved("20261214", "getTopicZTPool", "ok");
    r = await run("09:20:00");
    assert.deepEqual([r.ok, r.detail], [false, "2026-12-14 炸板池按未核对定稿"]);
    // 17:00 以后最近该定稿的是今天;周末是最近一个交易日;更早的日子在等核对也算过了期限
    r = await run("17:30:00");
    assert.equal(r.ok, true, r.detail);
    pend("20261211", "getTopicDTPool", "unchecked", "同花顺暂时取不到,还没核对");
    r = await run("17:30:00");
    assert.deepEqual([r.ok, r.detail], [false, "2026-12-11 跌停池:同花顺暂时取不到,还没核对"]);
    const weekend: CalendarFacts = { last_trading_day: "2026-12-11", previous_trading_day: "2026-12-11", is_today_trading_day: false, session_phase: "closed" };
    r = await run("10:00:00", weekend);
    assert.equal(r.ok, true, "周末:上周五的到下周一 9:00 才算过期");
    r = item(await runSelfChecks(ctx, { trigger: "manual", now: at("2026-12-15T10:00:00"), calendar: null, only: ["limit_pools_checked"] }), "limit_pools_checked");
    assert.deepEqual([r.ok, r.detail], [false, "交易日历没取到,判断不了哪天该核对完"]);
  } finally { restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});
