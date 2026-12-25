/**
 * 档案用的全市场按天读数(dossier_days.ts):过去的日子存盘、重启后直接读;取不到的隔 PAST_MISS_MS 才再试;
 * 今天的先给手上那份、旧了后台补;同一份同时只取一次。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { MISS_RETRY_MS, PAST_MISS_MS, TODAY_FRESH_MS, TODAY_SERVE_MS, finalFrom, inHand, pastDay, pastDayRead, resetDossierDays, todayInput } from "../src/finance/shortline/dossier_days.ts";
import { LABELS_VERSION } from "../src/finance/shortline/dragon_review.ts";
import { resetRefresh } from "../src/finance/shortline/stale_refresh.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-ddays-"));

test("过去的日子:取到一次就存盘,重启(清内存)后不再去取;同时来的只取一次", async () => {
  const root = tmp();
  let calls = 0;
  const load = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { ok: true as const, n: 5 }; };
  try {
    const [a, b] = await Promise.all([pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok), pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok)]);
    assert.deepEqual(a, { ok: true, n: 5 });
    assert.deepEqual(b, a);
    assert.equal(calls, 1);
    resetDossierDays();
    assert.deepEqual(await pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok), { ok: true, n: 5 });
    assert.equal(calls, 1, "重启后读盘");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("过去的日子取不到:记下来,PAST_MISS_MS 内不再去源站白等,过了再试", async () => {
  const root = tmp();
  let calls = 0;
  const load = async () => { calls++; return { ok: false as const, reason: "源站只留三周" }; };
  const t0 = Date.parse("2026-12-10T02:00:00Z");
  try {
    await pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok, t0);
    resetDossierDays();
    await pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok, t0 + 60_000);
    assert.equal(calls, 1, "重启后也读盘里记的「没取到」");
    await pastDay(root, "ladder", "2026-11-13", load, (v) => v.ok, t0 + PAST_MISS_MS + 1);
    assert.equal(calls, 2, "过了时限再试");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("今天的:第一次现等(允许取数层里几分钟前的快照),之后先给手上的、旧了后台补", async () => {
  const root = tmp();
  const asked: number[] = [];
  let n = 0;
  const load = async (maxAge: number) => { asked.push(maxAge); n++; return n; };
  const t0 = Date.now();
  try {
    const first = await todayInput(root, "ladder", "2026-12-10", load, t0);
    assert.equal(first.value, 1);
    assert.equal(first.fresh, false, "第一次给的可能是几分钟前的快照,页面过一会儿再要");
    assert.equal(asked[0], TODAY_SERVE_MS);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(asked[1], TODAY_FRESH_MS, "顺手在后台补一份新的");
    const second = await todayInput(root, "ladder", "2026-12-10", load, Date.now());
    assert.equal(second.value, 2);
    assert.equal(second.fresh, true);
    const later = await todayInput(root, "ladder", "2026-12-10", load, Date.now() + TODAY_FRESH_MS + 1);
    assert.equal(later.value, 2, "旧了先给手上的,不等");
    assert.equal(later.fresh, false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(n, 3, "后台补了一份");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("龙虎榜按席位对照表的版本存:表改了,以前存下的旧分类不再读;旧格式的涨停池(没记昨天的票去哪了)也不读", async () => {
  const root = tmp();
  const dir = path.join(root, "shortline", "dossier-days");
  const old = JSON.stringify({ at: Date.parse("2026-12-01T19:00:00+08:00"), good: true, value: { verified: true, from: "旧" } });
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ["dragon-2026-12-01.json", `dragon-seats${LABELS_VERSION - 1}-2026-12-01.json`, "ladder-2026-12-01.json"]) fs.writeFileSync(path.join(dir, name), old);
    let calls = 0;
    const read = (kind: "dragon" | "ladder") => pastDay(root, kind, "2026-12-01", async () => { calls++; return { verified: true, from: "新" }; }, (v) => v.verified, Date.parse("2026-12-02T02:00:00Z"));
    assert.equal((await read("dragon")).from, "新");
    assert.equal((await read("ladder")).from, "新");
    assert.equal(calls, 2);
    // 清掉内存(重启)以后读到的是按现在的对照表存下的那份
    resetDossierDays();
    assert.deepEqual(await read("dragon"), { verified: true, from: "新" });
    assert.equal(calls, 2);
    assert.ok(fs.existsSync(path.join(dir, `dragon-seats${LABELS_VERSION}-2026-12-01.json`)));
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("龙虎榜没取到多半是一时的:MISS_RETRY_MS 后就再试", async () => {
  const root = tmp();
  let calls = 0;
  const load = async () => { calls++; return { verified: false }; };
  const t0 = Date.parse("2026-12-10T02:00:00Z");
  try {
    await pastDay(root, "dragon", "2026-12-01", load, (v) => v.verified, t0);
    await pastDay(root, "dragon", "2026-12-01", load, (v) => v.verified, t0 + MISS_RETRY_MS - 1);
    assert.equal(calls, 1);
    await pastDay(root, "dragon", "2026-12-01", load, (v) => v.verified, t0 + MISS_RETRY_MS + 1);
    assert.equal(calls, 2);
    assert.ok(MISS_RETRY_MS < PAST_MISS_MS);
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("今天的:补到的新一份存盘,重启(清内存)后先给存盘的那份、后台再补", async () => {
  const root = tmp();
  let n = 0;
  const load = async () => { n++; return n; };
  try {
    await todayInput(root, "ladder", "2026-12-10", load);
    await new Promise((r) => setTimeout(r, 10));   // 后台补的那份(2)存盘
    resetDossierDays();
    const after = await todayInput(root, "ladder", "2026-12-10", load, Date.now() + TODAY_FRESH_MS + 1);
    assert.equal(after.value, 2, "重启后不现等,先给存盘的");
    assert.equal(after.fresh, false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(n, 3, "后台补了一份新的");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

const bj = (t: string) => Date.parse(`${t}+08:00`);
const tick = () => new Promise((r) => setTimeout(r, 15));

const put = (root: string, kind: string, day: string, at: number, value: unknown) => {
  const dir = path.join(root, "shortline", "dossier-days");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${kind === "ladder" ? "ladder2" : kind}-${day}.json`), JSON.stringify({ at, value, good: true }));
};
const isOk = (v: { ok: boolean }) => v.ok;

test("当天定稿前存下的涨停池,第二天不当定稿用:页面先看手上的(写明是什么时候的)、后台换成定稿的;等全的直接取定稿的", async () => {
  const root = tmp();
  const day = "2026-12-10", today = "2026-12-11", next = bj("2026-12-11T09:40:00");
  let calls = 0;
  // 盘中 14:30 存下的名单有 5 只,收盘后的其实是 6 只
  const settled = async () => { calls++; await tick(); return { ok: true as const, n: 6 }; };
  try {
    put(root, "ladder", day, bj("2026-12-10T14:30:00"), { ok: true, n: 5 });
    const first = await inHand(root, "ladder", day, today, { load: settled, good: isOk }, next);
    assert.deepEqual(first, { value: { ok: true, n: 5 }, at: bj("2026-12-10T14:30:00"), pending: true }, "先给手上的(不让人等),连同它是什么时候存的;定稿的正在后台取");
    await tick(); await tick();
    const second = await inHand(root, "ladder", day, today, { load: settled, good: isOk }, next + 1000);
    assert.deepEqual([second.value, second.pending], [{ ok: true, n: 6 }, false]);
    assert.ok(second.at! >= finalFrom(root, "ladder", day), "换上的那份是定稿后存的");
    assert.equal(calls, 1, "换上定稿的以后不再取");
    resetDossierDays();
    assert.deepEqual(await pastDay(root, "ladder", day, settled, isOk, next + 3000), { ok: true, n: 6 }, "定稿的那份存了盘");
    assert.equal(calls, 1);

    // 等全的那条路(给 AI 的资料、盘后预算):不拿盘中那份当定论,现取定稿的,时刻也是定稿后的
    put(root, "ladder", "2026-12-09", bj("2026-12-09T15:20:00"), { ok: true, n: 3 });
    const waited = await pastDayRead(root, "ladder", "2026-12-09", async () => ({ ok: true as const, n: 4 }), isOk, next);
    assert.deepEqual(waited, { value: { ok: true, n: 4 }, at: next });
  } finally { resetDossierDays(); resetRefresh(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("定稿的那份取不到:页面留着手上的、时刻照实说;别的进程存了定稿的就直接用", async () => {
  const root = tmp();
  const day = "2026-12-10", today = "2026-12-11", next = bj("2026-12-11T09:40:00");
  let calls = 0;
  const failing = async () => { calls++; return { ok: false as const, reason: "没回" }; };
  const src = { load: failing as () => Promise<{ ok: boolean; n?: number }>, good: isOk };
  try {
    put(root, "ladder", day, bj("2026-12-10T15:20:00"), { ok: true, n: 3 });
    assert.equal((await inHand(root, "ladder", day, today, src, next)).pending, true);
    await tick();
    assert.deepEqual(await inHand(root, "ladder", day, today, src, next + 1000), { value: { ok: true, n: 3 }, at: bj("2026-12-10T15:20:00"), pending: false },
      "没取到不拿「没取到」盖掉手上的;还是定稿前那份,时刻照实说;刚试过,这会儿不再取");
    assert.equal(calls, 1);
    // 17:00 整点前后才存下的,可能是定稿前就开始取的:也不算定稿
    assert.equal(finalFrom(root, "ladder", day), bj("2026-12-10T17:02:00"));
    // 盘后预算(另一个进程)把定稿的存了盘:重启后直接读它,不去取
    put(root, "ladder", day, bj("2026-12-10T18:05:00"), { ok: true, n: 4 });
    resetDossierDays();
    assert.deepEqual(await pastDayRead(root, "ladder", day, failing as () => Promise<{ ok: boolean; n?: number }>, isOk, next), { value: { ok: true, n: 4 }, at: bj("2026-12-10T18:05:00") });
    assert.equal(calls, 1);
  } finally { resetDossierDays(); resetRefresh(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("那天的涨停名单后来换过、复盘跟着重算好了:之前存下的不再当定论,重取一次;别的日子、龙虎榜不受影响", async () => {
  const root = tmp();
  const day = "2026-12-10", other = "2026-12-09";
  const load = async () => ({ ok: true as const, n: 62 });
  const redone = (d8: string, at: string) => { const dir = path.join(root, "shortline", "day-pools", "redone"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, d8), at); fs.utimesSync(dir, new Date(at), new Date(at)); };
  try {
    for (const d of [day, other]) put(root, "ladder", d, bj(`${d}T18:00:00`), { ok: true, n: 64 });
    put(root, `dragon-seats${LABELS_VERSION}`, day, bj("2026-12-10T19:00:00"), { ok: true, n: 1 });
    assert.equal((await pastDay(root, "ladder", day, load, isOk, bj("2026-12-25T20:00:00"))).n, 64);
    redone("20261210", "2026-12-25T13:00:00.000Z");   // 北京 21:00
    assert.equal((await pastDay(root, "ladder", day, load, isOk, bj("2026-12-25T21:05:00"))).n, 62, "内存里那份也作废");
    resetDossierDays();
    assert.equal((await pastDay(root, "ladder", day, async () => ({ ok: true as const, n: 0 }), isOk, bj("2026-12-25T21:10:00"))).n, 62, "重取的存了盘");
    assert.equal((await pastDay(root, "ladder", other, load, isOk, bj("2026-12-25T21:05:00"))).n, 64);
    assert.equal((await pastDay(root, "dragon", day, load, isOk, bj("2026-12-25T21:05:00"))).n, 1);
    redone("20261209", "2026-12-25T13:30:00.000Z");
    assert.equal((await pastDay(root, "ladder", other, load, isOk, bj("2026-12-25T21:40:00"))).n, 62, "又多了一天,马上看得到");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("手上没有、从本机现成的里借:用它真的存下的时刻,定稿后的才当定论", async () => {
  const root = tmp();
  const day = "2026-12-10", today = "2026-12-11", next = bj("2026-12-11T09:40:00");
  let calls = 0;
  const load = async () => { calls++; return { ok: true as const, n: 9 }; };
  try {
    const settled = await inHand(root, "ladder", day, today, { load, good: isOk, spare: async () => ({ value: { ok: true as const, n: 6 }, at: bj("2026-12-10T17:20:00") }) }, next);
    assert.deepEqual(settled, { value: { ok: true, n: 6 }, at: bj("2026-12-10T17:20:00"), pending: false });
    const early = await inHand(root, "ladder", "2026-12-09", today, { load, good: isOk, spare: async () => ({ value: { ok: true as const, n: 3 }, at: bj("2026-12-09T14:10:00") }) }, next);
    assert.deepEqual(early, { value: { ok: true, n: 3 }, at: bj("2026-12-09T14:10:00"), pending: true }, "盘中存的先用着,后台换");
    await tick();
    assert.equal(calls, 1, "只有盘中存的那份才去取");
  } finally { resetDossierDays(); resetRefresh(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("今天的:说得出存下的时刻;取数层里早些时候的快照不知道是几点的", async () => {
  const root = tmp();
  let n = 0;
  const load = async () => { n++; await tick(); return { ok: true as const, n }; };
  try {
    const first = await todayInput(root, "ladder", "2026-12-10", load, Date.now());
    assert.deepEqual([first.fresh, first.at], [false, null], "第一次拿的是取数层里今天存过的任何一份");
    await tick(); await tick();
    const before = Date.now();
    const second = await todayInput(root, "ladder", "2026-12-10", load, before);
    assert.equal(second.fresh, true);
    assert.ok(second.at !== null && Math.abs(second.at - before) < 5_000, "后台补到的那份记着真的时刻");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("龙虎榜当天 18:30 以后存下的才当定论:下午先出的那份第二天重取", async () => {
  const root = tmp();
  const day = "2026-12-10", next = bj("2026-12-11T09:40:00");
  let calls = 0;
  const load = async () => { calls++; return { verified: true }; };
  try {
    put(root, `dragon-seats${LABELS_VERSION}`, day, bj("2026-12-10T18:40:00"), { verified: true });
    await pastDay(root, "dragon", day, load, (v) => v.verified, next);
    assert.equal(calls, 0);
    put(root, `dragon-seats${LABELS_VERSION}`, day, bj("2026-12-10T16:10:00"), { verified: true });
    resetDossierDays();
    await pastDay(root, "dragon", day, load, (v) => v.verified, next);
    assert.equal(calls, 1);
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});
