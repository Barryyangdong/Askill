/**
 * 档案用的全市场按天读数(dossier_days.ts):过去的日子存盘、重启后直接读;取不到的隔 PAST_MISS_MS 才再试;
 * 今天的先给手上那份、旧了后台补;同一份同时只取一次。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { MISS_RETRY_MS, PAST_MISS_MS, TODAY_FRESH_MS, TODAY_SERVE_MS, pastDay, resetDossierDays, todayInput } from "../src/finance/shortline/dossier_days.ts";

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
    const first = await todayInput(root, "themes", "2026-12-10", load, t0);
    assert.equal(first.value, 1);
    assert.equal(first.fresh, false, "第一次给的可能是几分钟前的快照,页面过一会儿再要");
    assert.equal(asked[0], TODAY_SERVE_MS);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(asked[1], TODAY_FRESH_MS, "顺手在后台补一份新的");
    const second = await todayInput(root, "themes", "2026-12-10", load, Date.now());
    assert.equal(second.value, 2);
    assert.equal(second.fresh, true);
    const later = await todayInput(root, "themes", "2026-12-10", load, Date.now() + TODAY_FRESH_MS + 1);
    assert.equal(later.value, 2, "旧了先给手上的,不等");
    assert.equal(later.fresh, false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(n, 3, "后台补了一份");
  } finally { resetDossierDays(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("龙虎榜、题材树没取到多半是一时的:MISS_RETRY_MS 后就再试", async () => {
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
