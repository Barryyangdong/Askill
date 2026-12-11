import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { tacticsAction, tacticsDeps, tacticsIdle, tacticsView, type PyReply, type TacticsView } from "../src/finance/tactics.ts";
import { tacticContext } from "../src/finance/tactic_watchlist.ts";
import { latestRules, migrateModeStudio, migratedId, recordFile, ruleToTactic, type MigrationRecord } from "../src/finance/tactic_migrate.ts";
import { ServiceError, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { coordination } from "../src/coordination.ts";
import { coordFiles, useMemoryCoordination } from "./helpers/memory_coordination.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const signal = new AbortController().signal;
const AST = { name: "首板试验", scope: "stock", stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] } };
type Handler = (req: Record<string, unknown>) => PyReply | Promise<PyReply>;

function fakePython(over: Record<string, Handler> = {}): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  const base: Record<string, Handler> = {
    indicators: () => ({ ok: true, result: { indicators: [], not_in_phase1: [], note: "" } }),
    presets: () => ({ ok: true, result: { note: "示例参数，非推荐", presets: [{ id: "space_leader", note: "示例", description: "空间龙头", tactic: { ...AST, name: "空间龙头" }, valid: true, rules_text: ["【选股范围】独立个股"] }] } }),
    panel_status: () => ({ ok: true, result: { empty: false, first: "2026-08-20", last: "2026-12-04", days: 70 } }),
    validate: (req) => ({ ok: true, result: { valid: true, errors: [], rules: [{ section: "股票池", text: "…" }], rules_text: ["【股票池】…"], tactic: { ...(req.tactic as object) } } }),
    render: () => ({ ok: true, result: { items: [] } }),
    today: () => ({ ok: true, result: { date: "2026-12-04", picks: [{ order: 1, code: "600001", name: "甲", basis: [] }], missing: [], notes: [] } }),
  };
  tacticsDeps.python = async (_ctx, req) => { calls.push(req); return (over[String(req.action)] ?? base[String(req.action)]!)(req); };
  return calls;
}

async function withRoot(fn: (ctx: ServiceContext, root: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-today-"));
  const original = tacticsDeps.python;
  try { await fn({ dataRoot: root, repoRoot: REPO, python: "python3", node: process.execPath }, root); }
  finally { await tacticsIdle(); tacticsDeps.python = original; fs.rmSync(root, { recursive: true, force: true }); }
}

const act = (ctx: ServiceContext, body: Record<string, unknown>) => tacticsAction(ctx, body, signal);

test("今日入选：预设和我的战法都能跑；带自选名单只在规则用到时带；不成立原样给，出错报错", async () => withRoot(async (ctx) => {
  const calls = fakePython();
  const out = (await act(ctx, { action: "today", preset: "space_leader" })) as { ok: true; owner: unknown; today: { date: string } };
  assert.equal(out.ok, true);
  assert.deepEqual(out.owner, { kind: "preset", id: "space_leader", version: null });
  assert.equal(out.today.date, "2026-12-04");
  const sent = calls.find((c) => c.action === "today")!;
  assert.equal((sent.tactic as { name: string }).name, "空间龙头");
  assert.equal("context" in sent, false, "规则没用到自选就不带名单");

  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600519", name: "贵州茅台" } });
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "00700.HK", name: "腾讯控股" } });
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "平安银行" } });
  const mine = { ...AST, name: "自选里的涨停", pool_exclude: [{ ind: "in_watchlist", op: "is", value: false }] };
  const saved = (await act(ctx, { action: "save", base_version: 0, tactic: mine })) as { id: string };
  await act(ctx, { action: "today", tactic_id: saved.id, date: "2026-12-03" });
  const sent2 = calls.filter((c) => c.action === "today").at(-1)!;
  assert.deepEqual(sent2.context, { watchlist: ["000001", "600519"] });
  assert.equal(sent2.date, "2026-12-03");
  assert.deepEqual((await tacticContext(ctx, AST)), {});

  fakePython({ today: () => ({ ok: false, refused: { reason: "本机还没有战法面板数据", remedy: "先回补" } }) });
  assert.deepEqual(await act(ctx, { action: "today", preset: "space_leader" }), { ok: false, owner: { kind: "preset", id: "space_leader", version: null }, refused: { reason: "本机还没有战法面板数据", remedy: "先回补" } });
  fakePython({ today: () => ({ ok: false, error: "超过 180 秒没跑完，已停止" }) });
  await assert.rejects(act(ctx, { action: "today", preset: "space_leader" }), (e: unknown) => e instanceof ServiceError && e.code === "tactics_unavailable" && /今日入选没算成/.test(e.message));
  await assert.rejects(act(ctx, { action: "today", preset: "space_leader", date: "12-04" }), /YYYY-MM-DD/);
  await assert.rejects(act(ctx, { action: "today", tactic_id: "00000000-0000-0000-0000-000000000000" }), /不在了/);
}));

test("自选名单只读台账的「我的自选」一种，不写台账", () => {
  const source = fs.readFileSync(path.join(REPO, "orchestrator", "src", "finance", "tactic_watchlist.ts"), "utf8");
  assert.deepEqual([...source.matchAll(/\bledger[A-Z]\w*\(([^)]*)\)/g)].map((m) => m[0]), ['ledgerList(ctx, "watch")']);
});

test("回测把自选名单随请求带上（规则用到时），不写进回测记录", async () => withRoot(async (ctx) => {
  const calls = fakePython({ run: () => ({ ok: true, result: { header: {}, default_hold: 5, stats: { n: 0 }, samples: [] } }) });
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600519", name: "贵州茅台" } });
  const saved = (await act(ctx, { action: "save", base_version: 0, tactic: { ...AST, pool_exclude: [{ ind: "in_watchlist", op: "is", value: false }] } })) as { id: string };
  await act(ctx, { action: "run", tactic_id: saved.id, settings: { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 } });
  await tacticsIdle();
  assert.deepEqual(calls.find((c) => c.action === "run")!.context, { watchlist: ["600519"] });
  const runs = fs.readdirSync(path.join(ctx.dataRoot, "tactics", "runs", saved.id)).filter((f) => f.endsWith(".json"));
  assert.equal(fs.readFileSync(path.join(ctx.dataRoot, "tactics", "runs", saved.id, runs[0]!), "utf8").includes("600519"), false);
}));

// ---------------------------------------------------------------- 旧「观察」规则迁移

const RULES = {
  rules: [
    { id: "r-watch", version: 1, name: "量能活跃观察", query: { universe: "watch", exclude_st: "1", amount_min: "1", volume_ratio_min: "1.5" }, created_at: "2026-10-01T00:00:00Z" },
    { id: "r-watch", version: 2, name: "量能活跃观察 改", query: { universe: "watch", exclude_st: "1", exclude_halted: "1", amount_min: "1", amount_max: "20", volume_ratio_min: "1.5" }, created_at: "2026-10-02T00:00:00Z" },
    { id: "r-index", version: 1, name: "沪深300 低估", query: { universe: "hs300", pe_ttm_max: "15", pb_max: "1.5", market_cap_min: "100" }, created_at: "2026-10-03T00:00:00Z" },
    { id: "r-pos", version: 1, name: "持仓回撤", query: { universe: "position", change_pct_max: "-3" }, created_at: "2026-10-04T00:00:00Z" },
    { id: "r-none", version: 1, name: "只排除 ST", query: { universe: "watch", exclude_st: "1" }, created_at: "2026-10-05T00:00:00Z" },
  ],
  combinations: [{ id: "c1", version: 1, name: "组合", rules: [{ id: "r-watch", version: 2 }], limit: 10, created_at: "2026-10-02T00:00:00Z" }],
  runs: [],
};

test("观察规则 → 战法 AST：范围进股票池、读数进择股、持仓不迁、卖出用新建默认值", () => {
  const latest = latestRules(RULES);
  assert.deepEqual(latest.map((r) => [r.id, r.version]), [["r-watch", 2], ["r-index", 1], ["r-pos", 1], ["r-none", 1]]);
  const watch = ruleToTactic(latest[0]!, "2026-12-04");
  assert.ok("tactic" in watch);
  assert.deepEqual(watch.tactic.pool_exclude, [{ ind: "in_watchlist", op: "is", value: false }, { ind: "st", op: "is", value: true }]);
  assert.deepEqual((watch.tactic.stock as { items: unknown[] }).items, [{ ind: "vol_ratio", op: ">=", value: 1.5 }, { ind: "amount", op: "between", value: [1, 20] }]);
  assert.deepEqual(watch.tactic.exits, []);
  assert.deepEqual([watch.tactic.hold_days, watch.tactic.default_hold], [[1, 3, 5, 10], 5]);
  assert.deepEqual(watch.tactic.rank, { by: "amount", dir: "desc", top: 50, skip_prev_selected: false });
  assert.ok(watch.notes.some((n) => n.includes("停牌")) && watch.notes.some((n) => n.startsWith("量比")));
  const index = ruleToTactic(latest[1]!, "2026-12-04");
  assert.ok("tactic" in index);
  assert.deepEqual(index.tactic.pool_exclude, [{ ind: "index_member", op: "not_in", value: ["hs300"] }]);
  assert.deepEqual((index.tactic.stock as { items: unknown[] }).items, [
    { ind: "pe_ttm", op: "<=", value: 15 }, { ind: "pb", op: "<=", value: 1.5 }, { ind: "total_cap", op: ">=", value: 100 }]);
  assert.deepEqual(ruleToTactic(latest[2]!, "2026-12-04"), { skip: "范围是「我的持仓」：持仓不进任何规则，没有迁移" });
  assert.match((ruleToTactic(latest[3]!, "2026-12-04") as { skip: string }).skip, /没有能迁的读数条件/);
  assert.match(migratedId("r-watch"), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(migratedId("r-watch"), migratedId("r-watch"));
});

test("迁移：第一次读战法时迁、原文件改名留档、记录写明跳过的；再来一次不会多出战法", async () => withRoot(async (ctx, root) => {
  const calls = fakePython();
  fs.writeFileSync(path.join(root, "mode-studio.json"), JSON.stringify(RULES));
  const view: TacticsView = await tacticsView(ctx);
  assert.deepEqual(view.tactics.map((t) => [t.id, t.name, t.enabled, t.version]), [
    [migratedId("r-watch"), "量能活跃观察 改", true, 1], [migratedId("r-index"), "沪深300 低估", true, 1]]);
  assert.equal(calls.filter((c) => c.action === "validate").length, 2);
  assert.equal(fs.existsSync(path.join(root, "mode-studio.json")), false);
  const archived = fs.readdirSync(root).filter((f) => f.startsWith("mode-studio.migrated-"));
  assert.equal(archived.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, archived[0]!), "utf8")), RULES, "原文件原样留档");
  const record = JSON.parse(fs.readFileSync(recordFile(ctx), "utf8")) as MigrationRecord;
  assert.equal(record.archived_as, archived[0]);
  assert.deepEqual(record.converted.map((c) => [c.rule_id, c.rule_version, c.tactic_id, c.already]), [
    ["r-watch", 2, migratedId("r-watch"), false], ["r-index", 1, migratedId("r-index"), false]]);
  assert.deepEqual(record.skipped.map((s) => s.rule_id), ["r-pos", "r-none"]);
  assert.match(record.skipped[0]!.reason, /持仓不进任何规则/);
  assert.deepEqual([record.not_migrated.combinations, record.not_migrated.snapshots], [1, 0]);

  // 中途断了（战法已经写进去、原文件没改名）再来一次：同一条规则还是那个 id，不重复
  fs.writeFileSync(path.join(root, "mode-studio.json"), JSON.stringify(RULES));
  const again = await migrateModeStudio(ctx, signal);
  assert.ok(again);
  assert.deepEqual(again.converted.map((c) => c.already), [true, true]);
  assert.equal((await tacticsView(ctx)).tactics.length, 2);
  assert.equal(fs.readdirSync(root).filter((f) => f.startsWith("mode-studio.migrated-")).length, 2, "第二份留档换个名字，不盖掉第一份");
  assert.equal(await migrateModeStudio(ctx, signal), null, "原文件不在就什么都不做");
}));

test("迁移的占位换成别的实现：别处正在迁就不迁，数据目录下不落占位文件", async () => withRoot(async (ctx, root) => {
  const mem = useMemoryCoordination();
  try {
    fakePython();
    fs.writeFileSync(path.join(root, "mode-studio.json"), JSON.stringify(RULES));
    const other = await coordination(root).tryHold("tactics/mode-studio-migrate");
    assert.equal(await migrateModeStudio(ctx, signal), null, "别处正在迁");
    assert.equal(fs.existsSync(path.join(root, "mode-studio.json")), true);
    await other!();
    assert.ok(await migrateModeStudio(ctx, signal));
    assert.equal(mem.holds.size, 0);
    assert.deepEqual(coordFiles(root), []);
  } finally { mem.restore(); }
}));

test("迁移：校验跑不起来就不改名，下次再迁；转成战法后没通过校验的写进记录", async () => withRoot(async (ctx, root) => {
  fakePython({ validate: () => ({ ok: false, error: "Python 没起来" }) });
  fs.writeFileSync(path.join(root, "mode-studio.json"), JSON.stringify(RULES));
  await tacticsView(ctx);
  assert.equal(fs.existsSync(path.join(root, "mode-studio.json")), true);
  assert.equal(fs.existsSync(recordFile(ctx)), false);

  fakePython({ validate: (req) => ((req.tactic as { name: string }).name.startsWith("沪深300")
    ? { ok: true, result: { valid: false, errors: [{ path: "stock", message: "不认识" }], rules: [], rules_text: [] } }
    : { ok: true, result: { valid: true, errors: [], rules: [], rules_text: [], tactic: req.tactic } }) });
  const record = await migrateModeStudio(ctx, signal);
  assert.ok(record);
  assert.deepEqual(record.converted.map((c) => c.rule_id), ["r-watch"]);
  assert.ok(record.skipped.some((s) => s.rule_id === "r-index" && /没通过校验：不认识/.test(s.reason)));
}));

test("迁移：原文件不是合法 JSON 也改名留档，记一笔", async () => withRoot(async (ctx, root) => {
  fakePython();
  fs.writeFileSync(path.join(root, "mode-studio.json"), "{oops");
  const record = await migrateModeStudio(ctx, signal);
  assert.ok(record);
  assert.deepEqual(record.converted, []);
  assert.match(record.skipped[0]!.reason, /读不出来/);
  assert.equal(fs.readFileSync(path.join(root, record.archived_as), "utf8"), "{oops");
}));

test("迁移换一个存储：原文件、留档、迁移记录、战法库都在新存储里，原数据目录下不落数据文件", async () => withRoot(async (ctx, root) => {
  const { setUserStoreBackend, userStore } = await import("../src/user_store.ts");
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "askill-migrate-store-"));
  setUserStoreBackend((d) => (path.resolve(d) === path.resolve(root) ? userStore(other) : null));
  try {
    fakePython();
    fs.writeFileSync(path.join(other, "mode-studio.json"), JSON.stringify(RULES));
    const view: TacticsView = await tacticsView(ctx);
    assert.deepEqual(view.tactics.map((t) => t.id), [migratedId("r-watch"), migratedId("r-index")]);
    assert.deepEqual(view.migrated_rules, { "r-watch": migratedId("r-watch"), "r-index": migratedId("r-index") });
    assert.equal(fs.existsSync(path.join(other, "mode-studio.json")), false);
    const archived = fs.readdirSync(other).filter((f) => f.startsWith("mode-studio.migrated-"));
    assert.equal(archived.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(other, archived[0]!), "utf8")), RULES);
    assert.ok(fs.existsSync(path.join(other, "tactics", "mode-studio-migration.json")));
    assert.ok(fs.existsSync(path.join(other, "tactics", "tactics.json")));
    const left: string[] = [];
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else left.push(path.relative(root, p)); } };
    walk(root);
    assert.deepEqual(left.filter((f) => !/\.owner$/.test(f)), [], "原数据目录下只剩迁移锁");
  } finally {
    setUserStoreBackend(null);
    fs.rmSync(other, { recursive: true, force: true });
  }
}));
