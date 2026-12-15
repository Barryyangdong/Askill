import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.VRA_PYWORKER = "off";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { registeredBackgroundServices } from "../src/background_services.ts";
import { fetchEndpoint, type FetchResult, type ServiceContext } from "../src/service.ts";
import { resetSnapshotMemory, snapshotKey, writeSnapshot } from "../src/snapshot.ts";
import {
  cctvEvery, due, feedSpecs, feedsOwnerFile, gpuEvery, initialState, keyOf, probabilityEvery, resetFeedsState, RETRY_MS, rssEvery, rssIndustries, runDue, wscnEvery,
  type FeedSpec, type FeedState,
} from "../src/finance/feeds_prefetch.ts";
import { deskFile, deskMaxAge, newsDesk, newsOwnerFile, resetDeskState, warmDesk } from "../src/finance/news/desk.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";

const REPO = path.resolve(process.cwd(), "..");
const MIN = 60_000;
// 2026-12-09 是周三
const at = (hm: string, day = "2026-12-09") => new Date(`${day}T${hm}:00+08:00`);

async function holdInOtherProcess(file: string): Promise<ChildProcess> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const child = spawn(process.execPath, ["-e", `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(${JSON.stringify(file)});db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1e6);`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
}

function ctxs() {
  const market = fs.mkdtempSync(path.join(os.tmpdir(), "vra-feeds-"));
  const worker: ServiceContext = { repoRoot: REPO, dataRoot: market, python: "/nonexistent/python-for-test", node: process.execPath };
  // 本机 API 进程和后台进程用同一个数据根
  const user: ServiceContext = { ...worker };
  return { market, worker, user };
}

const okResult = (n = 1): FetchResult => ({ envelope: { status: "ok", evidence: Array.from({ length: n }, (_, i) => ({ i })) }, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: new Date().toISOString() });

test("后台常备已登记,且只在后台进程里跑", () => {
  assert.ok(registeredBackgroundServices().includes("finance-feeds-prefetch"));
});

test("节拍:快讯盘前到收盘 2 分钟、其余 5 分钟;联播 19:30–22:30 每 10 分钟、其余 3 小时;概率 30 分钟", () => {
  assert.equal(wscnEvery(at("08:40")), 2 * MIN);
  assert.equal(wscnEvery(at("10:00")), 2 * MIN);
  assert.equal(wscnEvery(at("12:00")), 2 * MIN);
  assert.equal(wscnEvery(at("08:00")), 5 * MIN);
  assert.equal(wscnEvery(at("22:00")), 5 * MIN);
  assert.equal(wscnEvery(at("10:00", "2026-12-12")), 5 * MIN, "周六");
  assert.equal(cctvEvery(at("20:10")), 10 * MIN);
  assert.equal(cctvEvery(at("19:29")), 180 * MIN);
  assert.equal(cctvEvery(at("23:00")), 180 * MIN);
  assert.equal(probabilityEvery(at("03:00")), 30 * MIN);
});

test("节拍:海外线索和 GPU 租金盘中不取(让出取数进程),午休、收盘后、周末照常", () => {
  for (const hm of ["09:20", "10:00", "14:58"]) { assert.equal(rssEvery(at(hm)), null, hm); assert.equal(gpuEvery(at(hm)), null, hm); }
  assert.equal(rssEvery(at("12:00")), 30 * MIN);
  assert.equal(rssEvery(at("16:00")), 30 * MIN);
  assert.equal(rssEvery(at("10:00", "2026-12-13")), 30 * MIN);
  assert.equal(gpuEvery(at("12:00")), 180 * MIN);
  // 只读上限要盖住盘中不取的那段(09:15 前最后一轮撑到 11:30,13:00 撑到 15:00)
  for (const s of feedSpecs(REPO)) { const e = s.every(at("12:00")); if (e !== null) assert.ok(s.maxAgeMs > e, s.id); }
  assert.ok(feedSpecs(REPO).filter((s) => s.endpoint === "rss_news").every((s) => s.maxAgeMs >= 4 * 60 * MIN));
});

test("查询参数和页面一字不差(快照键按参数算,差一个字页面就读不到常备的那份)", () => {
  const specs = feedSpecs(REPO);
  const has = (endpoint: string, args: Record<string, unknown>) => specs.some((s) => keyOf(s) === snapshotKey(endpoint, "", args));
  assert.ok(has("wscn_lives", { channel: "global-channel", limit: 40 }), "OutsidePanel 外围快讯");
  assert.ok(has("wscn_lives", { limit: 30, channel: "a-stock-channel" }), "ThemeNews 第一页");
  assert.ok(has("cctv_news", { with_content: true }), "OutsidePanel 联播");
  assert.ok(has("macro_probability", {}), "事件概率");
  assert.ok(has("gpu_rent_thermometer", {}), "GPU 租金");
  const inds = rssIndustries(REPO);
  assert.equal(inds.length, 12);
  for (const k of inds) assert.ok(has("rss_news", { industry: k, per_source: 6 }), `海外线索 ${k}`);
  // 前端源码里的写法也核一下,改了一边另一边要跟着改
  const desk = fs.readFileSync(path.join(REPO, "desktop/src/verticals/finance/news/OutsidePanel.tsx"), "utf8");
  assert.match(desk, /"wscn_lives", \{ args: \{ channel: "global-channel", limit: 40 \}/);
  assert.match(desk, /"cctv_news", \{ args: \{ with_content: true \}/);
  const api = fs.readFileSync(path.join(REPO, "desktop/src/verticals/finance/lib/api.ts"), "utf8");
  assert.match(api, /"rss_news", \{ args: \{ industry: key, per_source: 6 \}/);
  const theme = fs.readFileSync(path.join(REPO, "desktop/src/verticals/finance/shortline/ThemeNews.tsx"), "utf8");
  assert.match(theme, /"wscn_lives", \{ args: \{ channel: "a-stock-channel", limit: 30, cursor \}/);
});

test("到点判断:没取过就取;没到节拍不取;失败后 5 分钟内不重试;盘中不取的不取", () => {
  const spec: FeedSpec = { id: "x", endpoint: "wscn_lives", args: {}, every: wscnEvery, maxAgeMs: 30 * MIN };
  const now = at("22:00");
  assert.equal(due(spec, undefined, now), true);
  assert.equal(due(spec, { lastAt: now.getTime() - 4 * MIN, failedAt: null }, now), false);
  assert.equal(due(spec, { lastAt: now.getTime() - 5 * MIN, failedAt: null }, now), true);
  assert.equal(due(spec, { lastAt: 0, failedAt: now.getTime() - 2 * MIN }, now), false);
  assert.equal(due({ ...spec, every: () => 60 * MIN }, { lastAt: 0, failedAt: now.getTime() - RETRY_MS }, now), true);
  assert.equal(due({ ...spec, every: rssEvery }, undefined, at("10:00")), false);
});

test("一轮:逐份串行取;单份抛错或没取到不挡后面的,失败的下轮按重试间隔再来", async () => {
  const { worker } = ctxs();
  const spec = (id: string): FeedSpec => ({ id, endpoint: "wscn_lives", args: { id }, every: () => 10 * MIN, maxAgeMs: 60 * MIN });
  const specs = [spec("a"), spec("b"), spec("c"), spec("d")];
  const state = new Map<string, FeedState>();
  let now = at("22:00").getTime();
  const calls: string[] = [];
  let active = 0, maxActive = 0;
  const logs: string[] = [];
  const fetch = async (_c: ServiceContext, s: FeedSpec) => {
    calls.push(s.id); active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 2));
    active--;
    if (s.id === "b") throw new Error("源站超时");
    if (s.id === "c") return { ...okResult(), envelope: { status: "failed", reason: "403", evidence: [] } };
    return okResult();
  };
  const r = await runDue(worker, specs, state, new AbortController().signal, { fetch, clock: () => new Date(now), log: (id, reason) => logs.push(`${id}:${reason}`) });
  assert.deepEqual(calls, ["a", "b", "c", "d"]);
  assert.equal(maxActive, 1, "一次只取一份");
  assert.deepEqual(r.ok, ["a", "d"]);
  assert.deepEqual(r.failed, ["b", "c"]);
  assert.deepEqual(logs, ["b:源站超时", "c:403"]);
  // 1 分钟后:都没到点
  now += MIN; calls.length = 0;
  await runDue(worker, specs, state, new AbortController().signal, { fetch, clock: () => new Date(now) });
  assert.deepEqual(calls, []);
  // 5 分钟后:只重试失败的两份
  now += 4 * MIN;
  await runDue(worker, specs, state, new AbortController().signal, { fetch, clock: () => new Date(now) });
  assert.deepEqual(calls, ["b", "c"]);
});

test("重启:按快照里的取到时刻接上节拍,不一起来就把源全打一遍", () => {
  const { market } = ctxs();
  const specs = feedSpecs(REPO);
  const wscn = specs[0]!;
  writeSnapshot(market, keyOf(wscn), { endpoint: wscn.endpoint, symbol: "" }, okResult(), () => true);
  const st = initialState(market, specs);
  assert.ok(st.has(wscn.id));
  assert.equal(due(wscn, st.get(wscn.id), new Date()), false);
  assert.equal(st.has(specs[2]!.id), false, "没快照的照常第一轮就取");
});

test("请求只读快照:常备在别的进程里跑时,「要最新的」也回快照、不去源站;常备停了、快照太旧、参数不同照常取数", async () => {
  const { market, user } = ctxs();
  resetFeedsState(); resetSnapshotMemory();
  const args = { channel: "global-channel", limit: 40 };
  const key = snapshotKey("wscn_lives", "", args);
  writeSnapshot(market, key, { endpoint: "wscn_lives", symbol: "" }, { ...okResult(3), envelope: { status: "ok", evidence: [{ mark: "常备" }] } }, () => true);
  // 常备没在跑:要最新的就去取(测试里 python 不存在,取数失败 = 确实发了请求)
  await assert.rejects(fetchEndpoint(user, { endpoint: "wscn_lives", args, refresh: true }));
  const holder = await holdInOtherProcess(feedsOwnerFile(market));
  try {
    resetFeedsState();
    for (let i = 0; i < 200; i++) {
      const r = await fetchEndpoint(user, { endpoint: "wscn_lives", args, refresh: true });
      assert.equal(r.cached, true);
      assert.deepEqual((r.envelope as { evidence: unknown[] }).evidence, [{ mark: "常备" }]);
    }
    // 参数不同(翻页)不在常备里:照常取
    await assert.rejects(fetchEndpoint(user, { endpoint: "wscn_lives", args: { ...args, cursor: "x" }, refresh: true }));
    // 快照旧过只读上限(常备卡住了):退回平常取数
    const file = path.join(market, "snapshots", `${key}.json`);
    const snap = JSON.parse(fs.readFileSync(file, "utf8"));
    snap.fetched_at = new Date(Date.now() - 31 * MIN).toISOString();
    fs.writeFileSync(file, JSON.stringify(snap));
    resetSnapshotMemory();
    await assert.rejects(fetchEndpoint(user, { endpoint: "wscn_lives", args, refresh: true }));
  } finally { await kill(holder); resetFeedsState(); }
});

// ---------------------------------------------------------------- 消息台

const today = () => clockOf(new Date()).day;
const deskView = (mark: string) => ({ day: today(), today: today(), updated_at: null, coverage_from: null, sources_ok: [], failures: [], items: [], hot_themes: [], notes: [mark] });

test("消息台:后台循环在跑时当天读常备文件,「刷新」也只读;常备旧了、循环停了照常现算", async () => {
  const { market, user } = ctxs();
  resetDeskState();
  fs.mkdirSync(path.dirname(deskFile(user)), { recursive: true });
  fs.writeFileSync(deskFile(user), JSON.stringify({ at: Date.now(), view: deskView("常备") }));
  const signal = new AbortController().signal;
  const delay = { delayMs: () => 60_000 };
  // 循环没在跑:现算(没存档,注记里说今天还没存到)
  const fresh = await newsDesk(user, {}, signal, delay);
  assert.notDeepEqual(fresh.notes, ["常备"]);
  const holder = await holdInOtherProcess(newsOwnerFile(user));
  try {
    resetDeskState();
    assert.deepEqual((await newsDesk(user, {}, signal, delay)).notes, ["常备"]);
    assert.deepEqual((await newsDesk(user, { refresh: "1" }, signal, delay)).notes, ["常备"]);
    // 停更超过节拍三倍再两分钟:不用
    fs.writeFileSync(deskFile(user), JSON.stringify({ at: Date.now() - deskMaxAge(60_000) - 1000, view: deskView("旧的") }));
    const stale = await newsDesk(user, {}, signal, delay);
    assert.notDeepEqual(stale.notes, ["旧的"]);
    // 昨天的常备不当今天的
    fs.writeFileSync(deskFile(user), JSON.stringify({ at: Date.now(), view: { ...deskView("昨天"), day: "2000-01-01" } }));
    assert.notDeepEqual((await newsDesk(user, {}, signal, delay)).notes, ["昨天"]);
  } finally { await kill(holder); resetDeskState(); }
  assert.equal(deskMaxAge(60_000), 5 * MIN);
  assert.equal(deskMaxAge(10 * MIN), 32 * MIN);
  void market;
});

test("消息台:后台算好的当天整份写进数据根的 news/desk-today.json(只有本人能读)", async () => {
  const { market, worker } = ctxs();
  const v = await warmDesk(worker, new AbortController().signal);
  const f = JSON.parse(fs.readFileSync(path.join(market, "news", "desk-today.json"), "utf8"));
  assert.equal(f.view.day, v.day);
  assert.equal(typeof f.at, "number");
  assert.equal((fs.statSync(path.join(market, "news", "desk-today.json")).mode & 0o777).toString(8), "600");
});

test("VRA_FEEDS_OFF:列出的端点后台不取(这台机器连不上的源),写法不对的忽略", async () => {
  const { feedsOff } = await import("../src/finance/feeds_prefetch.ts");
  assert.deepEqual([...feedsOff({})], []);
  assert.deepEqual([...feedsOff({ VRA_FEEDS_OFF: " macro_probability , rss_news,,../x" })], ["macro_probability", "rss_news"]);
  const left = feedSpecs(REPO).filter((s) => !feedsOff({ VRA_FEEDS_OFF: "macro_probability" }).has(s.endpoint));
  assert.ok(!left.some((s) => s.endpoint === "macro_probability"));
  assert.ok(left.some((s) => s.endpoint === "wscn_lives"));
});
