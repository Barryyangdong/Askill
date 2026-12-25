/**
 * 辩论资料包取数不撑爆内存:端点资料和短线档案取数时,另起的 Python 子进程同一时刻不超过上限(VRA_PY_SPAWN_MAX);
 * 端点没取到在预算内重试一次;有备用来源的,主来源一次没取到就换备用来源;主来源连续取不到后备用来源先上(重启后从数据根上的标记接上),取到了不算缺口。
 *
 * 取数器是假的(不联网、一次一进程):每个进程起来时在 live/ 下留一个记号、数一数同时活着几个记进 peaks.log,睡一会儿再退出。
 * 这样数到的是**真正同时活着的子进程**,不是哪个计数器自己报的数。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { closeFetchPools, debateDossier, debateFallbackPolicy, debateFetchLimits, fetchEndpoint, resetDebateFallbacks, type ServiceContext } from "../src/service.ts";
import { coordination } from "../src/coordination.ts";
import { shortlineLimits } from "../src/finance/debate_shortline.ts";
import { resetSpawnPeak, spawnLimit, spawnSlotStats, withSpawnSlot } from "../src/spawn_limit.ts";
import { detectPython } from "../src/init.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";

const fakeSource = (box: string) => String.raw`import json, os, sys, time
BOX = ${JSON.stringify(box)}
a = sys.argv
ep = a[a.index('--endpoint') + 1] if '--endpoint' in a else os.path.basename(a[0])[:-3]
live = os.path.join(BOX, 'live', str(os.getpid()))
open(live, 'w').close()
n = len(os.listdir(os.path.join(BOX, 'live')))
with open(os.path.join(BOX, 'peaks.log'), 'a') as f: f.write('%d\n' % n)
with open(os.path.join(BOX, 'calls.log'), 'a') as f: f.write(ep + '\n')
time.sleep(0.12)
os.remove(live)
fail = os.path.exists(os.path.join(BOX, 'fail_always', ep))
once = os.path.join(BOX, 'fail_once', ep)
if os.path.exists(once):
    os.remove(once); fail = True
sym = a[a.index('--symbol') + 1] if '--symbol' in a else 'MARKET'
ev = [] if fail else [{"id": "ev-%s-%s" % (ep.replace('_', ''), sym), "symbol": sym, "field": "f_" + ep, "value": 1.5, "unit": "元", "period": "2026-12-11", "source": "fake"}]
print(json.dumps({"script": ep, "symbol": sym, "status": "failed" if fail else "ok", "evidence": ev, "errors": [], "missing": [], "extra": {}}))
`;

let box = "";
let ctx: ServiceContext;
const saved = { env: { ...process.env }, limits: { ...debateFetchLimits }, deadline: shortlineLimits.deadlineMs };

before(() => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-dossier-limit-"));
  box = path.join(repo, "box");
  for (const d of ["live", "fail_once", "fail_always"]) fs.mkdirSync(path.join(box, d), { recursive: true });
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  // 通用取数器和所有老式脚本都用同一个假取数器
  const reg = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: { module?: string; function?: string }[] };
  const names = new Set(["fetch_endpoint.py", ...reg.endpoints.filter((e) => e.module === "legacy" && e.function).map((e) => e.function!)]);
  for (const n of names) fs.writeFileSync(path.join(scripts, path.basename(n)), fakeSource(box));
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  ctx = { repoRoot: repo, dataRoot, python: PY, node: process.execPath } as ServiceContext;
  process.env.VRA_PYWORKER = "off";
  process.env.VRA_PY_SPAWN_MAX = "2";
  shortlineLimits.deadlineMs = 20_000;
});

after(async () => {
  process.env = saved.env;
  Object.assign(debateFetchLimits, saved.limits);
  shortlineLimits.deadlineMs = saved.deadline;
  await closeFetchPools();
  if (box) fs.rmSync(path.dirname(box), { recursive: true, force: true });
});

const peaks = () => fs.readFileSync(path.join(box, "peaks.log"), "utf8").trim().split("\n").map(Number);
const calls = () => fs.readFileSync(path.join(box, "calls.log"), "utf8").trim().split("\n");
const reset = () => { for (const f of ["peaks.log", "calls.log"]) fs.rmSync(path.join(box, f), { force: true }); resetSpawnPeak(); };

test("上限按角色给默认值,环境变量可改", () => {
  assert.equal(spawnLimit({ VRA_ROLE: "tasks" }), 2);
  assert.equal(spawnLimit({ VRA_ROLE: "api" }), 2);
  assert.equal(spawnLimit({}), 4);
  assert.equal(spawnLimit({ VRA_ROLE: "tasks", VRA_PY_SPAWN_MAX: "3" }), 3);
  assert.equal(spawnLimit({ VRA_PY_SPAWN_MAX: "0" }), 4);
});

test("排队时取消:不再等、不占名额", async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const busy = [withSpawnSlot(() => hold), withSpawnSlot(() => hold)];
  const ctl = new AbortController();
  const waiting = withSpawnSlot(async () => "跑了", ctl.signal);
  assert.equal(spawnSlotStats().queued, 1);
  ctl.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(spawnSlotStats().queued, 0);
  release();
  await Promise.all(busy);
  assert.equal(spawnSlotStats().active, 0);
});

test("一下子要取 10 个端点:同一时刻活着的取数子进程不超过 2 个", async () => {
  reset();
  const eps = ["tx_quote", "fetch_profile", "fetch_financials", "indicators_cn", "cninfo_announcements", "em_stock_news", "em_concept_blocks", "sina_stock_news", "em_market_breadth", "tx_kline"];
  const got = await Promise.all(eps.map((endpoint) => fetchEndpoint(ctx, { endpoint, symbol: "000721", session: "limit1", consistency: { mode: "fresh" } })));
  assert.equal(got.length, eps.length);
  assert.equal(calls().length, eps.length);
  assert.ok(Math.max(...peaks()) <= 2, `最多同时 ${Math.max(...peaks())} 个`);
  assert.ok(Math.max(...peaks()) === 2, "确实并发起来了(不是一个一个串着跑)");
  assert.ok(spawnSlotStats().peak <= 2);
});

test("整份辩论资料包(端点资料 + 短线档案)共用一个上限;没取到的端点重试一次;新闻主来源取不到时用备用来源、不算缺口", async () => {
  reset();
  resetDebateFallbacks();
  fs.writeFileSync(path.join(box, "fail_once", "indicators_cn"), "");
  fs.writeFileSync(path.join(box, "fail_always", "em_stock_news"), "");
  const out = await debateDossier(ctx, "000721", "dlimit1", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
  const c = calls();
  assert.ok(Math.max(...peaks()) <= 2, `最多同时 ${Math.max(...peaks())} 个`);
  // 短线档案那一路也真起了取数(不只是端点那几个)
  assert.ok(c.length > 8, `一共起了 ${c.length} 个`);
  // 技术指标第一次没取到、第二次取到:不算缺口
  assert.equal(c.filter((x) => x === "indicators_cn").length, 2);
  assert.equal(out.sources.find((s) => s.name === "indicators_cn")?.status, "ok");
  assert.ok(!out.gaps.some((g) => g.startsWith("indicators_cn")), out.gaps.join("\n"));
  // 东财新闻一次没取到就改用新浪(不先把东财再等一遍),取到了:来源算取到、缺口里没有新闻
  assert.equal(c.filter((x) => x === "em_stock_news").length, 1);
  assert.equal(c.filter((x) => x === "sina_stock_news").length, 1);
  assert.equal(out.sources.find((s) => s.name === "em_stock_news")?.status, "ok");
  assert.ok(!out.gaps.some((g) => /em_stock_news|sina_stock_news|新闻/.test(g)), out.gaps.join("\n"));
  assert.ok(out.envelopes.some((e) => e.script === "sina_stock_news"));
});

test("主来源和备用来源都没取到:预算还够就回头再试一次主来源,第二次取到了不算缺口", async () => {
  reset();
  resetDebateFallbacks();
  // 上一条用例留下的「东财一直取不到」先撤掉:这里东财只坏第一次
  fs.rmSync(path.join(box, "fail_always", "em_stock_news"), { force: true });
  fs.writeFileSync(path.join(box, "fail_once", "em_stock_news"), "");
  fs.writeFileSync(path.join(box, "fail_always", "sina_stock_news"), "");
  try {
    const out = await debateDossier(ctx, "000721", "dlimit-both", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.deepEqual([calls().filter((x) => x === "em_stock_news").length, calls().filter((x) => x === "sina_stock_news").length], [2, 1]);
    assert.equal(out.sources.find((s) => s.name === "em_stock_news")?.status, "ok", calls().join(","));
    assert.ok(!out.gaps.some((g) => /em_stock_news/.test(g)), out.gaps.join("\n"));
  } finally {
    fs.rmSync(path.join(box, "fail_always", "sina_stock_news"), { force: true });
  }
});

test("主来源连续两场都取不到:第三场备用来源先上,不再先白等主来源", async () => {
  resetDebateFallbacks();
  fs.writeFileSync(path.join(box, "fail_always", "em_stock_news"), "");
  Object.assign(debateFetchLimits, { minRetryMs: 10 * 60_000 });   // 这条只看换源顺序,不重试
  try {
    for (const id of ["dlimit2", "dlimit3"]) {
      reset();
      await debateDossier(ctx, "000721", id, undefined, undefined, new Date("2026-12-12T02:00:00Z"));
      assert.equal(calls().filter((x) => x === "em_stock_news").length, 1);
    }
    reset();
    const out = await debateDossier(ctx, "000721", "dlimit4", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.equal(calls().filter((x) => x === "em_stock_news").length, 0);
    assert.equal(calls().filter((x) => x === "sina_stock_news").length, 1);
    assert.equal(out.sources.find((s) => s.name === "em_stock_news")?.status, "ok");
    // 新浪也取不到:回头再试东财;两个都没有才记一条缺口(人话由页面翻译)
    fs.writeFileSync(path.join(box, "fail_always", "sina_stock_news"), "");
    reset();
    const both = await debateDossier(ctx, "000721", "dlimit5", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.deepEqual(both.gaps.filter((g) => g.startsWith("em_stock_news")), ["em_stock_news:failed — 主来源和备用来源都没取到"]);
    assert.equal(both.sources.find((s) => s.name === "em_stock_news")?.status, "failed");
    fs.rmSync(path.join(box, "fail_always", "sina_stock_news"), { force: true });

    // 进程重启(本进程里的连续失败记录没了):从数据根上的标记接上,第一场就让备用来源先上
    resetDebateFallbacks({ reseed: true });
    reset();
    const afterRestart = await debateDossier(ctx, "000721", "dlimit6", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.equal(calls().filter((x) => x === "em_stock_news").length, 0, "重启后不该再白等一遍主来源");
    assert.equal(calls().filter((x) => x === "sina_stock_news").length, 1);
    assert.equal(afterRestart.sources.find((s) => s.name === "em_stock_news")?.status, "ok");

    // 过了「备用来源先上」的时限,主来源先试;这回取到了:标记清掉,重启后也是主来源先试、不碰备用来源
    fs.rmSync(path.join(box, "fail_always", "em_stock_news"), { force: true });
    const preferMs = debateFallbackPolicy.preferMs;
    debateFallbackPolicy.preferMs = 0;
    try {
      reset();
      await debateDossier(ctx, "000721", "dlimit7", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
      assert.deepEqual([calls().filter((x) => x === "em_stock_news").length, calls().filter((x) => x === "sina_stock_news").length], [1, 0]);
    } finally { debateFallbackPolicy.preferMs = preferMs; }
    await new Promise((r) => setTimeout(r, 50));   // 清标记是不等的那一步
    resetDebateFallbacks({ reseed: true });
    reset();
    await debateDossier(ctx, "000721", "dlimit8", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.deepEqual([calls().filter((x) => x === "em_stock_news").length, calls().filter((x) => x === "sina_stock_news").length], [1, 0]);

    // 标记写坏了(记下的时刻比现在还晚):不认它,主来源照常先试 —— 认了的话备用来源会一直先上到那个时刻之后
    await coordination(ctx.dataRoot).setFlag("debate-fallback/em_stock_news", JSON.stringify({ fails: 9, at: Date.now() + 3 * 24 * 3600_000 }), 60_000);
    resetDebateFallbacks({ reseed: true });
    reset();
    await debateDossier(ctx, "000721", "dlimit9", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.deepEqual([calls().filter((x) => x === "em_stock_news").length, calls().filter((x) => x === "sina_stock_news").length], [1, 0]);
    // 标记不是合法内容:同样按没有记录算
    await coordination(ctx.dataRoot).setFlag("debate-fallback/em_stock_news", "{坏的", 60_000);
    resetDebateFallbacks({ reseed: true });
    reset();
    await debateDossier(ctx, "000721", "dlimit10", undefined, undefined, new Date("2026-12-12T02:00:00Z"));
    assert.deepEqual([calls().filter((x) => x === "em_stock_news").length, calls().filter((x) => x === "sina_stock_news").length], [1, 0]);
  } finally {
    fs.rmSync(path.join(box, "fail_always", "sina_stock_news"), { force: true });
    fs.rmSync(path.join(box, "fail_always", "em_stock_news"), { force: true });
  }
});
