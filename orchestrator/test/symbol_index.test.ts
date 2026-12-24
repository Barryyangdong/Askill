import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildSymbolIndex, currentSymbolIndex, FUNDS_STALE_MS, publishSymbolIndex, refreshSymbolIndex, resetSymbolIndex,
  STOCKS_STALE_MS, symbolIndexDeps, symbolIndexView, type SymbolIndexBody,
} from "../src/finance/symbol_index.ts";
import { registeredBackgroundServices } from "../src/background_services.ts";
import { listViews, runView } from "../src/views.ts";
import { userCtx } from "./helpers/mentor_world.ts";

type Stock = { symbol: string; name: string; amount?: number };
const stocks = (n: number): Stock[] => Array.from({ length: n }, (_, i) => ({ symbol: `sh${String(600000 + i)}`, name: `股票${i}` }));
const funds = (n: number, base = 510000): Stock[] => Array.from({ length: n }, (_, i) => ({ symbol: `sh${String(base + i)}`, name: `基金${i}ETF`, amount: i }));
const rowsOf = (b: SymbolIndexBody) => { const codes = b.codes.split("\n"), names = b.names.split("\n"); return codes.map((code, i) => ({ code, name: names[i], kind: b.kinds[i] })); };
const T0 = Date.now();
const SOLO = {}, API = { VRA_BACKGROUND_PROCESS: "separate" };

/** 把取名单的入口换成假的，记下取了哪几个节点 */
function fakeFetch(t: test.TestContext, reply: (node: string) => Stock[]) {
  const seen: string[] = [];
  const real = symbolIndexDeps.fetchInventory;
  symbolIndexDeps.fetchInventory = async (_ctx, _signal, _fetch, node = "hs_a") => { seen.push(node); const list = reply(node); return { stocks: list, total: list.length }; };
  resetSymbolIndex();
  t.after(() => { symbolIndexDeps.fetchInventory = real; resetSymbolIndex(); });
  return seen;
}
/** 假装全市场扫描取过名单 */
function seedScan(root: string, list: Stock[], at: string, amounts: Record<string, number> = {}, expected = list.length) {
  const quotes = Object.entries(amounts).map(([symbol, amount]) => ({ symbol, name: "", amount }));
  fs.writeFileSync(path.join(root, "market-scan.json"), JSON.stringify({ day: at.slice(0, 10), inventory_at: at, expected, stocks: list, quotes }));
}

test("名单：名称去掉空格、全角转半角；同一个代码只留一条；股票在前按成交额排，基金在后", () => {
  const body = buildSymbolIndex(
    [{ symbol: "sz000002", name: "万  科Ａ" }, { symbol: "sh600519", name: "贵州茅台" }, { symbol: "sh600519", name: "重复的" }, { symbol: "bj920001", name: "北交样例" }, { symbol: "hk00700", name: "不是六位代码" }, { symbol: "sz000003", name: " " }],
    [{ symbol: "sh510300", name: "沪深300ETF", amount: 5 }, { symbol: "sz159915", name: "创业板ETF", amount: 9 }, { symbol: "sh600519", name: "和股票撞代码" }],
    "2026-12-24T01:20:00.000Z",
    new Map([["sh600519", 9e9], ["sz000002", 3e9]]),
  );
  assert.deepEqual(rowsOf(body), [
    { code: "600519", name: "贵州茅台", kind: "s" }, { code: "000002", name: "万科A", kind: "s" }, { code: "920001", name: "北交样例", kind: "s" },
    { code: "159915", name: "创业板ETF", kind: "f" }, { code: "510300", name: "沪深300ETF", kind: "f" },
  ]);
  assert.equal(body.count, 5);
  assert.equal(body.as_of, "2026-12-24T01:20:00.000Z");
});

test("名单：版本只跟代码和名称走 —— 成交额变了、顺序变了不换版本，改名或上新才换", () => {
  const list = [{ symbol: "sh600519", name: "贵州茅台" }, { symbol: "sz000001", name: "平安银行" }];
  const a = buildSymbolIndex(list, [], null, new Map([["sh600519", 9]]));
  const b = buildSymbolIndex([...list].reverse(), [], "2026-12-25T00:00:00Z", new Map([["sz000001", 9]]));
  assert.equal(a.version, b.version);
  assert.notEqual(a.codes, b.codes, "顺序确实不一样");
  assert.match(a.version, /^[0-9a-f]{16}$/);
  assert.notEqual(buildSymbolIndex([{ symbol: "sh600519", name: "茅台改名" }, list[1]!], []).version, a.version);
  assert.notEqual(buildSymbolIndex([...list, { symbol: "sh688001", name: "新上市" }], []).version, a.version);
  assert.notEqual(buildSymbolIndex(list, [{ symbol: "sh510300", name: "沪深300ETF" }]).version, a.version);
});

test("名单：视图和后台服务都登记了", () => {
  assert.ok(listViews().some((v) => v.id === "symbol_index"));
  assert.ok(registeredBackgroundServices().includes("finance-symbol-index"));
});

test("名单（接口和后台同一个进程）：一份都没有时这次请求等着取完；再来不重取；带着版本来只回「没变」", async (t) => {
  const ctx = userCtx(t);
  const seen = fakeFetch(t, (node) => (node === "hs_a" ? stocks(1200) : node === "etf_hq_fund" ? funds(320) : funds(60, 160000)));
  const first = await symbolIndexView(ctx, {}, T0, SOLO) as SymbolIndexBody;
  assert.deepEqual(seen, ["hs_a", "etf_hq_fund", "lof_hq_fund"]);
  assert.equal(first.count, 1200 + 320 + 60);
  assert.equal(first.kinds, "s".repeat(1200) + "f".repeat(380));
  assert.equal(first.codes.split("\n")[1200], "510319", "基金按成交额从大到小");
  const again = await symbolIndexView(ctx, {}, T0 + 5_000, SOLO) as SymbolIndexBody;
  assert.equal(again.version, first.version);
  assert.equal(seen.length, 3, "名单还新，不重取");
  assert.deepEqual(await symbolIndexView(ctx, { v: first.version }, T0 + 6_000, SOLO), { version: first.version, unchanged: true });
  assert.equal(((await symbolIndexView(ctx, { v: "old" }, T0 + 7_000, SOLO)) as SymbolIndexBody).count, first.count, "版本对不上给整份");
  assert.deepEqual(await runView(ctx, "symbol_index", { v: first.version }, AbortSignal.timeout(5_000)), { version: first.version, unchanged: true });
});

test("名单：全市场扫描取过的 A 股名单直接用、按扫描的成交额排，只另取场内基金；基金过了 20 小时才重取", async (t) => {
  const ctx = userCtx(t);
  seedScan(ctx.dataRoot, stocks(1100), new Date(T0 - 3_600_000).toISOString(), { sh600007: 5e8, sh600003: 9e8 });
  const seen = fakeFetch(t, (node) => (node === "etf_hq_fund" ? funds(320) : []));
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0);
  assert.deepEqual(seen, ["etf_hq_fund", "lof_hq_fund"], "A 股名单扫描刚取过，不重复取");
  const body = currentSymbolIndex(ctx, T0, SOLO)!;
  assert.equal(body.count, 1100 + 320);
  assert.deepEqual(body.codes.split("\n").slice(0, 3), ["600003", "600007", "600000"]);
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + FUNDS_STALE_MS - 60_000);
  assert.equal(seen.length, 2, "还没到 20 小时");
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + FUNDS_STALE_MS + 60_000);
  assert.deepEqual(seen.slice(2), ["etf_hq_fund", "lof_hq_fund"]);
});

test("名单：扫描的名单超过 3 天没更新就自己取 A 股；没取成、取到半份都留着旧的", async (t) => {
  const ctx = userCtx(t);
  seedScan(ctx.dataRoot, stocks(1100), new Date(T0 - STOCKS_STALE_MS - 3_600_000).toISOString());
  let mode: "half" | "fail" | "ok" = "half";
  const seen = fakeFetch(t, (node) => {
    if (node !== "hs_a") { if (mode !== "ok") throw new Error("源站没连上"); return node === "etf_hq_fund" ? funds(320) : []; }
    if (mode === "fail") throw new Error("源站没连上");
    return stocks(mode === "half" ? 400 : 1300);
  });
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0);
  assert.equal(currentSymbolIndex(ctx, T0, SOLO)!.count, 1100, "半份名单不收，基金没取成也不耽误 A 股");
  mode = "fail";
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + 1_000);
  assert.equal(currentSymbolIndex(ctx, T0 + 120_000, SOLO)!.count, 1100);
  mode = "ok";
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + 2_000);
  assert.equal(currentSymbolIndex(ctx, T0 + 240_000, SOLO)!.count, 1300 + 320);
  assert.ok(seen.filter((n) => n === "hs_a").length === 3);
});

test("名单：扫描那份缺了一页(比源站报的总数少)就自己取一份全的来用；扫描补全以后又用回扫描的", async (t) => {
  const ctx = userCtx(t);
  seedScan(ctx.dataRoot, stocks(1100), new Date(T0 - 60_000).toISOString(), {}, 1200);
  let own = 1150;
  const seen = fakeFetch(t, (node) => (node === "hs_a" ? stocks(own) : node === "etf_hq_fund" ? funds(320) : []));
  symbolIndexDeps.fetchInventory = ((inner) => async (...args) => { const r = await inner(...args); return args[3] && args[3] !== "hs_a" ? r : { ...r, total: 1200 }; })(symbolIndexDeps.fetchInventory);
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0);
  assert.equal(currentSymbolIndex(ctx, T0, SOLO)!.count, 1150 + 320, "自己取的也缺页，但比手上的多：先用多的");
  own = 1200;
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + 1_000);
  assert.equal(currentSymbolIndex(ctx, T0 + 120_000, SOLO)!.count, 1200 + 320, "还不全就接着取，取全了用全的");
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0 + 2_000);
  assert.equal(seen.filter((n) => n === "hs_a").length, 2, "手上有全的了，不再取");
  // 扫描下一轮补全了：用回更新的那份
  seedScan(ctx.dataRoot, stocks(1201), new Date(T0 + 3_000).toISOString(), {}, 1201);
  assert.equal(currentSymbolIndex(ctx, T0 + 240_000, SOLO)!.count, 1201 + 320);
});

test("名单（后台在别的进程）：接口进程不取数，只读后台存好的那一份；还没有就回空名单", async (t) => {
  const ctx = userCtx(t);
  const seen = fakeFetch(t, (node) => (node === "hs_a" ? stocks(1200) : node === "etf_hq_fund" ? funds(320) : []));
  const empty = await symbolIndexView(ctx, {}, T0, API) as SymbolIndexBody;
  assert.deepEqual([empty.version, empty.count, empty.codes], ["", 0, ""]);
  assert.equal(seen.length, 0, "接口进程不取数");
  // 后台进程那一趟：取名单、整理好存下来
  await refreshSymbolIndex(ctx, AbortSignal.timeout(5_000), T0);
  assert.equal(publishSymbolIndex(ctx, T0), true);
  assert.equal(publishSymbolIndex(ctx, T0 + 1_000), false, "内容没变不重写");
  assert.equal((fs.statSync(path.join(ctx.dataRoot, "symbol-index", "index.json")).mode & 0o777), 0o600);
  assert.equal(((await symbolIndexView(ctx, {}, T0 + 30_000, API)) as SymbolIndexBody).count, 0, "一分钟内不重复去看文件");
  const body = await symbolIndexView(ctx, {}, T0 + 90_000, API) as SymbolIndexBody;
  assert.equal(body.count, 1200 + 320);
  assert.deepEqual(await symbolIndexView(ctx, { v: body.version }, T0 + 91_000, API), { version: body.version, unchanged: true });
  assert.equal(seen.length, 3, "接口进程自始至终没取数");
});
