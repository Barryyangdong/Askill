import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import {
  tacticsAction, tacticsView, tacticsDeps, tacticsIdle, tacticsPanelIdle, tacticsPanelJob, checkSettings,
  MAX_RUNS_PER_TACTIC, type PyReply, type RunRecord, type RunSummary, type TacticsView,
} from "../src/finance/tactics.ts";
import { ServiceError, ledgerKinds, listTools, runTool, type ServiceContext } from "../src/service.ts";
import { currentPlugin } from "../src/plugin.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const signal = new AbortController().signal;
const SETTINGS = { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };
const AST = { name: "首板试验", scope: "stock", stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] } };

type Handler = (req: Record<string, unknown>) => PyReply | Promise<PyReply>;
const STATS = { n: 143, win_rate: 48.25, profit_loss_ratio: 1.31, avg_return: 0.42, max_gain: 21.4, max_loss: -12.7, low_sample: false };
const report = (n = 143) => ({
  header: { ran_at: "2026-12-03T19:02:11+08:00", data_as_of: "2026-12-02", range: { requested_start: "2026-09-01", requested_end: "2026-12-02", start: "2026-09-03", end: "2026-12-02" }, trading_days: 60 },
  default_hold: 5, stats: { ...STATS, n }, rules_text: ["【选股范围】独立个股"], samples: [{ code: "600000" }],
});

/** Python 的替身：按 action 回话；没给的 action 走默认（校验通过、目录为空、面板有数） */
function fakePython(over: Record<string, Handler> = {}): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  const base: Record<string, Handler> = {
    indicators: () => ({ ok: true, result: { indicators: [{ id: "zt" }], not_in_phase1: [{ name: "量比" }], note: "" } }),
    presets: () => ({ ok: true, result: { note: "示例参数，非推荐", presets: [{ id: "first_board", note: "示例", description: "首板", tactic: { ...AST, name: "首板" }, valid: true, rules_text: ["【选股范围】独立个股"] }] } }),
    panel_status: () => ({ ok: true, result: { empty: false, first: "2026-08-20", last: "2026-12-02", days: 68 } }),
    validate: (req) => ({ ok: true, result: { valid: true, errors: [], rules: [{ section: "选股范围", text: "独立个股" }], rules_text: ["【选股范围】独立个股"], tactic: { ...(req.tactic as object), default_hold: 10 } } }),
    run: () => ({ ok: true, result: report() }),
    panel_update: () => ({ ok: true, result: { fetched: ["2026-12-03"], stopped: null, status: { last: "2026-12-03", failed: {} } } }),
  };
  tacticsDeps.python = async (_ctx, req) => { calls.push(req); return (over[String(req.action)] ?? base[String(req.action)]!)(req); };
  return calls;
}

async function withRoot(fn: (ctx: ServiceContext, root: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-tactics-"));
  const original = tacticsDeps.python;
  try { await fn({ dataRoot: root, repoRoot: REPO, python: "python3", node: process.execPath }, root); }
  finally {
    await tacticsIdle(); await tacticsPanelIdle();
    tacticsDeps.python = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const act = (ctx: ServiceContext, body: Record<string, unknown>) => tacticsAction(ctx, body, signal);
const create = async (ctx: ServiceContext, tactic: Record<string, unknown> = AST) => (await act(ctx, { action: "save", base_version: 0, tactic })) as { ok: true; id: string; version: number; view: TacticsView };
const runOnce = async (ctx: ServiceContext, target: Record<string, unknown>) => {
  const started = (await act(ctx, { action: "run", ...target, settings: SETTINGS })) as { run_id: string; status: string };
  await tacticsIdle();
  return (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
};
const code = (c: string) => (e: unknown) => e instanceof ServiceError && e.code === c;

test("校验没通过：逐条错误原样透传，什么都不落盘", async () => withRoot(async (ctx, root) => {
  const errors = [
    { path: "stock.items[0].op", message: "「收盘涨停」不支持比较符 '>='，可用：is" },
    { path: "stock.items[1].param", message: "「近 N 日涨幅」要填参数 N（2 到 60）" },
  ];
  fakePython({ validate: () => ({ ok: true, result: { valid: false, errors, rules: [], rules_text: [] } }) });
  assert.deepEqual(await act(ctx, { action: "save", base_version: 0, tactic: AST }), { ok: false, errors });
  assert.equal(fs.existsSync(path.join(root, "tactics", "tactics.json")), false);
  assert.equal((await tacticsView(ctx)).tactics.length, 0);
}));

test("校验进程没跑成：报错并说明没有保存，不当成通过", async () => withRoot(async (ctx, root) => {
  fakePython({ validate: () => ({ ok: false, error: "进程退出码 1：ModuleNotFoundError" }) });
  await assert.rejects(act(ctx, { action: "save", base_version: 0, tactic: AST }), (e: unknown) => code("tactics_unavailable")(e) && /没有保存.*ModuleNotFoundError/.test((e as Error).message));
  assert.equal(fs.existsSync(path.join(root, "tactics", "tactics.json")), false);
}));

test("保存即新版本：版本只追加，过期的 base_version 被拒", async () => withRoot(async (ctx) => {
  fakePython();
  const first = await create(ctx);
  assert.equal(first.version, 1);
  const second = (await act(ctx, { action: "save", id: first.id, base_version: 1, tactic: { ...AST, name: "首板试验 改" } })) as typeof first;
  assert.equal(second.version, 2);
  const mine = second.view.tactics[0]!;
  assert.deepEqual(mine.versions.map((v) => [v.version, v.name]), [[1, "首板试验"], [2, "首板试验 改"]]);
  assert.equal(mine.name, "首板试验 改");
  assert.equal((mine.versions[1]!.tactic as { default_hold?: number }).default_hold, 10, "存的是 Python 补完默认值后的规则");
  assert.deepEqual(mine.versions[1]!.rules_text, ["【选股范围】独立个股"]);
  assert.equal(mine.last_run, null);
  // 另一个页面还拿着第 1 版在改：不能盖掉第 2 版
  await assert.rejects(act(ctx, { action: "save", id: first.id, base_version: 1, tactic: AST }), code("tactic_conflict"));
  await assert.rejects(act(ctx, { action: "save", id: "00000000-0000-4000-8000-000000000000", base_version: 0, tactic: AST }), /不在了/);
  assert.equal((await tacticsView(ctx)).tactics[0]!.versions.length, 2);
}));

test("排序、启停、删除、预设另存", async () => withRoot(async (ctx, root) => {
  fakePython();
  const a = await create(ctx, { ...AST, name: "甲" });
  const b = await create(ctx, { ...AST, name: "乙" });
  const cloned = (await act(ctx, { action: "clone_preset", preset: "first_board" })) as typeof a;
  assert.deepEqual(cloned.view.tactics.map((t) => [t.name, t.from_preset, t.enabled]), [["甲", null, true], ["乙", null, true], ["首板", "first_board", true]]);
  await assert.rejects(act(ctx, { action: "clone_preset", preset: "no_such" }), /预设战法不存在/);

  const reordered = (await act(ctx, { action: "reorder", ids: [cloned.id, a.id, b.id] })) as { view: TacticsView };
  assert.deepEqual(reordered.view.tactics.map((t) => t.name), ["首板", "甲", "乙"]);
  await assert.rejects(act(ctx, { action: "reorder", ids: [a.id, b.id] }), /刷新后再排/);
  await assert.rejects(act(ctx, { action: "reorder", ids: [a.id, a.id, b.id] }), /刷新后再排/);

  const off = (await act(ctx, { action: "toggle", id: a.id, enabled: false })) as { view: TacticsView };
  assert.equal(off.view.tactics.find((t) => t.id === a.id)!.enabled, false);

  const done = await runOnce(ctx, { tactic_id: a.id });
  assert.equal(fs.existsSync(path.join(root, "tactics", "runs", a.id, `${done.run_id}.json`)), true);
  const removed = (await act(ctx, { action: "delete", id: a.id })) as { view: TacticsView };
  assert.deepEqual(removed.view.tactics.map((t) => t.name), ["首板", "乙"]);
  assert.equal(fs.existsSync(path.join(root, "tactics", "runs", a.id)), false, "回测记录跟着战法一起删");
  await assert.rejects(act(ctx, { action: "run_get", run_id: done.run_id }), code("not_found"));
  await assert.rejects(act(ctx, { action: "nope" }), /不支持/);
}));

test("回测：先返回「在跑」，跑完落盘摘要和完整报告", async () => withRoot(async (ctx, root) => {
  let finish!: (r: PyReply) => void;
  const calls = fakePython({ run: () => new Promise<PyReply>((resolve) => { finish = resolve; }) });
  const t = await create(ctx);
  const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: { ...SETTINGS, ex_right: "drop" } })) as { run_id: string; status: string };
  assert.equal(started.status, "running");
  assert.match(started.run_id, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  const during = await tacticsView(ctx);
  assert.equal(during.tactics[0]!.last_run!.status, "running");
  assert.deepEqual(during.running.map((r) => [r.run_id, r.owner]), [[started.run_id, { kind: "tactic", id: t.id, version: 1 }]]);
  assert.equal(((await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord).report, null);
  // 同一条战法同时只跑一个
  await assert.rejects(act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /正在回测/.test((e as Error).message));
  await assert.rejects(act(ctx, { action: "delete", id: t.id }), code("tactic_busy"));

  finish({ ok: true, result: report(17) });
  await tacticsIdle();
  const request = calls.find((c) => c.action === "run")!;
  assert.deepEqual(request.range, { months: 3 });
  assert.deepEqual([request.commission_bps, request.slippage_pct, request.oos_ratio, request.ex_right], [2.5, 0.1, 0.3, "drop"]);
  assert.equal((request.tactic as { default_hold?: number }).default_hold, 10, "回测用的是存下来的那一版规则");

  const record = (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
  assert.equal(record.status, "done");
  assert.equal((record.stats as { n: number }).n, 17);
  assert.deepEqual([record.default_hold, record.trading_days, record.data_as_of, record.range], [5, 60, "2026-12-02", { start: "2026-09-03", end: "2026-12-02" }]);
  assert.deepEqual((record.report as { samples: unknown[] }).samples, [{ code: "600000" }]);
  assert.equal(record.previous, null);
  assert.ok(record.finished_at);
  const view = await tacticsView(ctx);
  assert.equal(view.running.length, 0);
  assert.deepEqual([view.tactics[0]!.run_count, view.tactics[0]!.last_run!.status], [1, "done"]);
  assert.equal("report" in view.tactics[0]!.last_run!, false, "视图里只带摘要，不带样本明细");
  // 落盘位置与权限
  const file = path.join(root, "tactics", "runs", t.id, `${started.run_id}.json`);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).status, "done");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "tactics", "tactics.json")).mode & 0o777, 0o600);
}));

test("回测被拒绝、出错、进程失败、输出不对：各记各的状态，都不写成完成", async () => withRoot(async (ctx) => {
  let reply: () => PyReply | Promise<PyReply> = () => ({ ok: false, refused: { reason: "面板是空的", remedy: "先回补面板" } });
  fakePython({ run: () => reply() });
  const t = await create(ctx);

  const refused = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([refused.status, refused.refused, refused.error, refused.stats, refused.report], ["refused", { reason: "面板是空的", remedy: "先回补面板" }, null, null, null]);

  reply = () => ({ ok: false, error: "战法回测内部执行失败（KeyError）" });
  const errored = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([errored.status, errored.error, errored.refused, errored.stats], ["failed", "战法回测内部执行失败（KeyError）", null, null]);

  reply = () => { throw new Error("spawn python3 ENOENT"); };
  const crashed = await runOnce(ctx, { tactic_id: t.id });
  assert.equal(crashed.status, "failed");
  assert.match(crashed.error!, /ENOENT/);

  reply = () => ({ ok: true, result: "不是对象" } as unknown as PyReply);
  const garbled = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([garbled.status, garbled.error], ["failed", "输出的形状不对"]);

  reply = () => ({ ok: true, result: { header: {} } });
  const empty = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([empty.status, empty.error, empty.report], ["failed", "回测输出里没有统计结果", null]);

  const listed = ((await act(ctx, { action: "runs", tactic_id: t.id })) as { runs: RunSummary[] }).runs;
  assert.deepEqual(listed.map((r) => r.status), ["failed", "failed", "failed", "failed", "refused"], "新的在前");
  assert.equal(listed.some((r) => r.status === "done"), false);
  // 没有一次跑成：对比上一次没有可比的
  assert.equal(empty.previous, null);
}));

test("真起进程：起不来、退出码非 0、输出不是 JSON 都带原因失败", async () => withRoot(async (ctx, root) => {
  const script = path.join(root, "fake.sh");
  const viaShell = (body: string) => {
    fs.writeFileSync(script, `#!/bin/sh\ncat > /dev/null\n${body}\n`, { mode: 0o755 });
    return tacticsView({ ...ctx, python: script });
  };
  if (process.platform === "win32") return;
  const missing = await tacticsView({ ...ctx, python: path.join(root, "no-such-python") });
  assert.equal(missing.panel, null);
  assert.equal(missing.errors.length, 3);
  assert.match(missing.errors.join("\n"), /指标目录没读到：Python 没起来/);

  const exited = await viaShell("echo boom >&2; exit 3");
  assert.match(exited.errors[0]!, /进程退出码 3：boom/);
  const garbage = await viaShell("echo not-json");
  assert.match(garbage.errors[0]!, /输出不是 JSON：not-json/);
  const good = await viaShell(`echo '{"ok": true, "result": {"empty": true, "indicators": [], "presets": [], "note": ""}}'`);
  assert.deepEqual(good.errors, []);
  assert.equal(good.panel!.empty, true);
}));

test("每条战法只留最近 20 次；对比上一次指向更早的那次完成", async () => withRoot(async (ctx, root) => {
  let n = 0;
  fakePython({ run: () => ({ ok: true, result: report(++n) }) });
  const t = await create(ctx);
  const ids: string[] = [];
  for (let i = 0; i < MAX_RUNS_PER_TACTIC + 2; i++) ids.push((await runOnce(ctx, { tactic_id: t.id })).run_id);
  const dir = path.join(root, "tactics", "runs", t.id);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.equal(files.length, MAX_RUNS_PER_TACTIC);
  assert.equal(files.includes(`${ids[0]}.json`), false, "最旧的文件删掉");
  assert.equal(files.includes(`${ids[1]}.json`), false);
  const listed = ((await act(ctx, { action: "runs", tactic_id: t.id })) as { runs: RunSummary[] }).runs;
  assert.deepEqual(listed.map((r) => r.run_id), ids.slice(2).reverse());
  assert.equal((await tacticsView(ctx)).tactics[0]!.run_count, MAX_RUNS_PER_TACTIC);
  await assert.rejects(act(ctx, { action: "run_get", run_id: ids[0] }), code("not_found"));

  const last = (await act(ctx, { action: "run_get", run_id: ids.at(-1) })) as RunRecord;
  assert.equal(last.previous!.run_id, ids.at(-2));
  assert.deepEqual([(last.stats as { n: number }).n, (last.previous!.stats as { n: number }).n], [22, 21]);
  assert.equal(((await act(ctx, { action: "run_get", run_id: ids[2] })) as RunRecord).previous, null, "留下来的最早一次没有上一次");
}));

test("对比上一次跳过没跑成的；预设也能回测，和我的战法分开记", async () => withRoot(async (ctx, root) => {
  let reply: PyReply = { ok: true, result: report(30) };
  fakePython({ run: () => reply });
  const first = await runOnce(ctx, { preset: "first_board" });
  assert.deepEqual(first.owner, { kind: "preset", id: "first_board", version: null });
  assert.equal(first.name, "首板");
  reply = { ok: false, refused: { reason: "区间在未来", remedy: "改结束日" } };
  await runOnce(ctx, { preset: "first_board" });
  reply = { ok: true, result: report(31) };
  const third = await runOnce(ctx, { preset: "first_board" });
  assert.equal(third.previous!.run_id, first.run_id, "被拒绝的那次不拿来比");
  assert.equal(fs.readdirSync(path.join(root, "tactics", "runs", "preset-first_board")).filter((f) => f.endsWith(".json")).length, 3);
  const view = await tacticsView(ctx);
  assert.deepEqual([view.presets[0]!.run_count, view.presets[0]!.last_run!.run_id, view.tactics.length], [3, third.run_id, 0]);
  await assert.rejects(act(ctx, { action: "run", preset: "nope", settings: SETTINGS }), /预设战法不存在/);
}));

test("记录写着在跑、跑它的进程已经没了：读出来是没跑完，不是完成", async () => withRoot(async (ctx, root) => {
  fakePython();
  const t = await create(ctx);
  const done = await runOnce(ctx, { tactic_id: t.id });
  // 模拟服务在回测中途被关掉：盘上留着 running，锁没人拿
  const storeFile = path.join(root, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(storeFile, "utf8"));
  store.runs[t.id][0] = { ...store.runs[t.id][0], status: "running", finished_at: null, stats: null };
  fs.writeFileSync(storeFile, JSON.stringify(store));
  const file = path.join(root, "tactics", "runs", t.id, `${done.run_id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), status: "running", report: null, stats: null }));
  const view = await tacticsView(ctx);
  assert.deepEqual([view.tactics[0]!.last_run!.status, view.tactics[0]!.last_run!.error, view.running.length], ["failed", "服务中途重启，这次回测没跑完", 0]);
  const record = (await act(ctx, { action: "run_get", run_id: done.run_id })) as RunRecord;
  assert.deepEqual([record.status, record.error], ["failed", "服务中途重启，这次回测没跑完"]);
  // 不挡后面再跑
  assert.equal((await runOnce(ctx, { tactic_id: t.id })).status, "done");
}));

test("同时最多两个回测，第三个被拒并说明", async () => withRoot(async (ctx) => {
  const pending: ((r: PyReply) => void)[] = [];
  fakePython({ run: () => new Promise<PyReply>((resolve) => { pending.push(resolve); }) });
  const [a, b, c] = [await create(ctx), await create(ctx), await create(ctx)];
  await act(ctx, { action: "run", tactic_id: a.id, settings: SETTINGS });
  await act(ctx, { action: "run", tactic_id: b.id, settings: SETTINGS });
  await assert.rejects(act(ctx, { action: "run", tactic_id: c.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /已经有 2 个回测在跑/.test((e as Error).message));
  assert.equal((await tacticsView(ctx)).tactics.find((t) => t.id === c.id)!.last_run, null, "被拒的不留记录");
  while (pending.length < 2) await new Promise((r) => setTimeout(r, 5));
  for (const done of pending) done({ ok: true, result: report() });
  await tacticsIdle();
  assert.equal(((await act(ctx, { action: "run", tactic_id: c.id, settings: SETTINGS })) as { status: string }).status, "running");
  while (pending.length < 3) await new Promise((r) => setTimeout(r, 5));
  pending[2]!({ ok: true, result: report() });
}));

test("回测设置校验", () => {
  assert.deepEqual(checkSettings({ range: { months: 12 } }), { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 });
  assert.deepEqual(checkSettings({ range: { start: "2026-09-01", end: "2026-12-02" }, commission_bps: 0, slippage_pct: 2, oos_ratio: 0, ex_right: "adjust" }),
    { range: { start: "2026-09-01", end: "2026-12-02" }, commission_bps: 0, slippage_pct: 2, oos_ratio: 0, ex_right: "adjust" });
  for (const bad of [
    undefined, {}, { range: { months: 5 } }, { range: { start: "2026-9-1", end: "2026-12-02" } }, { range: { start: "2026-12-02", end: "2026-09-01" } },
    { range: { months: 3 }, commission_bps: 31 }, { range: { months: 3 }, slippage_pct: -0.1 }, { range: { months: 3 }, oos_ratio: 0.6 },
    { range: { months: 3 }, oos_ratio: "0.3" }, { range: { months: 3 }, ex_right: "keep" },
  ]) assert.throws(() => checkSettings(bad), ServiceError, JSON.stringify(bad));
});

test("Python 不可用时视图照常给出我的战法，并写明哪几块没读到", async () => withRoot(async (ctx) => {
  fakePython();
  const t = await create(ctx);
  const down: Handler = () => ({ ok: false, error: "Python 没起来：ENOENT" });
  fakePython({ indicators: down, presets: down, panel_status: () => ({ ok: false, refused: { reason: "面板读不了", remedy: "重建" } }) });
  const view = await tacticsView(ctx);
  assert.deepEqual(view.tactics.map((x) => x.id), [t.id]);
  assert.deepEqual([view.indicators, view.presets, view.panel], [[], [], null]);
  assert.deepEqual(view.errors, ["指标目录没读到：Python 没起来：ENOENT", "预设战法没读到：Python 没起来：ENOENT", "面板状态没读到：面板读不了；重建"]);
}));

test("页面点更新面板：后台跑，成功清掉上次的原因，失败记下原因", async () => withRoot(async (ctx) => {
  let finish!: (r: PyReply) => void;
  const calls = fakePython({ panel_update: () => new Promise<PyReply>((resolve) => { finish = resolve; }) });
  const started = (await act(ctx, { action: "panel_update" })) as { ok: true; view: TacticsView };
  assert.deepEqual([started.view.panel!.updating?.active, started.view.panel!.updating?.action, started.view.panel!.updating?.text], [true, "update", "正在把面板补到最近交易日"]);
  // 已经在更新：再点不报错、不起第二个
  const again = (await act(ctx, { action: "panel_update" })) as { refused: { reason: string; remedy: string } | null };
  assert.match(again.refused!.reason, /正在把面板补到最近交易日，等它结束再更新/);
  assert.equal(calls.filter((c) => c.action === "panel_update").length, 1);
  // stopped 是 {date, reason}：某一天重试后仍下载失败
  finish({ ok: true, result: { fetched: ["2026-12-03"], stopped: { date: "2026-12-04", reason: "ReadTimeout: 下载超时" }, status: { last: "2026-12-03", failed: { "2026-12-04": "ReadTimeout: 下载超时" } } } });
  await tacticsPanelIdle();
  let panel = (await tacticsView(ctx)).panel!;
  assert.equal(panel.updating, null);
  assert.match(panel.update_error!, /停在 2026-12-04：ReadTimeout: 下载超时（面板到 2026-12-03，这次补了 1 天）/);
  assert.equal(panel.update_refused, null);
  assert.ok(panel.update_last_at);

  fakePython();
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  panel = (await tacticsView(ctx)).panel!;
  assert.deepEqual([panel.updating, panel.update_error, panel.last], [null, null, "2026-12-02"]);
}));

test("面板状态原样给页面：已下载、已算好、正在补哪一段；别的进程在写面板时点更新，回那句进度说明、不起新的", async () => withRoot(async (ctx) => {
  const updating = {
    active: true, inferred: false, pid: 77010, since: "2026-12-03T20:37:02+08:00", action: "build", range: { start: "2024-12-02", end: "2026-04-02" },
    phase: "fetch", current: "2025-04-07", text: "另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，正在下载行情，到 2025-04-07）",
  };
  const status = {
    empty: false, first: "2026-04-03", last: "2026-12-03", days: 164, ready: true, files: { first: "2025-04-07", last: "2026-12-03", days: 405 },
    pending: { count: 241, first: "2025-04-07", last: "2026-04-02", reason: "这些日子的行情已经下载，派生数据要等这一轮回补结束后一起算" }, updating,
  };
  const calls = fakePython({ panel_status: () => ({ ok: true, result: status }) });
  const panel = (await tacticsView(ctx)).panel!;
  assert.deepEqual([panel.first, panel.last, panel.days, panel.ready], ["2026-04-03", "2026-12-03", 164, true]);
  assert.deepEqual(panel.files, status.files);
  assert.deepEqual(panel.pending, status.pending);
  assert.deepEqual(panel.updating, updating, "Python 登记的进度原样给页面，不盖成布尔值");
  const clicked = (await act(ctx, { action: "panel_update" })) as { refused: { reason: string; remedy: string } | null; view: TacticsView };
  assert.match(clicked.refused!.reason, /另一个任务正在回补历史 2024-12-02 至 2026-04-02.*等它结束再更新/);
  assert.match(clicked.refused!.remedy, /一次只能有一个任务在写/);
  await tacticsPanelIdle();
  assert.equal(calls.some((c) => c.action === "panel_update"), false);

  // 刚好撞上：状态里还没有、Python 的 panel_update 自己拒绝了 —— 记成被拒绝，不是出错
  fakePython({ panel_update: () => ({ ok: false, refused: { reason: "另一个任务正在补到最近交易日，等它结束再更新", remedy: "面板一次只能有一个任务在写；等它结束后再点一次" } }) });
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  const after = (await tacticsView(ctx)).panel!;
  assert.deepEqual([after.update_error, after.update_refused], [null, { reason: "另一个任务正在补到最近交易日，等它结束再更新", remedy: "面板一次只能有一个任务在写；等它结束后再点一次" }]);
  await assert.rejects(tacticsPanelJob({ ctx, signal }), /面板没补成：另一个任务正在补到最近交易日，等它结束再更新；面板一次只能有一个任务在写/);
}));

test("收盘后的定时任务：补成写一句结果，没补成抛出原因等重试，空面板只说明", async () => withRoot(async (ctx) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_panel_update")!;
  assert.deepEqual([job.at, job.defaultEnabled], ["16:45", true]);
  assert.ok(job.at > FINANCE_SCHEDULE.jobs.find((j) => j.id === "shortline_close_fetch")!.at, "排在短线收盘取数之后（要用当天的涨停池快照）");
  const j = { ctx, signal };

  fakePython();
  assert.deepEqual(await tacticsPanelJob(j), { messages: [], note: "面板已补到 2026-12-03，这次补了 1 天" });

  // 交易日当天的包还没发布：面板没到今天，抛出去等重试；到了今天才算补成
  await assert.rejects(tacticsPanelJob({ ...j, day: "2026-12-04" }), /今天（2026-12-04）的盘后包还没发布，面板只到 2026-12-03/);
  assert.match((await tacticsPanelJob({ ...j, day: "2026-12-03" })).note!, /面板已补到 2026-12-03/);

  // 老写法（日期字符串，原因在 status.failed 里）也还认
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: [], stopped: "2026-12-03", status: { last: "2026-12-02", failed: { "2026-12-03": "下载失败：连不上" } } } }) });
  await assert.rejects(tacticsPanelJob(j), /面板没补成：停在 2026-12-03：下载失败：连不上/);
  assert.match((await tacticsView(ctx)).panel!.update_error!, /连不上/);

  fakePython({ panel_update: () => ({ ok: false, error: "超过 280 秒没跑完，已停止" }) });
  await assert.rejects(tacticsPanelJob(j), /面板没补成：超过 280 秒/);

  const calls = fakePython({ panel_status: () => ({ ok: true, result: { empty: true } }) });
  const empty = await tacticsPanelJob(j);
  assert.match(empty.note!, /面板还是空的/);
  assert.equal(calls.some((c) => c.action === "panel_update"), false, "空面板不去联网");

  fakePython({ panel_status: () => ({ ok: false, error: "Python 没起来" }) });
  await assert.rejects(tacticsPanelJob(j), /面板状态没读到/);
}));

test("战法不进 Agent 的工具目录，也不进台账", async () => {
  const tools = currentPlugin().tools ?? {};
  assert.equal(Object.values(tools).some((t) => t.module.startsWith("backtest.tactics")), false, "登记成工具就会被助手的 list_tools / run_tool 拿到");
  assert.equal(listTools().some((t) => /tactic|战法/.test(`${t.name}${t.label}`)), false);
  await assert.rejects(runTool({ dataRoot: os.tmpdir(), repoRoot: REPO, python: "python3", node: process.execPath }, "tactics", { action: "presets" }), code("not_found"));
  // 规则和模拟统计不是真实成交：没有对应的台账种类，模块也不碰台账
  assert.equal(Object.keys(ledgerKinds({} as ServiceContext)).some((k) => /tactic/.test(k)), false);
  const source = fs.readFileSync(path.join(REPO, "orchestrator", "src", "finance", "tactics.ts"), "utf8");
  assert.doesNotMatch(source, /\bledger[A-Z]\w*\(|from "\.\.\/ledger\.ts"|runTool\(|assistantTools|llm/i);
});

const PY = path.join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
test("真 Python 冒烟：首板预设能校验、能另存为我的战法", { skip: fs.existsSync(PY) ? false : "没有 .venv" }, async () => withRoot(async (base) => {
  const ctx = { ...base, python: PY };
  const view = await tacticsView(ctx);
  assert.deepEqual(view.errors, []);
  assert.ok(view.indicators.length >= 40);
  const preset = view.presets.find((p) => p.id === "first_board")!;
  assert.equal(preset.valid, true);
  assert.equal(view.panel!.empty, true, "临时数据根下面板是空的：Python 读的是交过去的数据根，不是仓库的 .local");
  const cloned = (await act(ctx, { action: "clone_preset", preset: "first_board" })) as { id: string; version: number; view: TacticsView };
  const mine = cloned.view.tactics[0]!;
  assert.deepEqual([mine.name, mine.from_preset, mine.version], ["首板", "first_board", 1]);
  assert.ok(mine.versions[0]!.rules_text.some((line) => line.startsWith("【择股】")));
  const bad = (await act(ctx, { action: "save", id: cloned.id, base_version: 1, tactic: { ...preset.tactic, stock: { mode: "all", items: [{ ind: "zt", op: ">=", value: 1 }] } } })) as { ok: boolean; errors: { path: string; message: string }[] };
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0]!.path, /^stock\.items\[0\]/);
  // 空面板上回测：Python 拒绝，记录是 refused 而不是 done
  const run = await runOnce(ctx, { tactic_id: cloned.id });
  assert.equal(run.status, "refused");
  assert.ok(run.refused!.reason);
}));
