/** 往日的涨停名单重取一遍、变了的日子跟着重算(pool_recheck.ts)。全程不联网:取数层、重算都换成假的。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import type { ServiceContext } from "../src/service.ts";
import { daysToRedo, oldPools, RECHECK_TRIES, recheckPools, REDO_TRIES, type RecheckDeps } from "../src/finance/pool_recheck.ts";
import { poolDir, poolsRedoneAt } from "../src/finance/shortline/pool_marks.ts";

const signal = new AbortController().signal;
/** 2026-12-14(周一)起的两周 */
const DATES = ["14", "15", "16", "17", "18", "21", "22", "23", "24", "25"].map((d) => `2026-12-${d}`);
const NIGHT = new Date("2026-12-25T21:00:00+08:00");
const iso = (d8: string) => `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6)}`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-recheck-"));
  const ctx = { repoRoot: "/x", dataRoot: root, python: "false", node: process.execPath } as ServiceContext;
  const put = (d8: string, endpoint: string, doc: Record<string, unknown>) => {
    fs.mkdirSync(poolDir(root, d8.slice(0, 4)), { recursive: true });
    fs.writeFileSync(poolDir(root, d8.slice(0, 4), `${d8}-${endpoint}.json`), JSON.stringify({ endpoint, date: d8, pool: [], ...doc }));
  };
  const mark = (kind: "fixed" | "redone", d8: string, at: string) => {
    fs.mkdirSync(poolDir(root, kind), { recursive: true });
    fs.writeFileSync(poolDir(root, kind, d8), at);
  };
  const asked: string[] = [], redone: string[] = [];
  let open = true;
  const deps: RecheckDeps = {
    tradingDates: DATES, now: NIGHT, windowOpen: () => open,
    redo: async (day, mode) => { redone.push(`${day} ${mode}`); return true; },
    // 取数层做的事:重取、换成第 3 版
    fetch: (async (_ctx: unknown, req: { endpoint: string; args: { date: string }; consistency: unknown }) => {
      asked.push(`${req.args.date} ${req.endpoint}`);
      assert.deepEqual(req.consistency, { mode: "fresh" });
      put(req.args.date, { em_zt_pool: "getTopicZTPool", em_zb_pool: "getTopicZBPool", em_dt_pool: "getTopicDTPool", em_yzt_pool: "getYesterdayZTPool" }[req.endpoint]!, { version: 3, source: "em_push2ex" });
      return {} as never;
    }) as unknown as RecheckDeps["fetch"],
  };
  /** 一直做到没事可做 */
  const run = async (d: RecheckDeps = deps) => { let n = 0; while (await recheckPools(ctx, signal, d)) if (++n > 40) throw new Error("停不下来"); };
  return { root, ctx, put, mark, asked, redone, deps, run, close: () => { open = false; }, reopen: () => { open = true; }, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("挑按老办法存的:东财的第 1、2 版;同花顺、本机推算的和新写法的不动;新的在前", () => {
  const s = setup();
  try {
    s.put("20261215", "getTopicZTPool", { version: 1 });
    s.put("20261224", "getYesterdayZTPool", { version: 2, source: "em_push2ex" });
    s.put("20261224", "getTopicZBPool", { version: 2, source: "ths" });
    s.put("20261224", "getTopicDTPool", { version: 2, source: "local" });
    s.put("20261225", "getTopicZTPool", { version: 3, source: "em_push2ex" });
    fs.mkdirSync(poolDir(s.root, "pending"), { recursive: true });
    fs.writeFileSync(poolDir(s.root, "pending", "20261224-getTopicZTPool.json"), JSON.stringify({ version: 2, source: "em_push2ex" }));
    assert.deepEqual(oldPools(s.root), [{ endpoint: "em_yzt_pool", date: "20261224" }, { endpoint: "em_zt_pool", date: "20261215" }]);
  } finally { s.done(); }
});

test("全新安装:没有老名单,什么都不做,以后也不再扫", async () => {
  const s = setup();
  try {
    await s.run();
    assert.deepEqual([s.asked, s.redone], [[], []]);
    s.put("20261224", "getTopicZTPool", { version: 2, source: "em_push2ex" });
    await s.run();
    assert.deepEqual(s.asked, []);
  } finally { s.done(); }
});

test("取完再重算:变了的日子从早到晚各重算一次、记下时刻,之后的日子只重算多日块;还没定稿的先不动", async () => {
  const s = setup();
  try {
    for (const d of ["20261221", "20261222"]) s.put(d, "getTopicZTPool", { version: 2, source: "em_push2ex" });
    const fetch = s.deps.fetch!;
    // 12-22 的名单变了:取数层记下那天和后两个交易日
    const deps: RecheckDeps = { ...s.deps, fetch: (async (c: never, r: { args: { date: string } }) => {
      if (r.args.date === "20261222") for (const d of ["20261222", "20261223", "20261224"]) s.mark("fixed", d, "2026-12-25T13:00:00+08:00");
      return fetch(c, r as never);
    }) as unknown as RecheckDeps["fetch"] };
    await s.run(deps);
    assert.deepEqual(s.asked, ["20261222 em_zt_pool", "20261221 em_zt_pool"]);
    assert.deepEqual(s.redone, ["2026-12-22 redo_pools", "2026-12-23 redo_pools", "2026-12-24 redo_pools", "2026-12-25 redo_after"]);
    assert.deepEqual(daysToRedo(s.root), []);
    assert.ok(poolsRedoneAt(s.root, "2026-12-22") > Date.now() - 60_000 && poolsRedoneAt(s.root, "2026-12-21") === 0);
    assert.ok(poolsRedoneAt(s.root) >= poolsRedoneAt(s.root, "2026-12-24"));
    await s.run(deps);
    assert.equal(s.redone.length, 4, "做完就没事了");

    // 后来又换过一次(页面用到时取数层自己换的):再跟着重算。今天 20:00 前没定稿,等定稿了再做
    s.mark("fixed", "20261225", "2030-01-01T00:00:00+08:00");
    await s.run({ ...deps, now: new Date("2026-12-25T18:00:00+08:00") });
    assert.equal(s.redone.length, 4);
    assert.deepEqual(daysToRedo(s.root), ["2026-12-25"]);
    assert.equal(await recheckPools(s.ctx, signal, deps), true);
    assert.equal(s.redone.at(-1), "2026-12-25 redo_pools");
  } finally { s.done(); }
});

test("有几张没取到:先不重算,过一会儿再取;一天扫满几遍还没取到的留到明天,变了的先算", async () => {
  const s = setup();
  try {
    s.put("20261221", "getTopicZTPool", { version: 2, source: "em_push2ex" });
    s.mark("fixed", "20261222", "2026-12-25T13:00:00+08:00");
    const down: RecheckDeps = { ...s.deps, fetch: (async (_c: unknown, r: { args: { date: string } }) => { s.asked.push(r.args.date); throw new Error("连不上"); }) as unknown as RecheckDeps["fetch"] };
    for (let i = 1; i < RECHECK_TRIES; i++) assert.equal(await recheckPools(s.ctx, signal, down), false);
    assert.deepEqual(s.redone, []);
    await s.run(down);
    assert.equal(s.asked.length, RECHECK_TRIES);
    assert.equal(s.redone[0], "2026-12-22 redo_pools");
    await s.run({ ...s.deps, now: new Date("2026-12-26T10:00:00+08:00") });
    assert.equal(s.asked.length, RECHECK_TRIES + 1, "第二天接着取");
  } finally { s.done(); }
});

test("重算没齐的再做一遍,还没齐就算了(源站早不给的日子);做到一半到了交易时段的不算做过", async () => {
  const s = setup();
  try {
    s.mark("fixed", "20261224", "2026-12-25T13:00:00+08:00");
    const partly: RecheckDeps = { ...s.deps, redo: async (day, mode) => { s.redone.push(`${day} ${mode}`); return false; } };
    const cut: RecheckDeps = { ...s.deps, redo: async (day, mode) => { s.redone.push(`${day} ${mode}`); s.close(); return false; } };
    assert.equal(await recheckPools(s.ctx, signal, cut), false);
    assert.deepEqual(daysToRedo(s.root), ["2026-12-24"]);
    s.reopen(); s.redone.length = 0;
    await s.run(partly);
    assert.deepEqual(s.redone, [...Array(REDO_TRIES).fill("2026-12-24 redo_pools"), "2026-12-25 redo_after"]);
    assert.deepEqual(daysToRedo(s.root), []);
  } finally { s.done(); }
});

test("交易日历里没有的日子不碰", async () => {
  const s = setup();
  try {
    s.mark("fixed", "20261001", "2026-12-25T13:00:00+08:00");
    await s.run();
    assert.deepEqual([s.redone, daysToRedo(s.root)], [[], [iso("20261001")]]);
  } finally { s.done(); }
});
