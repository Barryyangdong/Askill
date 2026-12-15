/**
 * 盘中个股分时推送(minute_push.ts):几个页面看同一只只取一份;都不看了就停;最多盯 PUSH_MAX 只;只在交易时段取;
 * 指纹是缓存那份分时文件的修改时间,没人看、不在交易时段时是 null。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { minuteStamp, PUSH_MAX, watchedMinutes, watchMinute } from "../src/finance/shortline/minute_push.ts";
import { writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import type { ServiceContext } from "../src/service.ts";

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 20)); }
};
const SESSION = new Date("2026-12-10T02:00:00Z");   // 北京 10:00,周四

test("几个页面看同一只只取一份,一起取;都不看了就停", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-push-"));
  const ctx: ServiceContext = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath };
  const rounds: string[][] = [];
  const deps = { clock: () => SESSION, everyMs: 30, fetch: async (_c: ServiceContext, list: string[]) => { rounds.push([...list].sort()); } };
  try {
    const a = watchMinute(ctx, "600000", deps);
    const b = watchMinute(ctx, "600000", deps);
    const c = watchMinute(ctx, "300750", deps);
    await until(() => rounds.some((r) => r.length === 2));
    assert.deepEqual(rounds.find((r) => r.length === 2), ["300750", "600000"]);
    a();
    a();   // 收尾两次也只减一笔
    assert.deepEqual(watchedMinutes(ctx).sort(), ["300750", "600000"], "还有一个页面在看 600000");
    b(); c();
    assert.deepEqual(watchedMinutes(ctx), []);
    const n = rounds.length;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(rounds.length, n, "都不看了就不再取");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("不合法的代码不盯;最多盯 PUSH_MAX 只,超出的指纹是 null(页面照常轮询);不在交易时段不取", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-push-max-"));
  const ctx: ServiceContext = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath };
  let fetched = 0;
  const night = { clock: () => new Date("2026-12-10T12:00:00Z"), everyMs: 20, fetch: async () => { fetched++; } };
  const stops: (() => void)[] = [];
  try {
    stops.push(watchMinute(ctx, "abc", night), watchMinute(ctx, "999999", night));
    assert.deepEqual(watchedMinutes(ctx), [], "不合法的、不是沪深京股票的不盯");
    for (let i = 0; i < PUSH_MAX + 3; i++) stops.push(watchMinute(ctx, String(600000 + i), night));
    assert.equal(watchedMinutes(ctx).length, PUSH_MAX);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fetched, 0, "北京 20:00 不取");
    assert.equal(minuteStamp(ctx, "600000", SESSION), "none", "盯着、还没取到:先给个占位指纹,取到后一变就推");
    writeStockCache(ctx, "minute", "600000", { points: [] });
    assert.match(minuteStamp(ctx, "600000", SESSION)!, /^\d/);
    assert.equal(minuteStamp(ctx, String(600000 + PUSH_MAX + 1), SESSION), null, "超出上限的不推");
    assert.equal(minuteStamp(ctx, "600000", new Date("2026-12-10T12:00:00Z")), null, "收盘后不推");
  } finally { for (const s of stops) s(); fs.rmSync(root, { recursive: true, force: true }); }
});
