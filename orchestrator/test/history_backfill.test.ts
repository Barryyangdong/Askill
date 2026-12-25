import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { registeredBackgroundServices } from "../src/background_services.ts";
import { resetSnapshotMemory, readSnapshot, snapshotKey } from "../src/snapshot.ts";
import type { ServiceContext } from "../src/service.ts";
import { loadHistoryBackfillState, saveHistoryBackfillState, backfillPending } from "../src/finance/shortline/backfill_state.ts";
import { BACKFILL_ENDPOINT, consistencyFor, shortlineHistory } from "../src/finance/shortline/history.ts";
import { MAX_ATTEMPTS, backfillDays, backfillInChild, daysToBackfill, historyBackfillOnce, historyBackfillWindowOpen } from "../src/finance/shortline/history_backfill.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";

// 假取数器:东财原生(cn_shortline_daily)只给 cfg.daily 里的日子;补数那份(cn_shortline_daily_tdx)给 cfg.tdx 里的日子
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env)); sys.exit(code)
def evs(v): return [{'field':k,'value':x,'raw_ref':'raw/x.json',**({'record_key':'1进2'} if k=='promotion_rate' else {})} for k,x in v.items()]
if ep=='tx_kline':
  rows=cfg.get('klines',[])
  ref='raw/extracted_tencent_tencent_kline_%s_%d.json'%(sym,os.getpid())
  json.dump({'rows':[{'date':d,'open':1,'high':1,'low':1,'close':1000,'volume':1} for d in rows]},open(os.path.join(out,ref),'w'))
  done({'status':'ok','evidence':[{'field':'kline_points','value':len(rows),'raw_ref':ref}]})
if ep=='cn_shortline_daily':
  v=cfg.get('daily',{}).get(args.get('date'))
  if v is None: done({'status':'failed','reason':'东财池为空','evidence':[]},3)
  ths={'pools':[{'kind':'zt','source':'ths','scope':'hs','label':'涨停池','notes':[]}]} if args.get('date') in cfg.get('ths',[]) else {}
  done({'status':'ok','extra':{'settled':True,'date':args.get('date'),**ths},'evidence':evs(v)})
if ep=='cn_shortline_daily_tdx':
  v=cfg.get('tdx',{}).get(args.get('date'))
  if v is None: done({'status':'failed','reason':'没有通达信盘后包','evidence':[]},3)
  done({'status':'ok','extra':{'settled':True,'origin':'tdx_package','date':args.get('date')},'evidence':evs(v)})
done({'status':'failed','reason':'unknown','evidence':[]},3)
`;

interface Cfg { klines?: string[]; daily?: Record<string, Record<string, number>>; tdx?: Record<string, Record<string, number>>; ths?: string[] }
type Call = { ep: string; args: { date?: string } };

function fakeCtx(): ServiceContext & { setCfg(c: Cfg): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-hbf-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot);
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call); } catch { return []; } },
  };
}
const cleanup = (ctx: ServiceContext) => { fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); resetSnapshotMemory(); };
const day = (lu: number) => ({ limit_up_count: lu, ladder_highest: 5, broken_rate: 0.2, money_effect_median_ret: 1.0, loss_deep5_count: 5, promotion_rate: 0.25 });
const NOW = new Date("2026-10-10T08:00:00Z");   // 保留期从 09-12 起
const OLD = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"];
const NEW = ["2026-09-14", "2026-10-09"];
const K = [...OLD, ...NEW];
const sig = () => new AbortController().signal;
const callsOf = (ctx: { calls(): Call[] }, ep: string) => ctx.calls().filter((c) => c.ep === ep).map((c) => c.args.date ?? "");

test("补数任务已登记为后台服务;交易时段、收盘到盘后包发布前不补", () => {
  assert.ok(registeredBackgroundServices().includes("finance-history-backfill"));
  for (const hm of ["09:20", "10:30", "13:30", "15:10", "17:00"]) assert.equal(historyBackfillWindowOpen(hm), false, hm);
  for (const hm of ["08:00", "12:00", "17:30", "21:00", "02:00"]) assert.equal(historyBackfillWindowOpen(hm), true, hm);
});

test("保留期以外刷新也只读缓存:源站早就不给了,现取只会拿回空的,不能盖掉存着的那份", () => {
  const how = (d: string, fresh: boolean) => consistencyFor({ dataRoot: path.join(os.tmpdir(), "va-没有这个目录") }, "cn_shortline_daily", d, "2026-09-12", fresh);
  assert.deepEqual(how("2026-09-01", true), { mode: "cache_only" });
  assert.deepEqual(how("2026-09-20", true), { mode: "fresh" });
  assert.deepEqual(how("2026-09-20", false), { mode: "prefer_cache" });
});

test("补上的日子:情绪历史读推算那份、标 tdx、说明口径;东财那边只读缓存不再白问;页面请求不现取推算", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ klines: K, daily: { "2026-09-14": day(50), "2026-10-09": day(60) }, tdx: Object.fromEntries(OLD.map((d, i) => [d, day(30 + i)])) });
    // 补之前:页面请求只读,不碰推算端点
    const before = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    assert.equal(before.series.filter((s) => s.status === "missing").length, 4, "补之前保留期以外的四天都是缺口");
    assert.deepEqual(callsOf(ctx, BACKFILL_ENDPOINT), [], "页面请求不现取推算");
    // 后台补
    assert.deepEqual(daysToBackfill(ctx, K, "2026-10-10"), [...OLD].reverse(), "东财原生没有的,新的在前");
    assert.equal(await backfillDays(ctx, [...OLD].reverse(), sig(), { windowOpen: () => true, pauseMs: 0, now: () => NOW }), 4);
    assert.deepEqual(callsOf(ctx, "cn_shortline_daily").filter((d) => OLD.includes(d)), [], "保留期以外的不去问东财");
    assert.deepEqual(daysToBackfill(ctx, K, "2026-10-10"), [], "补过的不再补");
    const before2 = ctx.calls().length;
    const r = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    assert.deepEqual(r.series.map((s) => [s.date, s.status, s.origin ?? "", s.values.limit_up]),
      [["2026-09-01", "ok", "tdx", 30], ["2026-09-02", "ok", "tdx", 31], ["2026-09-03", "ok", "tdx", 32], ["2026-09-04", "ok", "tdx", 33],
        ["2026-09-14", "ok", "", 50], ["2026-10-09", "ok", "", 60]]);
    assert.match(r.series[0]!.note, /通达信盘后包推算/);
    assert.match(r.estimated_note ?? "", /^标「推算」的 4 个交易日东财已不提供/);
    assert.deepEqual(r.gaps, []);
    assert.equal(r.complete, true);
    assert.ok(r.context.available && r.context.sample_days === 5, "推算的日子进统计");
    assert.deepEqual(ctx.calls().slice(before2).filter((c) => c.ep !== "tx_kline"), [], "都是快照:不现取");
  } finally { cleanup(ctx); }
});

test("不覆盖东财原生:东财有的日子不补;两份都有时用东财的", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ klines: K, daily: { "2026-09-01": day(77), "2026-09-14": day(50), "2026-10-09": day(60) }, tdx: { "2026-09-01": day(1) } });
    // 东财当初存下的那份(那时还在保留期里)
    await shortlineHistory(ctx, { date: "2026-09-02", days: "5" }, sig(), new Date("2026-09-02T08:00:00Z"));
    const native = readSnapshot(ctx.dataRoot, snapshotKey("cn_shortline_daily", "", { date: "2026-09-01" }));
    assert.ok(native, "东财原生快照在");
    assert.ok(!daysToBackfill(ctx, K, "2026-10-10").includes("2026-09-01"));
    // 就算推算那份也有(比如以前补过),也用东财的;东财快照不被碰
    const { fetchEndpoint } = await import("../src/service.ts");
    await fetchEndpoint(ctx, { endpoint: BACKFILL_ENDPOINT, args: { date: "2026-09-01" } });
    const r = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    const row = r.series.find((s) => s.date === "2026-09-01")!;
    assert.equal(row.values.limit_up, 77);
    assert.equal(row.origin, undefined);
    resetSnapshotMemory();
    assert.deepEqual(readSnapshot(ctx.dataRoot, snapshotKey("cn_shortline_daily", "", { date: "2026-09-01" }))?.fetched_at, native!.fetched_at);
  } finally { cleanup(ctx); }
});

test("东财已经不给、只有同花顺名单的日子:不算东财原生,照样推算,历史中间不空一段;东财名单本机存着的,快照清掉了也按东财的重算", async () => {
  const ctx = fakeCtx();
  try {
    // 09-14 还在名义保留期里,可东财已经不给,取数层用的同花顺名单;09-02 早过了保留期,但那天东财的三张名单存着
    ctx.setCfg({ klines: K, daily: { "2026-09-02": day(77), "2026-09-14": day(50), "2026-10-09": day(60) }, ths: ["2026-09-14"], tdx: { "2026-09-14": day(52), "2026-09-02": day(1) } });
    const dir = path.join(ctx.dataRoot, "shortline", "day-pools", "2026");
    fs.mkdirSync(dir, { recursive: true });
    for (const ep of ["getTopicZTPool", "getTopicZBPool", "getYesterdayZTPool"]) {
      fs.writeFileSync(path.join(dir, `20260902-${ep}.json`), JSON.stringify({ version: 3, source: "em_push2ex", endpoint: ep, date: "20260902", pool: [] }));
    }
    await shortlineHistory(ctx, { date: "2026-10-09", days: "5" }, sig(), NOW);
    assert.ok(daysToBackfill(ctx, K, "2026-10-10").includes("2026-09-14"), "同花顺的那份情绪历史不用,还得推算");
    assert.equal(await backfillDays(ctx, ["2026-09-14", "2026-09-02"], sig(), { windowOpen: () => true, pauseMs: 0, now: () => NOW }), 2);
    assert.deepEqual(callsOf(ctx, BACKFILL_ENDPOINT), ["2026-09-14"], "存着东财名单的那天不去推算");
    const r = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    const by = Object.fromEntries(r.series.map((x) => [x.date, [x.values.limit_up, x.origin ?? ""]]));
    assert.deepEqual([by["2026-09-02"], by["2026-09-14"], by["2026-10-09"]], [[77, ""], [52, "tdx"], [60, ""]]);
  } finally { cleanup(ctx); }
});

test("还等着补的日子不算齐(免得带缺口的结果永久进仓);连着 3 次补不上记成补不回来,才算齐", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ klines: K, daily: { "2026-09-14": day(50), "2026-10-09": day(60) }, tdx: { "2026-09-03": day(32), "2026-09-04": day(33) } });
    saveHistoryBackfillState(ctx.dataRoot, { from: "2026-09-01", attempts: {}, unavailable: {} });
    await backfillDays(ctx, ["2026-09-04", "2026-09-03", "2026-09-02", "2026-09-01"], sig(), { windowOpen: () => true, pauseMs: 0, now: () => NOW });
    let r = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    assert.equal(r.complete, false, "09-01、09-02 还会再试");
    assert.match(r.series[0]!.note, /9 月 3 日以前的数据已经取不到了/, "开头那段写明从哪天起有数");
    for (let i = 1; i < MAX_ATTEMPTS; i++) await backfillDays(ctx, daysToBackfill(ctx, K, "2026-10-10"), sig(), { windowOpen: () => true, pauseMs: 0, now: () => NOW });
    const st = loadHistoryBackfillState(ctx.dataRoot);
    assert.deepEqual(Object.keys(st.unavailable).sort(), ["2026-09-01", "2026-09-02"]);
    assert.match(st.unavailable["2026-09-01"]!, /没有通达信盘后包/);
    assert.equal(backfillPending(st, "2026-09-01"), false);
    assert.deepEqual(daysToBackfill(ctx, K, "2026-10-10"), [], "补不回来的不再试");
    r = await shortlineHistory(ctx, { date: "2026-10-09", days: "6" }, sig(), NOW);
    assert.equal(r.complete, true);
    // 范围以外的日子从来不在补数计划里:照旧算补不回来
    assert.equal(backfillPending({ from: "2026-09-03", attempts: {}, unavailable: {} }, "2026-09-01"), false);
    assert.equal(backfillPending({ attempts: {}, unavailable: {} }, "2026-09-01"), false, "补数任务没跑过:不挡");
  } finally { cleanup(ctx); }
});

test("推一轮:复盘补数还没备齐时先让它;否则补一批,记下覆盖范围", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ klines: K, daily: { "2026-09-14": day(50), "2026-10-09": day(60) }, tdx: Object.fromEntries(OLD.map((d) => [d, day(30)])) });
    const base = { fetch: undefined, now: () => NOW, window: K, windowOpen: () => true, pauseMs: 0 };
    // 复盘补数近 20 天还没备齐(数据仓是空的)→ 不补
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"] });
    assert.deepEqual(callsOf(ctx, BACKFILL_ENDPOINT), []);
    // 复盘补数今天已经试满(prepare.json 记着)→ 轮到这里
    fs.mkdirSync(path.join(ctx.dataRoot, "review-archive"), { recursive: true });
    fs.writeFileSync(path.join(ctx.dataRoot, "review-archive", "prepare.json"), JSON.stringify({ attempts: { "2026-10-09": { on: "2026-10-10", n: 3 } } }));
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"] });
    assert.deepEqual(callsOf(ctx, BACKFILL_ENDPOINT).sort(), OLD.slice(1), "一批 5 天,新的在前:保留期里的两天先问东财、有了就不推算");
    assert.deepEqual(callsOf(ctx, "cn_shortline_daily").sort(), NEW);
    // 之前定稿进仓的情绪历史(按「补不回来」算齐、带着缺口)
    const stale = path.join(ctx.dataRoot, "review-archive", "2026-10-09", "shortline_history-0123456789abcdef.json");
    fs.mkdirSync(path.dirname(stale), { recursive: true }); fs.writeFileSync(stale, "{}");
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"] });
    assert.deepEqual(callsOf(ctx, BACKFILL_ENDPOINT).sort(), OLD, "下一批接着补");
    assert.ok(fs.existsSync(stale), "还在补:旧仓先留着照常给页面");
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"] });
    assert.equal(fs.existsSync(stale), false, "第一轮补完清一次,复盘补数按补上的数重算");
    assert.equal(loadHistoryBackfillState(ctx.dataRoot).archive_refreshed, 1);
    fs.writeFileSync(stale, "{}");
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"] });
    assert.ok(fs.existsSync(stale), "只清这一次");
    assert.equal(loadHistoryBackfillState(ctx.dataRoot).from, "2026-09-01");
    // 交易时段一律不补
    fs.rmSync(path.join(ctx.dataRoot, "snapshots"), { recursive: true, force: true }); resetSnapshotMemory();
    const n = ctx.calls().length;
    await historyBackfillOnce(ctx, sig(), { ...base, tradingDates: ["2026-10-09"], windowOpen: () => false });
    assert.equal(ctx.calls().length, n);
  } finally { cleanup(ctx); }
});

test("子进程里补一批:做完退出,补上的存成快照、状态记下", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ klines: K, daily: {}, tdx: { "2026-09-03": day(32) } });
    assert.equal(await backfillInChild(ctx, ["2026-09-03", "2026-09-02"], sig()), true);
    resetSnapshotMemory();
    const st = loadHistoryBackfillState(ctx.dataRoot);
    // 子进程按真实时钟看窗口:交易时段、收盘到盘后包发布前什么都不做
    if (historyBackfillWindowOpen(clockOf(new Date()).hm)) {
      assert.ok(readSnapshot(ctx.dataRoot, snapshotKey(BACKFILL_ENDPOINT, "", { date: "2026-09-03" })));
      assert.equal(st.attempts["2026-09-02"], 1);
      assert.equal(st.attempts["2026-09-03"], undefined);
    } else {
      assert.equal(readSnapshot(ctx.dataRoot, snapshotKey(BACKFILL_ENDPOINT, "", { date: "2026-09-03" })), null);
      assert.deepEqual(st.attempts, {});
    }
    assert.equal(await backfillInChild(ctx, ["bad"], sig()), false, "参数不对:子进程拒绝");
  } finally { cleanup(ctx); }
});

test("复盘补数每天先试一次,之后就让推算补数轮流上:不再两边互相等", async () => {
  const { reviewPrepareBusy } = await import("../src/finance/shortline/history_backfill.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-prepare-busy-"));
  try {
    const ctx = { dataRoot: root, repoRoot: root, python: "python3", node: process.execPath } as ServiceContext;
    const now = new Date("2026-12-09T14:00:00Z");   // 北京时间 22:00
    const dates = ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"];
    assert.equal(reviewPrepareBusy(ctx, dates, now), true, "还有一次都没试过的日子:先让复盘补数");
    const attempts = Object.fromEntries(dates.map((d) => [d, { on: "2026-12-09", n: 1 }]));
    fs.mkdirSync(path.join(root, "review-archive"), { recursive: true });
    fs.writeFileSync(path.join(root, "review-archive", "prepare.json"), JSON.stringify({ attempts }));
    assert.equal(reviewPrepareBusy(ctx, dates, now), false, "每天都试过一次了:轮到推算补数");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
