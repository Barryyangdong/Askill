/**
 * 「只给调用方自己用」的取数(service.ts fetchEndpointCore 的 transient):要最新的那一次不读、也不留快照,
 * 解析好的整份不进本进程的快照内存层;不是「要最新的」时照旧走快照;后台按节拍备着的查询照旧只回快照。
 * 盯盘逐只报价(watch.ts fetchQuotes)现取时带上它,不现取时不带。
 * 不联网:取数器换成替身,每被调用一次往计数文件里记一行。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { detectPython } from "../src/init.ts";
import { fetchEndpoint, type ServiceContext } from "../src/service.ts";
import { registerServedFromSnapshot, resetSnapshotMemory, snapshotKey, snapshotMemoryStats } from "../src/snapshot.ts";
import { fetchQuotes } from "../src/finance/shortline/watch.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
process.env.VRA_PYWORKER = "off";

const CODES = { codes: ["sh600000", "sz000001"] };

function setup(): { ctx: ServiceContext; calls: () => string[]; file: (endpoint: string, args: Record<string, unknown>) => string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-transient-"));
  const repo = path.join(root, "repo");
  const dataRoot = path.join(repo, ".local");
  const counter = path.join(root, "calls.log");
  fs.mkdirSync(path.join(repo, "datasources"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), `import json,sys
a=sys.argv; ep=a[a.index('--endpoint')+1]
open(${JSON.stringify(counter)},'a').write(ep+'\\n')
n=sum(1 for _ in open(${JSON.stringify(counter)}))
env={"script":ep,"symbol":"MARKET","market":"CN","status":"ok","fetched_at":"2026-01-01T00:00:00+08:00","primary_source":"fake","used_sources":["fake"],"evidence":[{"id":"ev-abcdef","symbol":"MARKET","market":"CN","field":"n","value":n,"unit":"个","currency":"n/a","period":"2026-01-01","as_of":"2026-01-01","source":"fake","endpoint":ep,"fetched_at":"2026-01-01T00:00:00+08:00","adjustment":"not_applicable","raw_ref":"raw/fake.json"}],"extra":{},"errors":[],"missing":[]}
print(json.dumps(env)); sys.exit(0)
`);
  const ctx: ServiceContext = { repoRoot: repo, dataRoot, python: PY, node: process.execPath };
  return {
    ctx,
    calls: () => { try { return fs.readFileSync(counter, "utf8").split("\n").filter(Boolean); } catch { return []; } },
    file: (endpoint, args) => path.join(dataRoot, "snapshots", `${snapshotKey(endpoint, "", args)}.json`),
  };
}

const value = (r: { envelope: Record<string, unknown> }) => (r.envelope.evidence as { value: number }[])[0]!.value;
const fresh = { mode: "fresh" as const };

test("要最新的 + 只自己用:每次都真取,不留快照文件,不进内存层", async () => {
  resetSnapshotMemory();
  const { ctx, calls, file } = setup();
  const a = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, consistency: fresh, transient: true });
  const b = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, consistency: fresh, transient: true });
  assert.deepEqual([value(a), value(b)], [1, 2]);
  assert.equal(a.cached, false);
  assert.equal(calls().length, 2);
  assert.equal(fs.existsSync(file("tx_quotes_batch", CODES)), false, "没有写快照");
  assert.deepEqual(snapshotMemoryStats(), { entries: 0, bytes: 0 }, "解析好的整份没有留在内存层");
});

test("盘上已有这把键的旧快照:不读它、不改它,回的是这次真取到的", async () => {
  resetSnapshotMemory();
  const { ctx, file } = setup();
  await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES });   // 平常的一次:留下快照
  const f = file("tx_quotes_batch", CODES);
  const before = fs.readFileSync(f, "utf8");
  resetSnapshotMemory();
  const r = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, consistency: fresh, transient: true });
  assert.equal(value(r), 2, "真取了一次");
  assert.equal(fs.readFileSync(f, "utf8"), before, "旧快照原样");
  assert.deepEqual(snapshotMemoryStats(), { entries: 0, bytes: 0 }, "旧快照没被读进内存层");
});

test("不是「要最新的」时这个开关不生效:照旧留快照、下一次回缓存", async () => {
  resetSnapshotMemory();
  const { ctx, calls, file } = setup();
  const a = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, transient: true });
  const b = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, transient: true });
  assert.equal(calls().length, 1);
  assert.equal(b.cached, true);
  assert.equal(value(b), value(a));
  assert.equal(fs.existsSync(file("tx_quotes_batch", CODES)), true);
});

test("后台按节拍备着的查询:带了开关也照旧只回快照,不真取", async () => {
  resetSnapshotMemory();
  const { ctx, calls } = setup();
  await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES });
  const key = snapshotKey("tx_quotes_batch", "", CODES);
  const off = registerServedFromSnapshot((_root, k) => (k === key ? { max_age_ms: 60_000 } : null));
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: CODES, consistency: fresh, transient: true });
    assert.equal(r.cached, true);
    assert.equal(calls().length, 1, "没有再取");
  } finally { off(); }
});

test("盯盘逐只报价:现取时带上「只自己用」,允许用缓存时不带", async () => {
  const seen: { transient?: boolean; consistency?: unknown }[] = [];
  const fake = async (_ctx: ServiceContext, req: { transient?: boolean; consistency?: unknown }) => { seen.push(req); return { envelope: { status: "ok", evidence: [] } }; };
  const ctx = { repoRoot: REPO, dataRoot: os.tmpdir(), python: PY, node: process.execPath } as ServiceContext;
  const signal = new AbortController().signal;
  await fetchQuotes(ctx, ["600000"], true, fake as never, signal);
  await fetchQuotes(ctx, ["600000"], false, fake as never, signal);
  assert.deepEqual(seen.map((r) => [r.transient === true, r.consistency !== undefined]), [[true, true], [false, false]]);
});
