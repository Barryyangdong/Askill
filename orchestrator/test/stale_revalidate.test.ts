/**
 * 先回旧、后台补(service.ts fetchEndpointCore + snapshot.ts servingStale / setStaleServePolicy):
 * 公共读数过期时,页面在等的那次请求立即拿上一份(标 stale、带当初的时刻),后台补一份;同一份同时只补一份;
 * 刷新照旧现取;定稿时刻前取的那份过了定稿时刻照旧现取;没有快照照旧现取;不在页面读范围里(后台、AI)照旧现取。
 * 不联网:取数器换成替身,每被调用一次往计数文件里记一行,并故意慢 300 毫秒。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { detectPython } from "../src/init.ts";
import { fetchEndpoint, resetRevalidation, type ServiceContext } from "../src/service.ts";
import { resetSnapshotMemory, servingStale, setStaleServePolicy, snapshotKey } from "../src/snapshot.ts";
import { marketWindow, staleWithinWindow } from "../src/finance/stale_window.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
process.env.VRA_PYWORKER = "off";

function setup(): { ctx: ServiceContext; calls: () => string[]; age: (endpoint: string, args: Record<string, unknown>, fetchedAt: string) => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-swr-"));
  const repo = path.join(root, "repo");
  const dataRoot = path.join(repo, ".local");
  const counter = path.join(root, "calls.log");
  fs.mkdirSync(path.join(repo, "datasources"), { recursive: true });
  const reg = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: Record<string, unknown>[] };
  // 测试用:给有定稿时刻的端点也加一个有效期,才能测「定稿前取的那份不能顶」
  for (const e of reg.endpoints) if (e.id === "cn_review_abnormal") e.cache_max_age_sec = 60;
  fs.writeFileSync(path.join(repo, "datasources", "registry.json"), JSON.stringify(reg));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), `import json,sys,os,time
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
open(${JSON.stringify(counter)},'a').write(ep+'\\n'); time.sleep(0.3)
n=sum(1 for _ in open(${JSON.stringify(counter)}))
env={"script":ep,"symbol":"MARKET","market":"CN","status":"ok","fetched_at":"2026-01-01T00:00:00+08:00","primary_source":"fake","used_sources":["fake"],"evidence":[{"id":"ev-abcdef","symbol":"MARKET","market":"CN","field":"n","value":n,"unit":"个","currency":"n/a","period":"2026-01-01","as_of":"2026-01-01","source":"fake","endpoint":ep,"fetched_at":"2026-01-01T00:00:00+08:00","adjustment":"not_applicable","raw_ref":"raw/fake.json"}],"extra":{},"errors":[],"missing":[]}
print(json.dumps(env)); sys.exit(0)
`);
  const ctx: ServiceContext = { repoRoot: repo, dataRoot, python: PY, node: process.execPath };
  return {
    ctx,
    calls: () => { try { return fs.readFileSync(counter, "utf8").split("\n").filter(Boolean); } catch { return []; } },
    age: (endpoint, args, fetchedAt) => {
      const file = path.join(dataRoot, "snapshots", `${snapshotKey(endpoint, "", args)}.json`);
      const snap = JSON.parse(fs.readFileSync(file, "utf8")) as { fetched_at: string };
      snap.fetched_at = fetchedAt;
      fs.writeFileSync(file, JSON.stringify(snap));
      resetSnapshotMemory();
    },
  };
}

const value = (r: { envelope: Record<string, unknown> }) => (r.envelope.evidence as { value: number }[])[0]!.value;
const waitFor = async (cond: () => boolean, ms = 5_000) => {
  const until = Date.now() + ms;
  while (!cond()) { if (Date.now() > until) throw new Error("等太久"); await new Promise((r) => setTimeout(r, 30)); }
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("过期的公共快照:页面立即拿上一份(标 stale、带当初的时刻),后台补一份;补完再来就是新的", async () => {
  setStaleServePolicy(() => true);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    const first = await fetchEndpoint(ctx, { endpoint: "em_market_breadth" });
    assert.equal(value(first), 1);
    const old = ago(200_000);
    age("em_market_breadth", {}, old);
    const t0 = Date.now();
    const { value: r, stale } = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    assert.ok(Date.now() - t0 < 250, "不等现取(替身慢 300 毫秒)");
    assert.equal(stale, true, "读范围记下了「用了旧快照」");
    assert.equal(r.stale, true);
    assert.equal(r.cached, true);
    assert.equal(r.fetched_at, old, "带着当初取到的时刻");
    assert.equal(value(r), 1);
    // 补的期间别的请求也回旧的,不再起第二份
    const again = await Promise.all([1, 2, 3].map(() => servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }))));
    assert.ok(again.every((x) => x.value.stale === true));
    await waitFor(() => calls().length === 2);
    await new Promise((r) => setTimeout(r, 700));   // 替身记完数还要睡 300 毫秒才交回结果
    assert.equal(calls().length, 2, "同一份查询只补了一次");
    const fresh = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    assert.equal(fresh.stale, false);
    assert.equal(fresh.value.stale, undefined);
    assert.equal(value(fresh.value), 2, "补好的那份");
  } finally { setStaleServePolicy(null); }
});

test("不走「先回旧」:刷新、不在页面读范围里、调用方给了时效上限、垂类规则不认、没有快照 —— 都照旧现取", async () => {
  setStaleServePolicy(() => true);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    // 没有快照:现取
    const none = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    assert.equal(none.stale, false);
    assert.equal(calls().length, 1);
    age("em_market_breadth", {}, ago(200_000));
    // 不在读范围里(后台任务、AI 资料包):现取
    const bg = await fetchEndpoint(ctx, { endpoint: "em_market_breadth" });
    assert.equal(bg.stale, undefined);
    assert.equal(value(bg), 2);
    age("em_market_breadth", {}, ago(200_000));
    // 刷新:现取
    const refresh = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth", refresh: true }));
    assert.equal(refresh.stale, false);
    assert.equal(value(refresh.value), 3);
    age("em_market_breadth", {}, ago(200_000));
    // 调用方自己给了时效上限:按它的规矩现取
    const capped = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth", consistency: { mode: "prefer_cache", max_age_ms: 60_000 } }));
    assert.equal(capped.stale, false);
    assert.equal(value(capped.value), 4);
    age("em_market_breadth", {}, ago(200_000));
    // 垂类规则不认(比如跨了时段):现取
    setStaleServePolicy(() => false);
    const rejected = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    assert.equal(rejected.stale, false);
    assert.equal(value(rejected.value), 5);
    // 垂类没登记规则:现取
    setStaleServePolicy(null);
    age("em_market_breadth", {}, ago(200_000));
    const unset = await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    assert.equal(unset.stale, false);
    assert.equal(value(unset.value), 6);
  } finally { setStaleServePolicy(null); }
});

test("🔴 定稿时刻之前取的那份,过了定稿时刻不能拿来顶 —— 照旧现取", async () => {
  setStaleServePolicy(() => true);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    const args = { day: "2026-03-02" };
    await fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args });
    // 那天 15:00(定稿 16:00 之前)取的
    age("cn_review_abnormal", args, "2026-03-02T07:00:00.000Z");
    const r = await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args }));
    assert.equal(r.stale, false);
    assert.equal(calls().length, 2, "现取了");
    // 定稿之后取全的那份就是定稿(snapshot.ts 的 settledSnapshot):过了有效期也直接用,不标旧、不再取
    age("cn_review_abnormal", args, ago(120_000));
    const ok = await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args }));
    assert.equal(ok.stale, false);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(calls().length, 2, "定稿的不再取");
  } finally { setStaleServePolicy(null); }
});

test("后台补的那次失败了:短时间内不再每个请求都去打源站", async () => {
  setStaleServePolicy(() => true);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    await fetchEndpoint(ctx, { endpoint: "em_market_breadth" });
    // 把取数器换成失败的
    const script = path.join(ctx.repoRoot, ".agents", "skills", "data-access", "scripts", "fetch_endpoint.py");
    const counter = fs.readFileSync(script, "utf8").match(/open\(("[^"]+")/)![1]!;
    fs.writeFileSync(script, `import sys\nopen(${counter},'a').write('x\\n')\nprint('{"status":"failed","evidence":[]}')\nsys.exit(1)\n`);
    age("em_market_breadth", {}, ago(200_000));
    await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }));
    await waitFor(() => calls().length === 2);
    await new Promise((r) => setTimeout(r, 100));
    for (let i = 0; i < 5; i++) assert.equal((await servingStale(() => fetchEndpoint(ctx, { endpoint: "em_market_breadth" }))).value.stale, true);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(calls().length, 2, "失败后的几秒内不再补");
  } finally { setStaleServePolicy(null); }
});

test("金融的规矩:同一个北京时间时段里取的才顶,跨 09:15 / 09:30 / 11:30 / 13:00 / 15:00 / 16:00、跨日都不顶", () => {
  const at = (s: string) => Date.parse(`${s}+08:00`);
  assert.equal(staleWithinWindow(at("2026-03-02T10:00:00"), at("2026-03-02T10:08:00"), 300_000), true, "盘中同一段");
  assert.equal(staleWithinWindow(at("2026-03-02T10:00:00"), at("2026-03-02T10:20:00"), 300_000), false, "盘中最多旧 10 分钟");
  assert.equal(staleWithinWindow(at("2026-03-02T10:00:00"), at("2026-03-02T10:04:00"), 5_000), false, "盘中 5 秒有效期的最多旧 3 分钟");
  assert.equal(staleWithinWindow(at("2026-03-02T15:20:00"), at("2026-03-02T15:35:00"), 300_000), false, "跨 15:30 定稿");
  assert.equal(staleWithinWindow(at("2026-03-02T18:20:00"), at("2026-03-02T18:35:00"), 300_000), false, "跨龙虎榜 18:30 定稿");
  assert.equal(staleWithinWindow(at("2026-03-02T11:20:00"), at("2026-03-02T13:05:00"), 300_000), false, "跨午休");
  assert.equal(staleWithinWindow(at("2026-03-02T14:58:00"), at("2026-03-02T15:02:00"), 300_000), false, "跨收盘");
  assert.equal(staleWithinWindow(at("2026-03-02T15:50:00"), at("2026-03-02T16:01:00"), 300_000), false, "跨复盘定稿 16:00");
  assert.equal(staleWithinWindow(at("2026-03-02T23:50:00"), at("2026-03-03T00:05:00"), 300_000), false, "跨日");
  assert.equal(staleWithinWindow(at("2026-03-02T19:00:00"), at("2026-03-02T22:00:00"), 300_000), false, "超过 max(20 倍有效期, 30 分钟)");
  assert.equal(staleWithinWindow(at("2026-03-02T19:00:00"), at("2026-03-02T21:00:00"), 3_600_000), true, "长有效期的放宽到 20 倍");
  assert.equal(marketWindow(at("2026-03-02T09:14:59")) + 1, marketWindow(at("2026-03-02T09:15:00")));
});

test("HTTP:视图和 /fetch 用了过期快照时,结果上标 stale: true(页面据此几秒后再取)", async () => {
  const { createApiServer } = await import("../src/api.ts");
  const { registerView } = await import("../src/views.ts");
  registerView({ id: "test_swr_view", label: "测试", run: async (c) => ({ n: value(await fetchEndpoint(c, { endpoint: "em_market_breadth" })) }) });
  setStaleServePolicy(() => true);
  resetRevalidation();
  const { ctx, age } = setup();
  const prev = process.env.VRA_UPDATE_CHECK;
  process.env.VRA_UPDATE_CHECK = "0";
  const server = createApiServer(ctx, { token: "swr-token-0123456789abcdef", backgroundServices: false });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { authorization: "Bearer swr-token-0123456789abcdef", "content-type": "application/json" };
    const view = async () => (await fetch(`${base}/view/test_swr_view`, { headers })).json() as Promise<Record<string, unknown>>;
    assert.equal((await view()).stale, undefined, "现取的不标");
    age("em_market_breadth", {}, ago(200_000));
    const stale = await view();
    assert.equal(stale.stale, true);
    assert.equal(stale.n, 1);
    const f = await (await fetch(`${base}/fetch`, { method: "POST", headers, body: JSON.stringify({ endpoint: "em_market_breadth" }) })).json() as Record<string, unknown>;
    assert.equal(f.stale, true);
  } finally {
    setStaleServePolicy(null);
    await new Promise((r) => setTimeout(r, 600));
    server.close();
    if (prev === undefined) delete process.env.VRA_UPDATE_CHECK; else process.env.VRA_UPDATE_CHECK = prev;
  }
});

test("往日的标准行业分类:那天收盘以后存的一直能用,隔几天再打开不去现取;收盘前存的不算", async () => {
  // 隔了日子的旧份一律不顶。没写定稿时刻的话,存过一天就得现取,打开的人干等十几秒
  setStaleServePolicy(staleWithinWindow);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    const args = { day: "2026-03-02" };
    await fetchEndpoint(ctx, { endpoint: "cn_review_industry_members", args });
    age("cn_review_industry_members", args, "2026-03-04T21:50:00+08:00");
    const kept = await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_industry_members", args }));
    assert.equal(kept.stale, false);
    assert.equal(value(kept.value), 1);
    assert.equal(calls().length, 1, "没有再去取");
    age("cn_review_industry_members", args, "2026-03-02T14:00:00+08:00");
    await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_industry_members", args }));
    assert.equal(calls().length, 2, "那天收盘前存的照旧现取");
  } finally { setStaleServePolicy(null); }
});

test("那天定稿以后取的、没取全的:隔了几天打开也先给这份,后台再补;定稿前取的不行", async () => {
  // 垂类规则一律不认(隔了日子),仍然能顶,靠的是「定稿后取的」这一条
  setStaleServePolicy(() => false);
  resetRevalidation();
  const { ctx, calls, age } = setup();
  try {
    const args = { day: "2026-03-02" };
    await fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args });
    const file = path.join(ctx.dataRoot, "snapshots", `${snapshotKey("cn_review_abnormal", "", args)}.json`);
    const partial = () => { const s = JSON.parse(fs.readFileSync(file, "utf8")); s.payload.envelope.status = "partial"; fs.writeFileSync(file, JSON.stringify(s)); };
    partial();
    age("cn_review_abnormal", args, "2026-03-02T17:00:00+08:00");
    const late = await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args }));
    assert.equal(late.stale, true);
    assert.equal(value(late.value), 1);
    await waitFor(() => calls().length === 2);
    await new Promise((r) => setTimeout(r, 700));
    partial();
    age("cn_review_abnormal", args, "2026-03-02T15:00:00+08:00");
    const early = await servingStale(() => fetchEndpoint(ctx, { endpoint: "cn_review_abnormal", args }));
    assert.equal(early.stale, false);
    assert.equal(value(early.value), 3, "盘中取的照旧现取");
  } finally { setStaleServePolicy(null); }
});
