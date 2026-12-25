/**
 * 涨停 / 炸板 / 跌停池换了来源(东财没取到用同花顺、过了东财保留期按同花顺定稿)之后,编排器这边的几处:
 * 逐日比的序列不混同花顺的日子、存过东财定稿的老日子照常取、交易环境里北交所的票在只有沪深的日子不判板位。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { consistencyFor, poolsSaved, thsPoolsNote } from "../src/finance/shortline/history.ts";
import { isBse, poolMeta } from "../src/finance/review_tiers.ts";

const thsPool = { kind: "zt", date: "2026-12-09", source: "ths", complete: false, final: false, scope: "hs", missing_fields: ["hybk", "zbc"],
  notes: ["东财没取到:连接超时,用的同花顺", "连板数按前几个交易日的涨停名单往下数"], label: "涨停池" };

test("用了同花顺名单的读数:说出是哪张池、为什么,东财的不算", () => {
  assert.equal(thsPoolsNote({ extra: { pools: [thsPool] } }), "涨停池:东财没取到:连接超时,用的同花顺;同花顺名单只有沪深,逐日比的序列不混进来");
  assert.equal(thsPoolsNote({ extra: { pools: [{ ...thsPool, source: "em_push2ex" }, { ...thsPool, kind: "yzt", source: "local" }] } }), null);
  assert.equal(thsPoolsNote({ extra: {} }), null);
  assert.equal(thsPoolsNote(null), null);
});

test("过了保留期的日子:名单本机存着就照常取(从存档重算),否则只读缓存;逐日比的读数不认同花顺定稿的,涨停样本只要昨日涨停那一张", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-pools-"));
  try {
    const ctx = { dataRoot: root };
    const save = (ep: string, doc: Record<string, unknown>) => {
      const dir = path.join(root, "shortline", "day-pools", "2026");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `20261103-${ep}.json`), JSON.stringify({ endpoint: ep, date: "20261103", pool: [], ...doc }));
    };
    const D = "2026-11-03", OLDEST = "2026-11-18", daily = "cn_shortline_daily", settled = "cn_shortline_settled";
    assert.deepEqual([daily, settled].map((ep) => poolsSaved(ctx, ep, D)), [false, false]);
    assert.deepEqual(consistencyFor(ctx, settled, D, OLDEST, false), { mode: "cache_only" });
    save("getTopicZTPool", { version: 2, source: "em_push2ex" });
    save("getTopicZBPool", { version: 1 });
    assert.deepEqual([daily, settled].map((ep) => poolsSaved(ctx, ep, D)), [false, false], "昨日涨停池还没存");
    save("getYesterdayZTPool", { version: 2, source: "local" });
    assert.equal(poolsSaved(ctx, daily, D), false, "按同花顺名单算出来的不算东财原生");
    assert.equal(poolsSaved(ctx, settled, D), true, "涨停样本不逐日比,存着就能用");
    assert.deepEqual(consistencyFor(ctx, daily, D, OLDEST, false), { mode: "cache_only" });
    assert.deepEqual(consistencyFor(ctx, settled, D, OLDEST, false), { mode: "prefer_cache" });
    save("getYesterdayZTPool", { version: 3, source: "em_push2ex" });
    assert.deepEqual(["cn_shortline_daily", "cn_shortline_structure", "cn_shortline_facts", settled].map((ep) => poolsSaved(ctx, ep, D)), [true, true, true, true], "哪一版写法都认");
    assert.deepEqual(consistencyFor(ctx, daily, D, OLDEST, false), { mode: "prefer_cache" });
    assert.deepEqual(consistencyFor(ctx, daily, D, OLDEST, true), { mode: "fresh" });
    save("getYesterdayZTPool", { version: 3, source: "em_push2ex", date: "20261104" });
    assert.equal(poolsSaved(ctx, settled, D), false, "文件里写的不是这一天");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("名单原文的来源说明:没有就是东财全市场;同花顺的只有沪深、缺行业", () => {
  assert.deepEqual(poolMeta({ data: { pool: [] } }), { source: "em_push2ex", scope: "all", missing_fields: [], notes: [], complete: true });
  assert.deepEqual(poolMeta({ data: { pool: [] }, pool_meta: thsPool }), { source: "ths", scope: "hs", missing_fields: ["hybk", "zbc"], notes: thsPool.notes, complete: false });
  assert.deepEqual(["920001", "430001", "830001", "600001", "300001", "688001"].map(isBse), [true, true, true, false, false, false]);
});
