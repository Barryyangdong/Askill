/**
 * 个股档案在页面请求里不等上游:有现成的直接拼、不取数;缺的标「正在取」、后台补,补到就换成有数的;
 * 补不到的如实写「没取到」;给 AI 的资料(wait)照旧等全。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { inHand, pastDay, resetDossierDays } from "../src/finance/shortline/dossier_days.ts";
import { resetIndexDays } from "../src/finance/shortline/index_days.ts";
import { beijingMs } from "../src/finance/shortline/settle_clock.ts";
import { backgroundLane, resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { resetDossierCache, stockShortline } from "../src/finance/shortline/stock_dossier.ts";
import { writeArchive } from "../src/finance/review_archive.ts";
import { fakeUpstream, until, type FakeCtx } from "./helpers/fake_upstream.ts";

const SYM = "300308";
/** 20 个工作日,最后一天 2026-12-04(周五);看的是周六 */
const DAYS: string[] = [];
for (let t = Date.parse("2026-12-04T00:00:00Z"); DAYS.length < 25; t -= 86_400_000) {
  const d = new Date(t); if (d.getUTCDay() % 6) DAYS.unshift(d.toISOString().slice(0, 10));
}
const LAST = DAYS.at(-1)!, WINDOW = DAYS.slice(-20);
const now = new Date("2026-12-05T02:00:00Z");
const none = new AbortController().signal;

const ladder = (day: string, hit = false) => ({ status: "ok", evidence: [{ field: "x", value: 1 }], extra: { result: { date: day, ladder: { available: true,
  levels: hit ? [{ boards: 1, stocks: [{ code: SYM, name: "中际旭创", boards: 1, label: "1板", reason: "CPO", tags: ["CPO"] }] }] : [] } } } });
const block = (id: string, envelope: unknown) => ({ blocks: [{ id, envelope }] });

async function run(fn: (ctx: FakeCtx) => Promise<void>) {
  const ctx = fakeUpstream();
  const reset = () => { resetDossierCache(); resetDossierDays(); resetRefresh(); resetIndexDays(); resetStockCacheMemory(); };
  reset();
  writeStockCache(ctx, null, "index-days", DAYS, beijingMs(LAST, "15:10"));
  try { await fn(ctx); } finally { reset(); ctx.close(); }
}

test("复盘数据仓里都有:一次就齐,一条取数都不发", async () => {
  await run(async (ctx) => {
    for (const d of WINDOW) {
      assert.ok(writeArchive(ctx, "page_shortline_ladder", { date: d }, block("ladder", ladder(d, d === LAST))));
      writeArchive(ctx, "review_dragon", { date: d }, { date: d, rows: [{ symbol: "000001", name: "别的", board: "SZ", pct: 1, span: 1, total: {}, hot: { seats: [] }, institution: {} }] });
    }
    const d = await stockShortline(ctx, { symbol: SYM, date: LAST }, none, now);
    assert.equal(d.stale, undefined);
    assert.deepEqual(d.window, WINDOW);
    assert.equal(d.limit_up_count, 1);
    assert.equal(d.themes[0]!.tag, "CPO");
    assert.ok(!d.gaps.some((g) => /没取到|正在取|没核验/.test(g)), d.gaps.join("|"));
    assert.deepEqual(ctx.calls(), []);
  });
});

test("一份都没有:马上回来,写「正在取」、标 stale,不写成没涨停;后台补到以后就是全的", async () => {
  await run(async (ctx) => {
    ctx.set({ reply: Object.fromEntries(WINDOW.map((d) => [`cn_shortline_board_ladder|${d}`, ladder(d, d === LAST)])) });
    const first = await stockShortline(ctx, { symbol: SYM, date: LAST }, none, now);
    assert.equal(first.stale, true);
    assert.ok(first.days.every((x) => x.missing === `${x.date} 涨停池正在取` && !x.limit_up));
    assert.match(first.gaps.join("|"), /涨停池有 20 天正在取/);
    assert.match(first.gaps.join("|"), /龙虎榜有 20 天正在取/);
    assert.ok(!first.gaps.some((g) => g.includes("没取到")));
    assert.equal(first.sentence, "近 20 个交易日的涨停池正在取");
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "stock-cache", "dossier")), false, "没取全的不存成档案");
    await until(async () => (await stockShortline(ctx, { symbol: SYM, date: LAST }, none, now)).stale !== true, "档案补全");
    const full = await stockShortline(ctx, { symbol: SYM, date: LAST }, none, now);
    assert.equal(full.limit_up_count, 1);
    assert.deepEqual(full.themes.map((t) => [t.tag, t.limit_up, t.rank]), [["CPO", 1, 1]]);
    // 龙虎榜源站没给:补过以后如实写没核验,不一直说正在取
    assert.match(full.gaps.join("|"), /龙虎榜有 20 天没核验/);
    assert.equal(ctx.calls().filter((c) => c.ep === "cn_shortline_board_ladder").length, 20, "每天只取一次");
  });
});

test("给 AI 的资料(wait):等到取全才回", async () => {
  await run(async (ctx) => {
    ctx.set({ reply: Object.fromEntries(WINDOW.map((d) => [`cn_shortline_board_ladder|${d}`, ladder(d, d === LAST)])) });
    const d = await stockShortline(ctx, { symbol: SYM, date: LAST }, none, now, { wait: true });
    assert.equal(d.stale, undefined);
    assert.equal(d.limit_up_count, 1);
  });
});

test("inHand:没取到的记着、到点才再试;补失败不盖掉手上取到过的;盘中存的那天过后要重取", async () => {
  await run(async (ctx) => {
    const root = ctx.dataRoot, day = "2026-12-03", today = "2026-12-04";
    let value: { ok: boolean; n: number } = { ok: false, n: 0 }, calls = 0;
    const src = { load: async () => { calls++; return value; }, good: (v: { ok: boolean }) => v.ok };
    const t0 = Date.now();
    assert.deepEqual(await inHand(root, "dragon", day, today, src, t0), { at: null, pending: true });
    await until(() => calls === 1);
    await new Promise((r) => setTimeout(r, 10));
    const missed = await inHand(root, "dragon", day, today, src, Date.now());
    assert.deepEqual([missed.value, missed.pending], [{ ok: false, n: 0 }, false]);
    resetRefresh();
    value = { ok: true, n: 1 };
    assert.equal((await inHand(root, "dragon", day, today, src, t0 + 31 * 60_000)).pending, true, "半小时后再试,先给手上的");
    await until(async () => (await inHand<typeof value>(root, "dragon", day, today, src)).value?.n === 1);

    // 今天 14:30 存的:今天先用着,第二天不能当那天的定论
    const at = beijingMs(today, "14:30");
    fs.writeFileSync(path.join(root, "shortline", "dossier-days", `ladder2-${today}.json`), JSON.stringify({ at, value: { ok: true, n: 9 }, good: true }));
    value = { ok: false, n: 0 };
    const r = await inHand<typeof value>(root, "ladder", today, "2026-12-05", src, beijingMs("2026-12-05", "10:00"));
    assert.deepEqual(r, { value: { ok: true, n: 9 }, at, pending: true });
    await new Promise((s) => setTimeout(s, 10));
    assert.equal((await inHand<typeof value>(root, "ladder", today, "2026-12-05", src)).value?.n, 9, "补失败留着手上的");
    value = { ok: true, n: 10 };
    assert.equal((await pastDay(root, "ladder", today, src.load, src.good)).n, 10, "等全的那条路也不拿盘中那份当定论");
  });
});

test("backgroundLane:同时最多几件,出错也让出位置", async () => {
  const lane = backgroundLane(2);
  let busy = 0, top = 0;
  const out = await Promise.allSettled(Array.from({ length: 7 }, (_, i) => lane(async () => {
    busy++; top = Math.max(top, busy);
    await new Promise((r) => setTimeout(r, 3));
    busy--;
    if (i === 1) throw new Error("x");
    return i;
  })));
  assert.equal(top, 2);
  assert.equal(out.filter((r) => r.status === "fulfilled").length, 6);
});
