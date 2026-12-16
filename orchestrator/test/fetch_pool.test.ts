import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { closeFetchPools, fetchEndpoint, fetchPoolStats, resetRawRing, type ServiceContext } from "../src/service.ts";
import { detectPython } from "../src/init.ts";

/**
 * 页面 / 后台 / MCP 取数(service.fetchEndpoint)走常驻进程池:
 * 同一个常驻进程连续处理多次取数;legacy 脚本、池关掉或起不来时退回一次一进程,结果一样。
 * 取数器是假的(不联网),两种模式都支持,信封里写明自己是哪种模式、哪个 pid。
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";

const FAKE = String.raw`import json, os, sys, time, random

def envelope(ep, sym, out, extra, mode):
    os.makedirs(os.path.join(out, 'raw'), exist_ok=True)
    os.makedirs(os.path.join(out, 'fetch'), exist_ok=True)
    name = 'fake_%d_%d_%04x.json' % (time.time_ns(), os.getpid(), random.randrange(16**4))
    open(os.path.join(out, 'raw', name), 'w').write('{}')
    envs = {k: os.environ.get(k) for k in ('VRA_SEC_CONTACT', 'IWENCAI_API_KEY', 'VRA_ALLOW_INSECURE_TLS')}
    env = {"script": ep, "symbol": sym, "market": "SZ", "status": "ok", "fetched_at": "2026-01-01T00:00:00+08:00", "primary_source": "fake",
           "used_sources": ["fake"], "errors": [], "missing": [],
           "evidence": [{"id": "ev-abcdef", "symbol": sym, "market": "SZ", "field": "f", "value": 1, "unit": "个", "currency": "n/a",
                         "period": "2026-01-01", "as_of": "2026-01-01", "source": "fake", "endpoint": ep, "fetched_at": "2026-01-01T00:00:00+08:00",
                         "adjustment": "not_applicable", "raw_ref": "raw/" + name}],
           "extra": {"args": extra, "envs": envs, "mode": mode, "pid": os.getpid(), "raw_files": ["raw/" + name]}}
    json.dump(env, open(os.path.join(out, 'fetch', ep + '.json'), 'w'))
    return env

a = sys.argv
if '--serve' in a:
    if os.environ.get('FAKE_NO_SERVE'):
        sys.exit(2)
    print(json.dumps({"ready": True, "protocol": 1, "pid": os.getpid()}), flush=True)
    for line in sys.stdin:
        r = json.loads(line)
        saved = {}
        for k, v in (r.get('env') or {}).items():
            saved[k] = os.environ.get(k)
            if v is None: os.environ.pop(k, None)
            else: os.environ[k] = v
        env = envelope(r['endpoint'], r.get('symbol', 'MARKET'), r['out_dir'], r.get('args') or {}, 'serve')
        for k, v in saved.items():
            if v is None: os.environ.pop(k, None)
            else: os.environ[k] = v
        print(json.dumps({"id": r['id'], "exit_code": 0, "envelope": env, "stderr": ""}), flush=True)
    sys.exit(0)
ep = a[a.index('--endpoint') + 1] if '--endpoint' in a else os.path.basename(a[0])[:-3]
out = a[a.index('--out-dir') + 1]
sym = a[a.index('--symbol') + 1] if '--symbol' in a else 'MARKET'
extra = json.loads(a[a.index('--args') + 1]) if '--args' in a else {}
print(json.dumps(envelope(ep, sym, out, extra, 'legacy' if '--endpoint' not in a else 'argv')))
`;

function fakeRepo(opts: { noServe?: boolean } = {}): ServiceContext {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-fetchpool-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  const src = opts.noServe ? FAKE.replace("if os.environ.get('FAKE_NO_SERVE'):", "if True:") : FAKE;
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), src);
  fs.writeFileSync(path.join(scripts, "fetch_trade_calendar.py"), src);   // legacy 端点:脚本自身
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  return { repoRoot: repo, dataRoot, python: PY, node: process.execPath } as ServiceContext;
}

const extraOf = (r: { envelope: Record<string, unknown> }) => r.envelope.extra as { mode: string; pid: number; envs: Record<string, string | null>; args: unknown };
const fresh = { mode: "fresh" as const };
const repos: string[] = [];

after(async () => {
  await closeFetchPools();
  for (const r of repos) fs.rmSync(r, { recursive: true, force: true });
});

test("页面取数走常驻进程池:连续多次由同一个常驻进程处理,信封与落盘照旧", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  const before = fetchPoolStats().reduce((a, s) => a + s.served, 0);
  const pids = new Set<number>();
  for (let i = 0; i < 4; i++) {
    const r = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: [`30030${i}`] }, consistency: fresh });
    assert.equal(r.exit_code, 0);
    assert.equal(r.cached, false);
    assert.equal(r.out_dir, "mcp/default");
    assert.equal(extraOf(r).mode, "serve");
    assert.deepEqual(extraOf(r).args, { codes: [`30030${i}`] });
    pids.add(extraOf(r).pid);
  }
  assert.equal(pids.size, 1, "四次取数由同一个常驻进程处理");
  assert.ok(fs.existsSync(path.join(ctx.dataRoot, "mcp", "default", "fetch", "tx_quotes_batch.json")));
  assert.equal(fetchPoolStats().reduce((a, s) => a + s.served, 0) - before, 4);
  // 快照照旧:再取(不要求 fresh)读缓存,不再调用常驻进程
  const cached = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: ["300303"] } });
  assert.equal(cached.cached, true);
});

test("常驻进程看到的环境与一次一进程相同:只有该端点声明的鉴权变量,改了 / 删了都即时生效", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  process.env.IWENCAI_API_KEY = "iw-secret";
  process.env.VRA_SEC_CONTACT = "Name mail@x.com";
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "sec_filings", symbol: "AAPL", session: "envs", consistency: fresh });
    assert.equal(extraOf(r).mode, "serve");
    assert.equal(extraOf(r).envs.VRA_SEC_CONTACT, "Name mail@x.com");
    assert.equal(extraOf(r).envs.IWENCAI_API_KEY, null, "非该端点 auth_env 的密钥不得透传");
    process.env.VRA_SEC_CONTACT = "Other one@x.com";
    const r2 = await fetchEndpoint(ctx, { endpoint: "sec_filings", symbol: "AAPL", session: "envs", consistency: fresh });
    assert.equal(extraOf(r2).pid, extraOf(r).pid);
    assert.equal(extraOf(r2).envs.VRA_SEC_CONTACT, "Other one@x.com", "常驻进程启动后改的变量也要生效");
    delete process.env.VRA_SEC_CONTACT;
    const r3 = await fetchEndpoint(ctx, { endpoint: "sec_filings", symbol: "AAPL", session: "envs", consistency: fresh });
    assert.equal(extraOf(r3).envs.VRA_SEC_CONTACT, null, "删掉的变量常驻进程里也看不到");
  } finally { delete process.env.IWENCAI_API_KEY; delete process.env.VRA_SEC_CONTACT; }
});

test("legacy 脚本、VRA_PYWORKER=off、常驻模式起不来:都退回一次一进程,结果一样", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  const legacy = await fetchEndpoint(ctx, { endpoint: "fetch_trade_calendar", symbol: "300308", consistency: fresh });
  assert.equal(extraOf(legacy).mode, "legacy");
  process.env.VRA_PYWORKER = "off";
  try {
    const off = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: ["300308"] }, consistency: fresh });
    assert.equal(extraOf(off).mode, "argv");
  } finally { delete process.env.VRA_PYWORKER; }
  const broken = fakeRepo({ noServe: true }); repos.push(broken.repoRoot);
  for (let i = 0; i < 2; i++) {
    const r = await fetchEndpoint(broken, { endpoint: "tx_quotes_batch", args: { codes: ["300308"] }, consistency: fresh });
    assert.equal(r.exit_code, 0);
    assert.equal(extraOf(r).mode, "argv", "常驻进程起不来 → 这一次走一次一进程");
  }
});

test("default 会话的原始响应按环形保留:未被快照引用的只留最近 N 个", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  process.env.VRA_RAW_RING = "3";
  resetRawRing(0);   // 真实间隔 5 分钟,这里不等
  try {
    for (let i = 0; i < 8; i++) await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: [`3003${String(i).padStart(2, "0")}`] }, consistency: fresh });
    await new Promise(r => setTimeout(r, 200));   // 清理是异步的
    const raws = fs.readdirSync(path.join(ctx.dataRoot, "mcp", "default", "raw"));
    // 8 份快照各引用 1 个原始文件(都受保护),所以这里只验证"没有被快照引用的不会越积越多":
    // 每个文件要么被快照引用,要么在最近 3 个之内
    const snaps = fs.readdirSync(path.join(ctx.dataRoot, "snapshots")).map(n => fs.readFileSync(path.join(ctx.dataRoot, "snapshots", n), "utf8")).join("\n");
    const unreferenced = raws.filter(n => !snaps.includes(`raw/${n}`));
    assert.ok(unreferenced.length <= 3, raws.join(","));
    // 同一个查询反复刷新:旧快照被覆盖,旧原始文件不再受保护,环形保留把它们清掉
    for (let i = 0; i < 8; i++) await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: ["300399"] }, consistency: fresh });
    await new Promise(r => setTimeout(r, 200));
    const after2 = fs.readdirSync(path.join(ctx.dataRoot, "mcp", "default", "raw"));
    assert.ok(after2.length <= 8 + 1 + 3, `原始文件应被压住:${after2.length}`);
  } finally { delete process.env.VRA_RAW_RING; resetRawRing(); }
});
test("环形清理两次之间至少隔 5 分钟:没到间隔,写得再多也不扫目录", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  process.env.VRA_RAW_RING = "1";
  resetRawRing();
  try {
    for (let i = 0; i < 6; i++) await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: ["300399"] }, consistency: fresh });
    await new Promise(r => setTimeout(r, 200));
    const raws = fs.readdirSync(path.join(ctx.dataRoot, "mcp", "default", "raw"));
    const snaps = fs.readdirSync(path.join(ctx.dataRoot, "snapshots")).filter(n => n.endsWith(".json")).map(n => fs.readFileSync(path.join(ctx.dataRoot, "snapshots", n), "utf8")).join("\n");
    const unreferenced = raws.filter(n => !snaps.includes(`raw/${n}`));
    // 第一份写完就扫了一遍(那时只有 1 个文件,不删),之后 5 分钟内不再扫:未引用的旧文件留着
    assert.ok(unreferenced.length >= 4, `间隔内不该清理:${unreferenced.length}`);
  } finally { delete process.env.VRA_RAW_RING; resetRawRing(); }
});


test("登记写了 snapshot:false 的整市场报价端点不存快照:再取照样现取,快照目录里没有它", async () => {
  const ctx = fakeRepo(); repos.push(ctx.repoRoot);
  const reg = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8"));
  const eps = (reg.endpoints ?? reg) as { id?: string; snapshot?: boolean }[] | Record<string, { snapshot?: boolean }>;
  const flag = (id: string) => (Array.isArray(eps) ? eps.find((e) => e.id === id)?.snapshot : eps[id]?.snapshot);
  assert.deepEqual(["cn_market_quotes", "cn_market_quotes_backup", "em_quotes_batch"].map(flag), [false, false, false]);
  const a = await fetchEndpoint(ctx, { endpoint: "em_quotes_batch", args: { codes: ["300301"] } });
  const b = await fetchEndpoint(ctx, { endpoint: "em_quotes_batch", args: { codes: ["300301"] } });
  assert.deepEqual([a.cached, b.cached], [false, false], "没存快照,第二次也是现取");
  const snaps = path.join(ctx.dataRoot, "snapshots");
  const found = fs.existsSync(snaps) ? fs.readdirSync(snaps, { recursive: true }).map(String).filter((f) => f.includes("em_quotes_batch")) : [];
  assert.deepEqual(found, []);
});
