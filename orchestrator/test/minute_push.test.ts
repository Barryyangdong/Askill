/**
 * 盘中个股分时推送(minute_push.ts):几个页面看同一只只取一份;都不看了就停;最多盯 PUSH_MAX 只;只在交易时段取;
 * 后台在别的进程时 API 进程只写名单、由后台取;指纹是缓存那份分时文件的修改时间,没人看、不在交易时段时是 null。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { LIST_TTL_MS, listedMinutes, minuteStamp, PUSH_MAX, STALE_MS, startMinutePush, watchedMinutes, watchMinute } from "../src/finance/shortline/minute_push.ts";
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

test("后台在别的进程:API 进程只写名单、一次都不取;后台合起各份名单取,新开的马上取;都不看了名单就删", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-push-split-"));
  const ctx: ServiceContext = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath };
  const dir = path.join(root, "shortline", "minute-watch");
  let own = 0;
  const api = { clock: () => SESSION, elsewhere: true, fetch: async () => { own++; } };
  const rounds: string[][] = [];
  const stops: (() => void)[] = [];
  try {
    const a = watchMinute(ctx, "600000", api);
    stops.push(a, startMinutePush(ctx, { clock: () => SESSION, pollMs: 10, everyMs: 60_000, fetch: async (_c, list) => { rounds.push([...list].sort()); } }));
    await until(() => rounds.length === 1);
    assert.deepEqual(rounds[0], ["600000"]);
    // 另一份名单(刚重启时新旧两个 API 进程各一份,同一只只取一份)、已经不在的进程留下的名单
    fs.writeFileSync(path.join(dir, "other.json"), JSON.stringify({ at: Date.now(), codes: ["600000", "300750", "bad"] }));
    fs.writeFileSync(path.join(dir, "gone.json"), JSON.stringify({ at: Date.now() - LIST_TTL_MS - 1000, codes: ["000001"] }));
    await until(() => rounds.length === 2);
    assert.deepEqual(rounds[1], ["300750"], "没到下一轮,只取新开的那只");
    assert.ok(!fs.existsSync(path.join(dir, "gone.json")));
    assert.deepEqual(listedMinutes(ctx).sort(), ["300750", "600000"]);
    const mine = fs.readdirSync(dir).filter((n) => n !== "other.json");
    assert.equal(mine.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, mine[0]!), "utf8"))).sort(), ["at", "codes"], "名单里只有时刻和代码");
    a();
    assert.deepEqual(fs.readdirSync(dir), ["other.json"]);
    assert.equal(own, 0);
  } finally { for (const s of stops) s(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("盯着但迟迟没有新的(后台没在跑):指纹变 null,页面回到自己轮询", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-push-stale-"));
  const ctx: ServiceContext = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath };
  const real = Date.now;
  const stop = watchMinute(ctx, "600000", { elsewhere: true });
  try {
    writeStockCache(ctx, "minute", "600000", { points: [] });
    assert.match(minuteStamp(ctx, "600000", SESSION)!, /^\d/);
    Date.now = () => real() + STALE_MS + 1000;
    assert.equal(minuteStamp(ctx, "600000", SESSION), null);
  } finally { Date.now = real; stop(); fs.rmSync(root, { recursive: true, force: true }); }
});
