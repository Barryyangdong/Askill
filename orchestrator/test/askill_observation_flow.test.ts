import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "../src/finance/register.ts";
import "../src/finance/watchlist.ts";
import "../src/finance/observation_rules.ts";
import { runViewAction } from "../src/views.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { upsertRecord, listRecords, LedgerError } from "../src/ledger.ts";
import { judgedRecord } from "../../desktop/src/verticals/finance/lib/verdicts.ts";
import { dueTasks } from "../../desktop/src/verticals/finance/lib/homeTasks.ts";

test("观察保存→关联条件→首页到期→人工回看持久化闭环（隔离临时台账）", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-observation-"));
  t.after(() => { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true }); });
  const card = await upsertRecord(root, "thesis", { symbol: "600000", title: "测试观察", statement: "核对已披露事实", note: "测试依据", review_by: "2026-11-15", status: "active" });
  const condition = await upsertRecord(root, "criterion", { symbol: "600000", thesis_id: card.id, type: "decision_point", statement: "核对公告", due: "2026-11-15", status: "pending" });
  assert.equal((await listRecords(root, "criterion"))[0]?.thesis_id, card.id);
  assert.equal(dueTasks({ thesis: (await listRecords(root, "thesis")), criterion: (await listRecords(root, "criterion")) }, "2026-11-15").length, 2);
  await upsertRecord(root, "criterion", judgedRecord(condition, "met", "已核对原始公告", "2026-11-15"));
  const reread = await listRecords(root, "criterion");
  assert.equal(reread[0]?.verdict_note, "已核对原始公告");
  assert.equal(reread[0]?.thesis_id, card.id);
  assert.equal(dueTasks({ criterion: reread }, "2026-11-15").length, 0);
  await assert.rejects(() => upsertRecord(root, "criterion", { symbol: "600000", type: "decision_point", statement: "无效日期", due: "2026-02-31" }), LedgerError);
  assert.equal((await listRecords(root, "criterion")).length, 1);
  for (const status of ["paused", "closed", "active"]) {
    await upsertRecord(root, "thesis", { id: card.id, symbol: "600000", title: "已修订的观察", statement: "补充核对理由", note: "补充来源", review_by: "2026-11-15", status });
    assert.equal((await listRecords(root, "thesis")).length, 1);
    assert.equal((await listRecords(root, "thesis"))[0]?.status, status);
    assert.equal((await listRecords(root, "criterion"))[0]?.status, "met");
    assert.equal((await listRecords(root, "criterion"))[0]?.thesis_id, card.id);
    assert.equal((await listRecords(root, "criterion"))[0]?.verdict_note, "已核对原始公告");
  }
});

function isolated(t: { after: (fn: () => void) => void }): ServiceContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-records-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { dataRoot: root, repoRoot: root, python: "", node: process.execPath };
}

test("两个窗口按代码交错增删与重试，旧重复记录保留各自备注，删同一代码一次生效", async t => {
  const ctx = isolated(t);
  const change = (action: string, ...symbols: string[]) =>
    runViewAction(ctx, "watchlist", { action, symbols }, new AbortController().signal);
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600000", note: "旧备注甲" } });
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600000", note: "旧备注乙" } });
  await Promise.all([change("add", "600001"), change("add", "600002"), change("add", "sh600001")]);
  await change("add", "600000");
  assert.deepEqual((await listRecords(ctx.dataRoot, "watch")).filter(r => r.symbol === "600000").map(r => r.note), ["旧备注甲", "旧备注乙"]);
  await Promise.all([change("remove", "sh600000"), change("add", "600003")]);
  await change("remove", "600000");
  assert.deepEqual((await listRecords(ctx.dataRoot, "watch")).map(r => r.symbol), ["600001", "600002", "600003"]);
  await assert.rejects(change("replace", "600007", "?"), /有效的股票代码/);
  assert.equal((await listRecords(ctx.dataRoot, "watch")).length, 3);
  await change("replace", "600002");
  assert.deepEqual((await listRecords(ctx.dataRoot, "watch")).map(r => r.symbol), ["600002"]);
});

test("观察正文旧版本不能覆盖新稿；停止只改状态，旧请求重试保留同一版本", async t => {
  const ctx = isolated(t);
  const edit = (record: Record<string, unknown>) => ledgerUpsert(ctx, { kind: "criterion", record });
  const original = await edit({ symbol: "600000", type: "decision_point", statement: "旧稿" });
  const saved = await edit({ ...original, statement: "新稿" });
  assert.notEqual(saved.updated_at, original.updated_at);
  await assert.rejects(() => edit({ ...original, status: "dropped" }), /最新记录/);
  await assert.rejects(() => edit({ ...original, updated_at: undefined, statement: "无版本" }), /原版本/);
  assert.equal((await edit({ ...original, statement: "新稿" })).updated_at, saved.updated_at);
  const stop = () => runViewAction(ctx, "observation_checks", { action: "stop", id: original.id }, new AbortController().signal);
  await stop();
  const stopped = (await listRecords(ctx.dataRoot, "criterion"))[0]!;
  assert.deepEqual([stopped.statement, stopped.status], ["新稿", "dropped"]);
  await stop();
  assert.deepEqual((await listRecords(ctx.dataRoot, "criterion"))[0], stopped);
  await assert.rejects(() => edit({ ...saved, statement: "迟到正文" }), /已变更/);
  await edit({ ...stopped, status: "met" });
  await assert.rejects(stop(), /已判定/);
});
