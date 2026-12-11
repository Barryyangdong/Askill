/**
 * 盯盘配置、盯盘异动、消息解读、观察条件、持仓备份换到别的存储后行为一致,原数据目录下不再落这些文件。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import "../src/finance/observation_rules.ts";
import { upsertRecord } from "../src/ledger.ts";
import type { ServiceContext } from "../src/service.ts";
import { setUserStoreBackend, userStore, type UserStore } from "../src/user_store.ts";
import { runView } from "../src/views.ts";
import { evaluateObservations } from "../src/finance/observation_rules.ts";
import { holdingsAct } from "../src/finance/holdings_view.ts";
import { newsDigestAct, readDigests } from "../src/finance/news/digest.ts";
import { loadAlerts, shortlineWatchAlerts } from "../src/finance/shortline/watch.ts";
import { watchConfig, watchConfigAct, watchConfigView } from "../src/finance/shortline/watch_config.ts";
import { watchLayouts, watchLayoutsAct, watchLock, watchLockAct, watchPicks, watchPicksAct } from "../src/finance/shortline/watch_store.ts";

const signal = new AbortController().signal;
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** 数据目录 a 的用户数据改存到另一个临时目录(b)里 */
function swapped(t: { after: (fn: () => void) => void }): { ctx: ServiceContext; alt: UserStore; altRoot: string } {
  const a = tmp("swap-a-"), b = tmp("swap-b-");
  const alt = userStore(b);
  setUserStoreBackend((root) => (path.resolve(root) === path.resolve(a) ? alt : null));
  t.after(() => { setUserStoreBackend(null); fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); });
  return { ctx: { repoRoot: process.cwd(), dataRoot: a, python: "/nonexistent", node: process.execPath }, alt, altRoot: b };
}

test("换存储:封盘、盯盘模版、自选题材、盯盘规则照常读写,原数据目录的 shortline/ 下不落文件", async (t) => {
  const { ctx, altRoot } = swapped(t);
  const td = { is: true, basis: "calendar" as const, note: null };
  const now = new Date("2026-10-12T08:00:00+08:00");
  const v = await watchLockAct(ctx, { action: "lock", minutes: 30, reason: "冷静" }, signal, now, td);
  assert.equal(v.state.locked, true);
  assert.deepEqual((await watchLock(ctx, {}, signal, now, td)).records.map((r) => r.kind), ["temp_lock"]);

  const saved = await watchLayoutsAct(ctx, { action: "save", id: "mine", name: "我的", doc: { items: [{ panel: "status", x: 0, y: 0, w: 24, h: 2 }], links: { 1: "600000" } } }, signal);
  assert.equal(saved.layouts.at(-1)!.version, 1);
  await assert.rejects(watchLayoutsAct(ctx, { action: "save", id: "mine", name: "我的", version: 9, doc: { items: [] } }, signal), /别处改过/);
  assert.deepEqual((await watchLayouts(ctx)).layouts.map((l) => l.id), ["builtin", "mine"]);

  await watchPicksAct(ctx, { action: "save", version: 0, themes: [{ code: "pt01", name: "算力" }] }, signal);
  assert.deepEqual((await watchPicks(ctx)).themes, [{ code: "pt01", name: "算力" }]);

  await watchConfigAct(ctx, { action: "save", config: { gate: { long_min: 3 } } });
  assert.equal((await watchConfig(ctx)).gate.long_min, 3);
  assert.equal((await watchConfigView(ctx)).customized, true);

  assert.equal(fs.existsSync(path.join(ctx.dataRoot, "shortline")), false);
  assert.deepEqual(fs.readdirSync(path.join(altRoot, "shortline")).filter((f) => f.endsWith(".json")).sort(),
    ["watch-config.json", "watch-layouts.json", "watch-lock.json", "watch-picks.json"]);
  await watchConfigAct(ctx, { action: "reset" });
  assert.equal((await watchConfigView(ctx)).customized, false);
});

test("换存储:盯盘异动从记录流读,原数据目录下没有 shortline/alerts", async (t) => {
  const { ctx, alt } = swapped(t);
  const row = { ts: "10:00:00", code: "000001", name: "甲", kind: "急拉", change_pct: 3, price: 10, pct: 5, msg: "甲 3 分钟涨 3%", sources: ["holdings"] };
  await alt.streams.append("watch-alerts", "2026-10-12", [JSON.stringify(row), "坏行"]);
  assert.deepEqual((await loadAlerts(ctx.dataRoot, "2026-10-12")).map((a) => [a.code, a.sources]), [["000001", ["持仓"]]]);
  const view = await shortlineWatchAlerts(ctx, { date: "2026-10-12" }, signal, new Date("2026-10-12T12:00:00+08:00"));
  assert.equal(view.alerts.length, 1);
  assert.equal(fs.existsSync(path.join(ctx.dataRoot, "shortline", "alerts")), false);
});

test("换存储:消息解读的新版本存进别的存储,原数据目录的 news/ 下没有 digest 文件", async (t) => {
  const { ctx, altRoot } = swapped(t);
  const day = "2026-12-04";
  fs.mkdirSync(path.join(ctx.dataRoot, "news"), { recursive: true });
  const item = { id: "a", time: `${day} 10:00:00`, source: "财联社", title: "央行开展2000亿元逆回购操作", content: "", url: "", important: false, also: [], src_themes: [], src_stocks: [] };
  fs.writeFileSync(path.join(ctx.dataRoot, "news", `flash-${day}.json`), JSON.stringify({ schema: 1, day, updated_at: "", items: [item] }));
  const turn = (() => ({ fingerprint: "f", brain: "测试", turn: async () => "- 央行开展2000亿元逆回购 [消息:1]" })) as never;
  const [v1, v2] = await Promise.all([1, 2].map(() => newsDigestAct(ctx, { action: "start", day, window: "session" }, signal, turn)));
  assert.deepEqual((await readDigests(ctx, day)).map((x) => x.id).sort(), [v1!.id, v2!.id].sort(), "同时生成完的两版都留下");
  assert.deepEqual(fs.readdirSync(path.join(ctx.dataRoot, "news")), [`flash-${day}.json`]);
  assert.equal(fs.existsSync(path.join(altRoot, "news", `digest-${day}.json`)), true);
});

test("换存储:观察条件的待投递提醒和核验结果读写别的存储,原数据目录下不落 observation 文件", async (t) => {
  const { ctx, alt, altRoot } = swapped(t);
  const reason = "条件命中:测试";
  const c = await upsertRecord(ctx.dataRoot, "criterion", { symbol: "600000", type: "decision_point", statement: "核对公告", status: "met", verdict_note: reason });
  await alt.docs.put("observation-notices", "observation-notices", JSON.stringify([{ id: c.id, symbol: "600000", statement: "核对公告", reason }]));
  await alt.docs.put("observation-checks", "observation-checks", JSON.stringify({ [c.id]: { status: "waiting" } }));
  await evaluateObservations(ctx, signal);
  assert.equal((await alt.docs.get("observation-notices", "observation-notices"))!.body, "[]", "投递过的从队列里拿掉");
  assert.deepEqual(await runView(ctx, "observation_checks", {}, signal), { [c.id]: { status: "waiting" } });
  for (const f of ["observation-checks.json", "observation-notices.json", "observation-events.jsonl"]) assert.equal(fs.existsSync(path.join(ctx.dataRoot, f)), false, f);
  assert.equal(fs.existsSync(path.join(altRoot, "observation-notices.json")), true);
});

test("换存储:导入流水前的备份写进别的存储,原数据目录的 ledger/ 下没有备份文件夹", async (t) => {
  const { ctx, altRoot } = swapped(t);
  const now = new Date("2026-10-09T08:00:00Z");
  const rows = [{ symbol: "000858", type: "buy", date: "2025-02-03", shares: 100, price: 130 }];
  const out = (await holdingsAct(ctx, { action: "import", rows, method: "fifo" }, signal, now)) as { imported: { backup: string; imported: number } };
  assert.deepEqual([out.imported.backup, out.imported.imported], ["ledger/持仓导入备份-2026-10-09", 1]);
  const again = (await holdingsAct(ctx, { action: "import", rows: [{ ...rows[0], date: "2025-02-04" }], method: "fifo" }, signal, now)) as { imported: { backup: string } };
  assert.match(again.imported.backup, /^ledger\/持仓导入备份-2026-10-09-\d{6}$/, "同一天已有就加时分秒");
  assert.deepEqual(fs.readdirSync(path.join(altRoot, out.imported.backup)).sort(), ["README.md", "position.json", "trade.json"]);
  const ledgerDir = path.join(ctx.dataRoot, "ledger");
  assert.deepEqual(fs.existsSync(ledgerDir) ? fs.readdirSync(ledgerDir).filter((f) => f.includes("备份")) : [], []);
});
