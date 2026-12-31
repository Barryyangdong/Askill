/**
 * 复盘多日块的逐日读数(shortline/day_inputs.ts):往日读存档和原来逐日取快照逐字段一致;今天的常备一轮里同一份取数只取一次;
 * 定稿前今天的输入没变就不重算。全程不联网(假取数器读 cfg.json)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { snapshotFileOf, type ServiceContext } from "../src/service.ts";
import { resetSnapshotMemory, servingStale, snapshotKey, writeSnapshot } from "../src/snapshot.ts";
import { readTodayFile, TODAY_VERSION } from "../src/finance/review_today.ts";
import { TRACED_VIEWS, warmTodayRound } from "../src/finance/review_today_warm.ts";
import { inTodayRound, probesHold, rowsFile, settledRow, traceBlock } from "../src/finance/shortline/day_inputs.ts";
import { BACKFILL_ENDPOINT, shortlineHistory, shortlineLimitTrend } from "../src/finance/shortline/history.ts";
import { rowsOf, shortlineSamples } from "../src/finance/shortline/samples.ts";
import { LABELS_VERSION, reviewDragon, reviewDragonTrend } from "../src/finance/shortline/dragon_review.ts";
import { stockShortline } from "../src/finance/shortline/stock_dossier.ts";
import { refreshing } from "../src/finance/shortline/stale_refresh.ts";
import { reviewTiers } from "../src/finance/review_tiers.ts";
import { newsReview } from "../src/finance/news/review.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { readArchive } from "../src/finance/review_archive.ts";
import { structureMarket } from "../src/finance/shortline/structure.ts";
import { verifyMarket } from "../src/finance/shortline/verification.ts";
import { shortlineWeekly } from "../src/finance/shortline/weekly.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const signal = new AbortController().signal;

const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'sym':sym,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
n=os.getpid()
def done(env,code=0): print(json.dumps(env)); sys.exit(code)
d=args.get('date','')
un=d in cfg.get('unsettled',[])
def fin(evs):
  if un: done({'status':'partial','extra':{'degraded':'这一天还没收盘：本次结果不缓存','settled':False},'evidence':evs},2)
  done({'status':'ok','extra':{'settled':True},'evidence':evs})
if d in cfg.get('fail',[]): done({'status':'failed','reason':'%s 东财池为空'%d,'evidence':[]},3)
if ep=='tx_kline':
  if sym=='sh000002': rows=[[x,1000] for x in cfg.get('klines',[])]
  else: rows=[r for r in cfg.get('stocks',{}).get(sym,[]) if args.get('start','')<=r[0]<=args.get('end','9999')]
  if not rows: done({'status':'failed','reason':'腾讯 K 线返回 0 根','evidence':[]})
  ref='raw/extracted_tencent_tencent_kline_%s_%d.json'%(sym,n)
  json.dump({'rows':[{'date':x,'open':1,'high':1,'low':1,'close':c,'volume':1} for x,c in rows]},open(os.path.join(out,ref),'w'))
  done({'status':'ok','evidence':[{'field':'kline_points','value':len(rows),'raw_ref':ref}]})
if ep=='cn_shortline_daily':
  v=cfg.get('daily',{}).get(d)
  if v is None: done({'status':'failed','reason':'东财池为空','evidence':[]},3)
  fin([{'field':k,'value':x,'raw_ref':'raw/x.json',**({'record_key':'1进2'} if k=='promotion_rate' else {})} for k,x in v.items()])
if ep=='cn_shortline_settled':
  rs=cfg.get('settled',{}).get(d)
  if rs is None: done({'status':'failed','reason':'东财昨日涨停池没取到','evidence':[]},3)
  evs=[{'field':'settled_sample','value':len(rs),'raw_ref':'raw/x.json'}]
  for r in rs:
    for f in ('name','ret','prev_boards','seal_time','sector'):
      if r.get(f) not in (None,''): evs.append({'field':'settled_'+f,'value':r[f],'record_key':r['code'],'raw_ref':'raw/x.json'})
    if r.get('limit_up') is not None: evs.append({'field':'settled_limit_up','value':'是' if r['limit_up'] else '否','record_key':r['code'],'raw_ref':'raw/x.json'})
  fin(evs)
if ep=='cn_shortline_structure':
  s=cfg.get('structure',{}).get(d)
  if s is None: done({'status':'failed','reason':'东财涨停池为空','evidence':[]},3)
  evs=[{'field':k,'value':x,'raw_ref':'raw/x.json'} for k,x in s.get('values',{}).items()]
  evs+=[{'field':'raw_fields','value':f,'record_key':k,'raw_ref':'raw/x.json'} for k,f in s.get('fields',{}).items()]
  evs.append({'field':'structure_leader_total','value':len(s.get('leaders',[])),'raw_ref':'raw/x.json'})
  for l in s.get('leaders',[]):
    for f in ('name','boards','sector','first_seal'):
      if l.get(f) not in (None,''): evs.append({'field':'leader_'+f,'value':l[f],'record_key':l['code'],'raw_ref':'raw/x.json'})
  fin(evs)
if ep=='cn_review_dragon':
  dd=args.get('day','')
  v=cfg.get('dragon',{}).get(dd)
  if v is None: done({'status':'failed','reason':'龙虎榜没取到','evidence':[]},3)
  st=v.get('status','ok')
  done({'status':st,'extra':{'date':dd,'rows':v['rows'],'gaps':v.get('gaps',[]),'seat_labels_version':v.get('labels',4),**({'via':v['via']} if v.get('via') else {}),**({'seats_missing':True} if v.get('seats_missing') else {})},'evidence':[{'field':'dragon_tiger_market_stocks','value':len(v['rows'])}]},0 if st=='ok' else 2)
def raw(name,doc):
  ref='raw/%s_%d.json'%(name,n)
  json.dump(doc,open(os.path.join(out,ref),'w'),ensure_ascii=False)
  return ref
if ep=='em_zt_pool':
  pool=cfg.get('pools',{}).get(d)
  ref=raw('em_zt_pool',{'data':None if pool is None else {'pool':pool}})
  done({'status':'ok','evidence':[{'field':'zt_count','value':len(pool or []),'raw_ref':ref}]})
if ep=='cn_shortline_board_ladder':
  pool=cfg.get('pools',{}).get(d.replace('-',''))
  if pool is None: done({'status':'failed','reason':'涨停池没取到','evidence':[]},3)
  why={r['code']:r['reason'].split('+') for r in cfg.get('reasons',{}).get(d,[])}
  st=[{'code':p['c'],'name':p['n'],'boards':1,'label':'首板','first_seal':'093000','broken_times':0,'tags':why.get(p['c'],[])} for p in pool]
  done({'status':'ok','extra':{'result':{'date':d,'ladder':{'available':True,'prev_available':True,'reason_available':True,'reason_missing':[],'total_limit_up':len(st),'levels':[{'boards':1,'stocks':st,'fell':[]}]}}},'evidence':[{'field':'ladder_total','value':len(st),'raw_ref':raw('board_ladder',{'pool':[p['c'] for p in pool]})}]})
if ep=='ths_hot_reason':
  ref=raw('ths_hot_reason',{'data':cfg.get('reasons',{}).get(d,[])})
  done({'status':'ok','evidence':[{'field':'hot_count','value':1,'raw_ref':ref}]})
done({'status':'failed','reason':'unknown','evidence':[]},3)
`;

type Call = { ep: string; sym: string; args: { date?: string } };
/** 同一份数据目录、两套注册表:old 去掉了四个端点的定稿时刻(往日读存档认不出定稿快照,每天照原来那样取快照) */
function fakeRepo(dataRoot: string, settles: boolean): ServiceContext & { calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  const reg = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: { id: string; cache_settles_at?: string }[] };
  if (!settles) for (const ep of reg.endpoints) if (["cn_shortline_daily", "cn_shortline_settled", "cn_shortline_structure", "cn_review_dragon"].includes(ep.id)) delete ep.cache_settles_at;
  fs.writeFileSync(path.join(repo, "datasources", "registry.json"), JSON.stringify(reg));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call); } catch { return []; } },
  };
}
const setCfg = (ctxs: ServiceContext[], c: unknown) => { for (const x of ctxs) fs.writeFileSync(path.join(x.repoRoot, "cfg.json"), JSON.stringify(c)); };
const cleanup = (...ctxs: ServiceContext[]) => { for (const x of ctxs) fs.rmSync(x.repoRoot, { recursive: true, force: true }); };

// 9 月 8 日起 18 个交易日;9 月 11 日以前的三天超过东财保留期(今天是 10 月 9 日),当时也没存过
const OLD = ["2026-09-08", "2026-09-09", "2026-09-10"];
const K = [...OLD, "2026-09-14", "2026-09-15", "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25",
  "2026-09-28", "2026-09-29", "2026-09-30", "2026-10-08", "2026-10-09"];
const TODAY = "2026-10-09";
/** 北京时间 16:30:今天的涨停池还没定稿 */
const NOW = new Date("2026-10-09T16:30:00+08:00");
const inRetention = K.filter((d) => !OLD.includes(d));
const daily = (i: number) => ({ limit_up_count: 40 + i, ladder_highest: 2 + (i % 4), broken_rate: 0.1 + (i % 5) / 50, money_effect_median_ret: (i % 7) - 3, loss_deep5_count: 5 + i, promotion_rate: 0.2 + (i % 3) / 10 });
const sample = (i: number) => [
  { code: "000001", name: "A", ret: (i % 5) - 2, prev_boards: 1, seal_time: "093000", sector: "电力", limit_up: i % 2 === 0 },
  { code: "000002", name: "B", ret: 3 - (i % 4), prev_boards: 1, seal_time: "145000", sector: "芯片", limit_up: false },
  { code: "000003", name: "C", ret: i % 3, prev_boards: 2, seal_time: "100000", sector: "电力" },
];
const structure = (i: number) => ({ values: { limit_up_count: 40 + i, structure_share_20cm: 0.2 + (i % 3) / 20, structure_share_10cm: 0.7, structure_share_bj: 0.05 },
  fields: { zt: i < 12 ? "代码,名称,封板时间" : "代码,名称,封板时间,所属行业" },
  leaders: [{ code: `00000${i % 3 + 1}`, name: `龙${i}`, boards: 2 + (i % 3), sector: "电力", first_seal: "093000" }] });
function cfgOf(todayLimitUp = 80) {
  const day = Object.fromEntries(inRetention.map((d, i) => [d, daily(i)]));
  day[TODAY] = { ...daily(99), limit_up_count: todayLimitUp };
  delete day["2026-09-22"]; delete day["2026-09-24"];
  const settled = Object.fromEntries(inRetention.map((d, i) => [d, sample(i)]));
  delete settled["2026-09-16"];
  const struct = Object.fromEntries(inRetention.map((d, i) => [d, structure(i)]));
  delete struct["2026-09-17"];
  return { klines: K, unsettled: [TODAY], daily: day, settled, structure: struct, stocks: Object.fromEntries(["000001", "000002", "000003"].map((c, j) => [c, K.map((d, i) => [d, 10 + i + j])])) };
}
/** 9 月 22 日东财没给,后台补数用盘后包推算过 */
function writeEstimate(ctx: ServiceContext) {
  writeSnapshot(ctx.dataRoot, snapshotKey(BACKFILL_ENDPOINT, "", { date: "2026-09-22" }), { endpoint: BACKFILL_ENDPOINT, symbol: "" },
    { envelope: { status: "ok", extra: { settled: true }, evidence: Object.entries(daily(50)).map(([field, value]) => ({ field, value, ...(field === "promotion_rate" ? { record_key: "1进2" } : {}) })) }, exit_code: 0, out_dir: "", duration_ms: 0, stderr_tail: "", cached: false, fetched_at: "" },
    () => true);
}

/** 一块接一块算(「没取到」的记录按先后写,并发时谁先写不定;比对要从同一份记录出发) */
async function blocks(ctx: ServiceContext): Promise<unknown[]> {
  const runs = [
    () => shortlineHistory(ctx, { date: TODAY, days: "5" }, signal, NOW),
    () => shortlineHistory(ctx, { date: TODAY, days: "20" }, signal, NOW),
    () => shortlineSamples(ctx, { date: TODAY, days: "10" }, signal, NOW),
    () => shortlineSamples(ctx, { date: TODAY, days: "20" }, signal, NOW),
    () => structureMarket(ctx, { date: TODAY }, signal, NOW),
    () => shortlineWeekly(ctx, { date: TODAY }, signal, NOW),
    () => verifyMarket(ctx, { date: TODAY }, signal, NOW),
  ];
  const out: unknown[] = [];
  for (const r of runs) out.push(await r());
  return out;
}
const missFile = (dataRoot: string) => path.join(dataRoot, "shortline", "source-miss.json");
const readMissFile = (dataRoot: string) => { try { return fs.readFileSync(missFile(dataRoot), "utf8"); } catch { return null; } };
const restoreMissFile = (dataRoot: string, v: string | null) => { if (v === null) fs.rmSync(missFile(dataRoot), { force: true }); else fs.writeFileSync(missFile(dataRoot), v); };
/** 今天那天每次现取(没定稿不进快照),取到的时刻次次不同:比之前抹掉,别的一个字段都不抹 */
const liveFree = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) && v.cached === false && typeof v.fetched_at === "string" ? { ...v, fetched_at: "<现取>" } : v)));

test("往日读存档:和原来逐日经 fetchPastDay 读快照算出的逐字段一致(今天没定稿、往日有缺、有推算补的、有超过保留期的)", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const old = fakeRepo(dataRoot, false), neu = fakeRepo(dataRoot, true);
  try {
    setCfg([old, neu], cfgOf());
    writeEstimate(old);
    await blocks(old);                       // 第一次:往日取到的进快照
    // 三次比对都从同一份「没取到」记录出发(那份记录按时间决定某天还问不问,和往日怎么读无关)
    const misses = readMissFile(dataRoot);
    const before = liveFree(await blocks(old));   // 原来的算法:每天经 fetchPastDay 读快照
    assert.equal(fs.existsSync(path.dirname(rowsFile(dataRoot, "2026-09-29", "daily"))), false, "认不出定稿快照时不存逐日行");
    restoreMissFile(dataRoot, misses);
    const first = liveFree(await blocks(neu));    // 往日读存档:从定稿快照算出一行、存下
    for (const kind of ["daily", "samples", "structure", "leaders"]) assert.ok(fs.existsSync(rowsFile(dataRoot, "2026-09-29", kind)), kind);
    assert.equal(fs.existsSync(rowsFile(dataRoot, TODAY, "daily")), false, "今天还没定稿,不存");
    assert.equal(fs.existsSync(rowsFile(dataRoot, "2026-09-22", "daily")), false, "东财没给的那天不存(推算的照原来那样读)");
    // 第三次:往日直接读存下的行。把往日的样本快照原地写坏(大小、修改时刻、inode 都不变):还能算对,说明没再解析快照
    for (const d of inRetention.filter((x) => x !== TODAY && x !== "2026-09-16")) {
      const { file } = snapshotFileOf(neu, { endpoint: "cn_shortline_settled", args: { date: d } });
      const st = fs.statSync(file);
      fs.writeFileSync(file, "x".repeat(st.size));
      fs.utimesSync(file, st.atime, st.mtime);
      // 原地写坏会让修改时刻落到毫秒以下:按存下的那一行记的来,对不上就说明这台机器的文件时间精度不够,不算失败
      const row = JSON.parse(fs.readFileSync(rowsFile(dataRoot, d, "samples"), "utf8")) as { stamp: string };
      if (`${fs.statSync(file).mtimeMs}:${st.size}:${st.ino}` !== row.stamp) fs.writeFileSync(rowsFile(dataRoot, d, "samples"), JSON.stringify({ ...row, stamp: `${fs.statSync(file).mtimeMs}:${st.size}:${st.ino}` }));
    }
    restoreMissFile(dataRoot, misses);
    const second = liveFree(await blocks(neu));
    const names = ["情绪历史 5 天", "情绪历史 20 天", "涨停样本 10 天", "涨停样本 20 天", "结构变化", "近 5 天", "明日验证全市场序列"];
    (before as unknown[]).forEach((b, i) => {
      assert.deepEqual((first as unknown[])[i], b, `${names[i]}:第一次读存档`);
      assert.deepEqual((second as unknown[])[i], b, `${names[i]}:读存下的行`);
    });
    // 覆盖到了要比的几种日子
    const h20 = (before as [unknown, { series: { date: string; status: string; origin?: string; note: string; cached: boolean }[] }])[1];
    assert.equal(h20.series.find((s) => s.date === "2026-09-22")?.origin, "tdx");
    assert.equal(h20.series.find((s) => s.date === "2026-09-24")?.status, "missing");
    assert.equal(h20.series.find((s) => s.date === TODAY)?.status, "partial");
    assert.ok(h20.series.filter((s) => OLD.includes(s.date)).every((s) => s.status === "missing" && /已经取不到了/.test(s.note)));
    const s20 = (before as unknown[])[3] as { missing_days: string[]; unsettled_days: string[] };
    assert.deepEqual([s20.missing_days.includes("2026-09-16"), s20.unsettled_days], [true, [TODAY]]);
  } finally { cleanup(old, neu); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("往日读存档:快照换过(有人刷新了那天)就按新快照重算那一行;算法源文件改了旧行不认", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  try {
    setCfg([ctx], cfgOf());
    await blocks(ctx);
    const day = "2026-09-29";
    const derive = (r: { envelope: unknown }) => rowsOf(r.envelope).map((x) => x.ret);
    const src = new URL("../src/finance/shortline/samples.ts", import.meta.url).href;
    const a = settledRow(ctx, "cn_shortline_settled", day, "probe-a", derive, src);
    assert.ok(a && a.length === 3);
    // 那天刷新了:新快照(不同的明细)
    const key = snapshotKey("cn_shortline_settled", "", { date: day });
    writeSnapshot(dataRoot, key, { endpoint: "cn_shortline_settled", symbol: "" },
      { envelope: { status: "ok", extra: { settled: true }, evidence: [{ field: "settled_ret", record_key: "000009", value: 7 }] }, exit_code: 0, out_dir: "", duration_ms: 0, stderr_tail: "", cached: false, fetched_at: "" }, () => true);
    assert.deepEqual(settledRow(ctx, "cn_shortline_settled", day, "probe-a", derive, src), [7]);
    // 换一个源文件当版本:存下的那行不认,重算
    const stored = JSON.parse(fs.readFileSync(rowsFile(dataRoot, day, "probe-a"), "utf8")) as { v: string; value: unknown };
    fs.writeFileSync(rowsFile(dataRoot, day, "probe-a"), JSON.stringify({ ...stored, value: ["旧的"] }));
    assert.deepEqual(settledRow(ctx, "cn_shortline_settled", day, "probe-a", derive, src), ["旧的"], "同一版本、同一份快照:直接读存下的");
    assert.deepEqual(settledRow(ctx, "cn_shortline_settled", day, "probe-a", derive, new URL("../src/finance/shortline/history.ts", import.meta.url).href), [7]);
    // 没定稿的(今天)、没有快照的:不给,调用方照原来那样取
    assert.equal(settledRow(ctx, "cn_shortline_settled", TODAY, "probe-a", derive, src), undefined);
    assert.equal(settledRow(ctx, "cn_shortline_settled", "2026-09-16", "probe-a", derive, src), undefined);
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("今天的常备一轮:同一份今天的取数只取一次(原来每块各取一遍)", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  try {
    setCfg([ctx], cfgOf());
    await blocks(ctx);
    const todayCalls = (ep: string) => ctx.calls().filter((c) => c.ep === ep && c.args.date === TODAY).length;
    const n0 = todayCalls("cn_shortline_daily");
    await blocks(ctx);
    assert.equal(todayCalls("cn_shortline_daily") - n0, 6, "不在一轮里:用到今天情绪读数的 6 块各取一遍");
    const n1 = todayCalls("cn_shortline_daily"), s1 = todayCalls("cn_shortline_settled"), t1 = todayCalls("cn_shortline_structure");
    await inTodayRound(TODAY, () => blocks(ctx));
    assert.deepEqual([todayCalls("cn_shortline_daily") - n1, todayCalls("cn_shortline_settled") - s1, todayCalls("cn_shortline_structure") - t1], [1, 1, 1]);
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("定稿前今天的输入没变就不重算:往日看文件动没动、今天比内容;今天变了只重算用到它的块;到了定稿时刻照常算", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  let clock = NOW;
  const ran: string[] = [];
  const raw: Record<string, (c: ServiceContext, q: Record<string, string>) => Promise<unknown>> = {
    shortline_history: (c, q) => shortlineHistory(c, q, signal, clock),
    shortline_samples: (c, q) => shortlineSamples(c, q, signal, clock),
    shortline_structure_market: (c, q) => structureMarket(c, q, signal, clock),
    shortline_weekly: (c, q) => shortlineWeekly(c, q, signal, clock),
    shortline_verify_market: (c, q) => verifyMarket(c, q, signal, clock),
  };
  const deps = {
    now: () => clock,
    page: (async () => ({ blocks: [] })) as never,
    fetch: (async () => ({})) as never,
    view: (async (c: ServiceContext, id: string, q: Record<string, string>) => {
      ran.push(`${id}${q.days ? `(${q.days})` : ""}`);
      return raw[id] ? raw[id]!(c, q) : { date: q.date, id };
    }) as never,
  };
  const ranOf = (id: string) => ran.filter((x) => x.startsWith(id)).length;
  try {
    setCfg([ctx], cfgOf());
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.equal(ranOf("shortline_history"), 4);
    const first = readTodayFile(ctx, "shortline_history", { date: TODAY, days: "20" });
    assert.ok(first && first.version === TODAY_VERSION && Array.isArray(first.probes) && first.probes.length > 0);
    // 第二轮:什么都没变 → 五块一个都不重算;常备区那份续上时间,内容不变
    ran.length = 0;
    clock = new Date(NOW.getTime() + 60_000);
    const dailyCalls0 = ctx.calls().filter((c) => c.ep === "cn_shortline_daily" && c.args.date === TODAY).length;
    await warmTodayRound(ctx, TODAY, signal, deps);
    for (const id of Object.keys(raw)) assert.equal(ranOf(id), 0, id);
    assert.ok(ran.includes("review_dragon") && ran.includes("review_sentiment_rhythm"), "核对范围里没记下输入的(这里是替身)照常算");
    const again = readTodayFile(ctx, "shortline_history", { date: TODAY, days: "20" });
    assert.equal(again?.at, clock.getTime());
    assert.deepEqual(again?.result, first.result);
    assert.equal(ctx.calls().filter((c) => c.ep === "cn_shortline_daily" && c.args.date === TODAY).length - dailyCalls0, 1, "核对时今天的情绪读数取一次,各块共用");
    // 第三轮:今天的涨停家数变了 → 用到情绪读数的重算(情绪历史、样本、近 5 天、明日验证),结构变化不重算
    ran.length = 0;
    clock = new Date(NOW.getTime() + 120_000);
    setCfg([ctx], cfgOf(95));
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.deepEqual([ranOf("shortline_history"), ranOf("shortline_samples"), ranOf("shortline_weekly"), ranOf("shortline_verify_market"), ranOf("shortline_structure_market")], [4, 4, 1, 1, 0]);
    const h = readTodayFile(ctx, "shortline_history", { date: TODAY, days: "20" })?.result as { series: { date: string; values: { limit_up: number } }[] };
    assert.equal(h.series.at(-1)?.values.limit_up, 95);
    // 第四轮:往日某天的样本快照换了(有人刷新了那天)→ 只有样本重算
    ran.length = 0;
    clock = new Date(NOW.getTime() + 180_000);
    writeSnapshot(dataRoot, snapshotKey("cn_shortline_settled", "", { date: "2026-09-29" }), { endpoint: "cn_shortline_settled", symbol: "" },
      { envelope: { status: "ok", extra: { settled: true }, evidence: [{ field: "settled_ret", record_key: "000009", value: 7 }] }, exit_code: 0, out_dir: "", duration_ms: 0, stderr_tail: "", cached: false, fetched_at: "" }, () => true);
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.deepEqual([ranOf("shortline_history"), ranOf("shortline_samples"), ranOf("shortline_weekly"), ranOf("shortline_verify_market"), ranOf("shortline_structure_market")], [0, 4, 0, 0, 0]);
    // 到了定稿时刻(17:00):照常每块都算(齐不齐、进不进仓按原来的规矩)
    ran.length = 0;
    clock = new Date("2026-10-09T17:05:00+08:00");
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.equal(ranOf("shortline_history"), 4);
    assert.ok([...TRACED_VIEWS].includes("shortline_history"));
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("按时刻分支的也记下:收盘后几分钟以前今天的涨跌停数不取,过了那个时刻就不算没变", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  try {
    setCfg([ctx], cfgOf());
    const at = new Date("2026-10-09T15:03:00+08:00");
    const { value, probes } = await inTodayRound(TODAY, () => traceBlock(() => shortlineLimitTrend(ctx, { date: TODAY }, signal, at)));
    assert.deepEqual((value as { series: { date: string; up: unknown }[] }).series.at(-1), { date: TODAY, up: null, down: null });
    assert.ok(probes.some((p) => p.k === "clock" && p.hm === "15:05" && p.before));
    assert.equal(await inTodayRound(TODAY, () => probesHold(ctx, probes, "15:04", signal)), true);
    assert.equal(await inTodayRound(TODAY, () => probesHold(ctx, probes, "15:06", signal)), false);
    assert.equal(await probesHold(ctx, [], "15:04", signal), false, "没记下输入的一律算变了");
    assert.equal(await probesHold(ctx, [{ k: "nope" }], "15:04", signal), false);
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

// ── 龙虎榜:往日读存档逐字段一致;半张榜照样写缺口;定稿(18:30)以前输入没变不重算,18:30 起照常每轮算 ──
const amt = (net: number | null) => ({ buy: null, sell: null, net, turnover: net === null ? null : Math.abs(net) * 3 });
const noSeats = { buy: 0, sell: 0, net: 0, turnover: 0, seats: [] };
const drow = (symbol: string, board: string, net: number | null, seats: string[], span = 1) => ({ symbol, name: `股${symbol}`, board, pct: 10, span, seat_complete: true, seat_state: "ok",
  total: amt(net), hot: { ...amt(net), seats: seats.map((n) => ({ name: n, seat: `${n}营业部`, ...amt(net) })) }, institution: { ...amt(null), seats: [] },
  northbound: noSeats, quant: noSeats, retail: noSeats, other: noSeats });
function dragonCfg(todayBoth = false) {
  const days: Record<string, unknown> = {};
  inRetention.forEach((d, i) => {
    days[d] = { rows: [drow("600001", "SH", 100 + i, ["甲", i % 2 ? "乙" : "丙"]), drow("000001", "SZ", -50 + i, ["乙"], i % 3 === 0 ? 3 : 1), drow("300001", "SZ", i % 4 ? 20 : null, ["丙"])] };
  });
  delete days["2026-09-15"];                                                                                  // 没取到
  days["2026-09-23"] = { ...(days["2026-09-23"] as object), labels: 1 };                                      // 旧标签:每次按新标签重取
  days["2026-09-25"] = { status: "partial", rows: [drow("000002", "SZ", 30, ["甲"])], gaps: ["2026-09-25 上交所龙虎榜还没公布"] };  // 往日半张榜
  days[TODAY] = todayBoth ? { rows: [drow("600009", "SH", 80, ["甲"]), drow("000009", "SZ", 60, ["乙"])] }
    : { status: "partial", rows: [drow("000009", "SZ", 60, ["乙"])], gaps: [`${TODAY} 上交所龙虎榜还没公布`] };
  return { ...cfgOf(), dragon: days };
}
async function dragonBlocks(ctx: ServiceContext): Promise<unknown[]> {
  return [
    await reviewDragon(ctx, { date: TODAY }, signal),
    await reviewDragonTrend(ctx, { date: TODAY }, signal),
    await reviewDragon(ctx, { date: "2026-09-29" }, signal),
    await reviewDragon(ctx, { date: "2026-09-25" }, signal),
  ];
}

test("龙虎榜往日读存档:和原来逐日取快照算出的逐字段一致(今天半张榜、往日半张榜、没取到的、旧标签的)", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const old = fakeRepo(dataRoot, false), neu = fakeRepo(dataRoot, true);
  try {
    setCfg([old, neu], dragonCfg());
    await dragonBlocks(old);
    const before = await dragonBlocks(old);
    const first = await dragonBlocks(neu);
    assert.ok(fs.existsSync(rowsFile(dataRoot, "2026-09-29", "dragon")));
    for (const d of [TODAY, "2026-09-25", "2026-09-15"]) assert.equal(fs.existsSync(rowsFile(dataRoot, d, "dragon")), false, `${d} 没有定稿的那份,不存`);
    const v1 = JSON.parse(fs.readFileSync(rowsFile(dataRoot, "2026-09-23", "dragon"), "utf8")) as { value: unknown };
    assert.equal(v1.value, null, "旧标签那天存成「不能直接用」,照原来那样重取");
    // 往日定稿的龙虎榜快照原地写坏(大小、修改时刻、inode 不变):还能算对,说明读的是存下的那一天
    const { file } = snapshotFileOf(neu, { endpoint: "cn_review_dragon", args: { day: "2026-09-29" } });
    const st = fs.statSync(file);
    fs.writeFileSync(file, "x".repeat(st.size));
    fs.utimesSync(file, st.atime, st.mtime);
    const row = JSON.parse(fs.readFileSync(rowsFile(dataRoot, "2026-09-29", "dragon"), "utf8")) as { stamp: string };
    const now = `${fs.statSync(file).mtimeMs}:${st.size}:${st.ino}`;
    if (now !== row.stamp) fs.writeFileSync(rowsFile(dataRoot, "2026-09-29", "dragon"), JSON.stringify({ ...row, stamp: now }));
    resetSnapshotMemory();
    const second = await dragonBlocks(neu);
    const names = ["今天详榜", "15 日趋势", "往日详榜", "往日半张榜"];
    before.forEach((b, i) => {
      assert.deepEqual(first[i], b, `${names[i]}:第一次读存档`);
      assert.deepEqual(second[i], b, `${names[i]}:读存下的那一天`);
    });
    const today = before[0] as { gaps: string[]; rows: unknown[] };
    assert.deepEqual(today.gaps, [`${TODAY} 上交所龙虎榜还没公布`], "半张榜照样写明缺口");
    const trend = before[1] as { gaps: string[]; series: { date: string; uncounted: number; total: { net: number | null }; hot: { net: number | null }; northbound: { net: number | null } }[]; estimates: { path: { date: string; status: string }[] }[] };
    assert.deepEqual([trend.series.length, trend.series.filter((x) => x.hot.net !== null).length > 5, trend.estimates.length > 0], [15, true, true]);
    // 旧分类的那天:总榜照算,按席位分的几项不算(旧的「游资」里混着量化和拉萨),席位路径也不用那天的旧标签
    const stale = trend.series.find((x) => x.date === "2026-09-23")!;
    assert.deepEqual([stale.total.net !== null, stale.hot.net, stale.northbound.net, stale.uncounted], [true, null, null, 0]);
    assert.ok(trend.estimates.every((e) => e.path.find((d) => d.date === "2026-09-23")!.status === "未采集"));
    assert.ok(trend.gaps.includes("2026-09-15 暂未核验龙虎榜披露") && trend.gaps.includes("2026-09-23 的席位还没按现在的对照表重新取到，这一天只有总榜。") && trend.gaps.includes(`${TODAY} 上交所龙虎榜还没公布`));
  } finally { cleanup(old, neu); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("龙虎榜:席位不能用的那天(旧对照表分的、席位表没取全的),页面在等就先给总榜、后台补席位,补好了再要一次就有;补不到的不叫页面一直来问,个股档案也不当定稿存", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  type Page = { stale_labels?: true; seats_missing?: true; rows: { total: { net: number }; hot: { net: number | null; seats: unknown[] } }[] };
  const open = (date: string) => servingStale(() => reviewDragon(ctx, { date }, signal) as Promise<Page>);
  const brief = ({ value, stale }: { value: Page; stale: boolean }) => [stale, value.stale_labels ?? false, value.rows[0]!.total.net, value.rows[0]!.hot.seats.length];
  const filled = (date: string) => refreshing(`dragon-seats|${dataRoot}|${date}`);
  const asked = () => ctx.calls().filter((c) => c.ep === "cn_review_dragon").length;
  const good = "2026-09-29", bad = "2026-09-24", half = "2026-09-25", END = TODAY;
  /** 取数层两张席位表缺一张就都不用:行里没有席位 */
  const missing = (i: number) => ({ status: "partial", seats_missing: true, gaps: ["买入席位表暂未取得"], rows: [{ ...drow("600001", "SH", 100 + i, []), seat_complete: false, seat_state: "none", hot: { ...amt(null), seats: [] } }] });
  const serve = (over: (day: string, i: number) => object | null) => setCfg([ctx], { ...cfgOf(), dragon: Object.fromEntries(inRetention.flatMap((d, i) => {
    const o = over(d, i);
    return o ? [[d, { rows: [drow("600001", "SH", 100 + i, ["甲"])], ...o }]] : [];
  })) });
  try {
    serve(() => ({ labels: 1 }));
    await reviewDragonTrend(ctx, { date: END }, signal);                       // 存下的都是旧对照表分的
    serve((d, i) => (d === bad ? null : d === half ? missing(i) : {}));        // 现在按新表取得到;bad 那天取不到,half 那天席位表缺一张
    // 正看着的那天:马上给总榜,标 stale;后台换好以后就是带席位的
    const first = brief(await open(good));
    assert.deepEqual([first[0], first[1], first[3]], [true, true, 0]);
    await filled(good);
    assert.deepEqual(brief(await open(good)), [false, false, first[2], 1]);
    // 15 日趋势:十几天一起换,先给总榜
    const trend = () => servingStale(() => reviewDragonTrend(ctx, { date: END }, signal) as Promise<{ gaps: string[]; series: { date: string; total: { net: number | null }; hot: { net: number | null } }[] }>);
    const before = await trend();
    assert.equal(before.stale, true);
    assert.ok(before.value.series.every((x) => x.total.net !== null) && before.value.series.filter((x) => x.hot.net !== null).map((x) => x.date).join() === good);
    for (const x of before.value.series) await filled(x.date);
    // 取不到的那天:试过一次就不再叫页面来问,也不再去问源站;写明只有总榜
    const n = asked(), after = await trend();
    assert.deepEqual([after.stale, asked()], [false, n]);
    assert.deepEqual(after.value.series.filter((x) => x.hot.net === null).map((x) => [x.date, x.total.net !== null]), [[bad, true], [half, true]]);
    assert.ok(after.value.gaps.includes(`${bad} 的席位还没按现在的对照表重新取到，这一天只有总榜。`) && after.value.gaps.includes("买入席位表暂未取得"));
    assert.deepEqual(brief(await open(bad)).slice(0, 2), [false, true]);
    const { value: short, stale: again } = await open(half);
    assert.deepEqual([again, short.seats_missing, short.stale_labels, asked()], [false, true, undefined, n]);
    // 个股档案:只有总榜的那天照列,但不当定稿存(过半小时再取);带席位的那天存成定稿
    const dossier = await stockShortline(ctx, { symbol: "600001", date: END }, signal, new Date("2026-10-10T10:00:00+08:00"), { wait: true });
    assert.deepEqual(dossier.dragon.filter((d) => [good, half, bad].includes(d.date)).map((d) => [d.date, d.hot.length]), [[good, 1], [half, 0], [bad, 0]]);
    const kept = (d: string) => (JSON.parse(fs.readFileSync(path.join(dataRoot, "shortline", "dossier-days", `dragon-seats${LABELS_VERSION}-${d}.json`), "utf8")) as { good: boolean }).good;
    assert.deepEqual([kept(good), kept(half), kept(bad)], [true, false, false]);
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("龙虎榜:东财没取到、用交易所原文顶上的那天,来源写明用的交易所,席位缺的照样列出上榜;东财取到的照旧", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  try {
    const listed = { ...drow("600001", "SH", null, []), pct: null, seat_complete: false, amount: 274138197, reason: "非S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券" };
    setCfg([ctx], { ...cfgOf(), dragon: {
      "2026-09-29": { status: "partial", via: "exchange", rows: [listed], gaps: ["2026-09-29 东财龙虎榜没取到，用的深交所、上交所交易公开信息：只有上榜名单、原因和成交额，席位明细、买卖额和涨跌幅缺"] },
      "2026-09-30": { rows: [drow("600001", "SH", 100, ["甲"])] },
    } });
    const backup = await reviewDragon(ctx, { date: "2026-09-29" }, signal) as { source: string; via?: string; rows: { amount?: number }[]; gaps: string[]; estimates: unknown[] };
    assert.match(backup.source, /^东财没取到，用的深交所、上交所交易公开信息/);
    assert.equal(backup.via, "exchange");
    assert.equal(backup.rows[0]!.amount, 274138197);
    assert.deepEqual(backup.estimates, [], "没有席位,游资路径不凭空算");
    assert.ok(backup.gaps[0]!.includes("东财龙虎榜没取到"));
    const normal = await reviewDragon(ctx, { date: "2026-09-30" }, signal) as { source: string; via?: string };
    assert.match(normal.source, /^东方财富龙虎榜公开披露/);
    assert.equal(normal.via, undefined);
  } finally { cleanup(ctx); }
});

test("龙虎榜定稿前:今天的榜没变不重算(两块共用一次取数);榜变了重算;18:30 起照常每轮算,跳过从不写数据仓", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  let clock = new Date("2026-10-09T18:00:00+08:00");
  const ran: string[] = [];
  const deps = {
    now: () => clock,
    page: (async () => ({ blocks: [] })) as never,
    fetch: (async () => ({})) as never,
    view: (async (c: ServiceContext, id: string, q: Record<string, string>) => {
      ran.push(id);
      if (id === "review_dragon") return reviewDragon(c, q, signal);
      if (id === "review_dragon_trend") return reviewDragonTrend(c, q, signal);
      return { date: q.date, id };
    }) as never,
  };
  const dragonCalls = () => ctx.calls().filter((c) => c.ep === "cn_review_dragon" && (c.args as { day?: string }).day === TODAY).length;
  const todayFile = () => readTodayFile(ctx, "review_dragon", { date: TODAY })?.result as { gaps: string[]; rows: unknown[] } | undefined;
  try {
    setCfg([ctx], dragonCfg());
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.deepEqual(todayFile()?.gaps, [`${TODAY} 上交所龙虎榜还没公布`]);
    assert.equal(dragonCalls(), 1, "详榜和 15 日趋势共用今天的一次取数");
    // 第二轮:榜没变 → 两块都不重算
    ran.length = 0;
    clock = new Date("2026-10-09T18:02:00+08:00");
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.deepEqual(ran.filter((x) => x.startsWith("review_dragon")), []);
    assert.equal(readTodayFile(ctx, "review_dragon", { date: TODAY })?.at, clock.getTime());
    assert.equal(readArchive(ctx, "review_dragon", { date: TODAY }), undefined, "跳过只续常备区,不进数据仓");
    // 上交所的出来了(半张榜的缓存过了期):重算,缺口没了
    setCfg([ctx], dragonCfg(true));
    fs.rmSync(snapshotFileOf(ctx, { endpoint: "cn_review_dragon", args: { day: TODAY } }).file);
    resetSnapshotMemory();
    ran.length = 0;
    clock = new Date("2026-10-09T18:10:00+08:00");
    await warmTodayRound(ctx, TODAY, signal, deps);
    assert.deepEqual(ran.filter((x) => x.startsWith("review_dragon")).sort(), ["review_dragon", "review_dragon_trend"]);
    assert.deepEqual([todayFile()?.gaps, todayFile()?.rows.length], [[], 2]);
    // 18:30 定稿时刻起:输入没变也照常每轮算(齐不齐、进不进仓由数据仓按原来的规矩判)
    for (const hm of ["18:31", "18:33"]) {
      ran.length = 0;
      clock = new Date(`2026-10-09T${hm}:00+08:00`);
      await warmTodayRound(ctx, TODAY, signal, deps);
      assert.deepEqual(ran.filter((x) => x.startsWith("review_dragon")).sort(), ["review_dragon", "review_dragon_trend"], hm);
    }
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

// ── 涨停分档、收盘消息复盘:定稿前输入没变不重算 ──
const zt = (c: string, hybk: string, fbt = 93000) => ({ c, n: `股${c}`, hybk, lbc: 1, fbt });
function tiersCfg(todayPool = [zt("600001", "半导体"), zt("600002", "半导体"), zt("600003", "半导体"), zt("600004", "电力")]) {
  return { ...cfgOf(), pools: { "20261009": todayPool, "20261008": [zt("600001", "半导体"), zt("600005", "半导体")], "20260930": [zt("600006", "半导体"), zt("600007", "半导体")] },
    reasons: { [TODAY]: [{ code: "600001", reason: "芯片+存储" }, { code: "600002", reason: "芯片" }] } };
}
const dropSnap = (ctx: ServiceContext, endpoint: string, args: Record<string, unknown>) => { fs.rmSync(snapshotFileOf(ctx, { endpoint, args }).file, { force: true }); resetSnapshotMemory(); };

test("涨停分档:今天的涨停池、题材标签没变就不重算;今天的池变了、前一个交易日的池换了都重算", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  const traced = () => inTodayRound(TODAY, () => traceBlock(() => reviewTiers(ctx, { date: TODAY }, signal, NOW)));
  const holds = (probes: unknown) => inTodayRound(TODAY, () => probesHold(ctx, probes, "16:30", signal));
  try {
    setCfg([ctx], tiersCfg());
    const a = await traced();
    assert.deepEqual(a.value.groups.map((g) => [g.industry, g.tier, g.prev]), [["半导体", "mainline", [2, 2]], ["电力", "single", [0, 0]]]);
    assert.ok(a.probes.some((p) => p.k === "fetch" && p.req.endpoint === "em_zt_pool" && p.digest === "raw"));
    assert.equal(await holds(a.probes), true);
    // 今天的池变了(缓存过了期,再取是新的):明细在原始文件里,信封一样也认得出来
    setCfg([ctx], tiersCfg([zt("600001", "半导体"), zt("600002", "半导体"), zt("600004", "电力"), zt("600008", "电力")]));
    dropSnap(ctx, "em_zt_pool", { date: "20261009" });
    assert.equal(await holds(a.probes), false);
    const b = await traced();
    assert.deepEqual(b.value.groups.map((g) => [g.industry, g.tier]), [["半导体", "scattered"], ["电力", "scattered"]]);
    assert.equal(await holds(b.probes), true);
    // 前一个交易日的池重取过(快照文件换了)
    dropSnap(ctx, "em_zt_pool", { date: "20261008" });
    assert.equal(await holds(b.probes), false);
  } finally { cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("收盘消息复盘:窗口里的快讯、涨停池、题材名单没变就不重算;窗口外的新快讯不算变", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-dayin-data-"));
  const ctx = fakeRepo(dataRoot, true);
  const flash = (id: string, time: string, title: string) => ({ id, source: "财联社", also: [], time, title, content: "", url: "", important: false, src_themes: [], src_stocks: [] });
  const archive = (day: string, items: unknown[]) => {
    fs.mkdirSync(path.join(dataRoot, "news"), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, "news", `flash-${day}.json`), JSON.stringify({ schema: 1, day, updated_at: "", items }));
  };
  const traced = () => inTodayRound(TODAY, () => traceBlock(() => newsReview(ctx, { date: TODAY }, signal)));
  const holds = (probes: unknown) => inTodayRound(TODAY, () => probesHold(ctx, probes, "16:30", signal));
  try {
    setCfg([ctx], tiersCfg());
    // 日历没取到也数得准(按交易所公布的年度休市安排),照常核对输入;安排没核到的年份窗口是估的,不能当「没变」一直续着
    assert.equal(await holds((await traced()).probes), true);
    assert.equal(await holds((await inTodayRound(TODAY, () => traceBlock(() => newsReview(ctx, { date: "2009-10-09" }, signal)))).probes), false);
    rememberCalendar(dataRoot, clockOf(new Date()).day, { is_today_trading_day: true } as never, ["2026-10-08", TODAY]);
    archive("2026-10-08", [flash("a", "2026-10-08 19:00:00", "芯片产业迎来新政策")]);
    archive(TODAY, [flash("b", `${TODAY} 09:10:00`, "存储芯片价格上调")]);
    const a = await traced();
    const chip = (r: typeof a.value) => r.themes.find((t) => t.name === "芯片")?.news.map((n) => n.id);
    assert.deepEqual(chip(a.value), ["a", "b"]);
    assert.ok(a.probes.some((p) => p.k === "value" && p.name === "news_window") && a.probes.some((p) => p.k === "value" && p.name === "theme_universe_files"));
    assert.equal(await holds(a.probes), true);
    // 15:00 以后的快讯进了同一个存档文件:窗口里的没变
    archive(TODAY, [flash("b", `${TODAY} 09:10:00`, "存储芯片价格上调"), flash("c", `${TODAY} 16:00:00`, "芯片收评")]);
    assert.equal(await holds(a.probes), true);
    // 窗口里补进一条(封板之前的:有封板之前的就不用之后的)
    archive(TODAY, [flash("b", `${TODAY} 09:10:00`, "存储芯片价格上调"), flash("d", `${TODAY} 09:15:00`, "芯片设备订单"), flash("c", `${TODAY} 16:00:00`, "芯片收评")]);
    assert.equal(await holds(a.probes), false);
    const b = await traced();
    assert.deepEqual(chip(b.value), ["a", "b", "d"]);
    assert.equal(await holds(b.probes), true);
    // 当天的涨停名单变了(缓存过了期,再取是新的):题材的涨停只数跟着变,要重算
    setCfg([ctx], { ...tiersCfg(), reasons: { [TODAY]: [{ code: "600001", reason: "芯片" }, { code: "600002", reason: "芯片" }, { code: "600003", reason: "芯片" }] } });
    dropSnap(ctx, "cn_shortline_board_ladder", { date: TODAY });
    assert.equal(await holds(b.probes), false);
    const c = await traced();
    assert.deepEqual([b, c].map((x) => x.value.themes.find((t) => t.name === "芯片")?.limit_up), [2, 3]);
    assert.equal(await holds(c.probes), true);
    // 打标签用的题材名单来了新的一份
    fs.mkdirSync(path.join(dataRoot, "snapshots"), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, "snapshots", "theme_universe-2026-10-08.json"), JSON.stringify({ schema: 1, themes: [], stocks: {} }));
    assert.equal(await holds(c.probes), false);
  } finally { resetCalendarCache(); cleanup(ctx); fs.rmSync(dataRoot, { recursive: true, force: true }); }
});
