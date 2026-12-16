/**
 * 涨停 / 炸板 / 跌停池换了来源(东财没取到用同花顺、过了东财保留期按同花顺定稿)之后,编排器这边的几处:
 * 逐日比的序列不混同花顺的日子、存过东财定稿的老日子照常取、交易环境里北交所的票在只有沪深的日子不判板位。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { consistencyFor, emPoolsSaved, thsPoolsNote } from "../src/finance/shortline/history.ts";
import { boardOf } from "../src/finance/journal/environment.ts";
import { isBse, poolMeta, type ZtStock } from "../src/finance/review_tiers.ts";

const thsPool = { kind: "zt", date: "2026-12-09", source: "ths", complete: false, final: false, scope: "hs", missing_fields: ["hybk", "zbc"],
  notes: ["东财没取到:连接超时,用的同花顺", "连板数按前几个交易日的涨停名单往下数"], label: "涨停池" };

test("用了同花顺名单的读数:说出是哪张池、为什么,东财的不算", () => {
  assert.equal(thsPoolsNote({ extra: { pools: [thsPool] } }), "涨停池:东财没取到:连接超时,用的同花顺;同花顺名单只有沪深,逐日比的序列不混进来");
  assert.equal(thsPoolsNote({ extra: { pools: [{ ...thsPool, source: "em_push2ex" }, { ...thsPool, kind: "yzt", source: "local" }] } }), null);
  assert.equal(thsPoolsNote({ extra: {} }), null);
  assert.equal(thsPoolsNote(null), null);
});

test("过了保留期的日子:本机存过东财原生的三份定稿就照常取,否则只读缓存;同花顺定稿的不算", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-pools-"));
  try {
    const ctx = { dataRoot: root };
    const save = (ep: string, doc: Record<string, unknown>) => {
      const dir = path.join(root, "shortline", "day-pools", "2026");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `20261103-${ep}.json`), JSON.stringify({ endpoint: ep, date: "20261103", pool: [], ...doc }));
    };
    assert.equal(emPoolsSaved(ctx, "2026-11-03"), false);
    save("getTopicZTPool", { version: 2, source: "em_push2ex" });
    save("getTopicZBPool", { version: 1 });
    assert.equal(emPoolsSaved(ctx, "2026-11-03"), false, "昨日涨停池还没存");
    save("getYesterdayZTPool", { version: 2, source: "ths" });
    assert.equal(emPoolsSaved(ctx, "2026-11-03"), false, "同花顺定稿的不算东财原生");
    save("getYesterdayZTPool", { version: 2, source: "em_push2ex" });
    assert.equal(emPoolsSaved(ctx, "2026-11-03"), true);
    assert.deepEqual(consistencyFor("2026-11-03", "2026-11-18", false), { mode: "cache_only" });
    assert.deepEqual(consistencyFor("2026-11-03", "2026-11-18", false, true), { mode: "prefer_cache" });
    assert.deepEqual(consistencyFor("2026-11-03", "2026-11-18", true, true), { mode: "fresh" });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("名单原文的来源说明:没有就是东财全市场;同花顺的只有沪深、缺行业", () => {
  assert.deepEqual(poolMeta({ data: { pool: [] } }), { source: "em_push2ex", scope: "all", missing_fields: [], notes: [], complete: true });
  assert.deepEqual(poolMeta({ data: { pool: [] }, pool_meta: thsPool }), { source: "ths", scope: "hs", missing_fields: ["hybk", "zbc"], notes: thsPool.notes, complete: false });
  assert.deepEqual(["920001", "430001", "830001", "600001", "300001", "688001"].map(isBse), [true, true, true, false, false, false]);
});

test("交易环境:那天的名单只有沪深时北交所的票算没取到,沪深的照常判", () => {
  const zt: ZtStock[] = [{ symbol: "600001", name: "甲", industry: "未分类", boards: 2, first_seal: "09:31:00", broken_times: null }];
  assert.equal(boardOf("920001", zt, [], true).board, "没取到");
  assert.equal(boardOf("920001", zt, []).board, "没碰涨停");
  assert.deepEqual(boardOf("600001", zt, [], true), { board: "2板", boards: 2, first_seal: "09:31:00", broken_times: null, industry: null });
});
