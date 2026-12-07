import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { lazyLoaders, prefetchRoutes } from "../src/verticals/finance/lib/routePrefetch.ts";

test("页面代码预取：路由表里每个页面加载函数取一次（同一个函数只算一次），一个个等空闲再取，失败跳过", async () => {
  const calls: string[] = [];
  const watch = async () => { calls.push("watch"); };
  const intel = async () => { calls.push("intel"); };
  const bad = async () => { calls.push("bad"); throw new Error("旧文件没了"); };
  const routes = [{ children: [{ lazy: watch }, { lazy: watch }, { lazy: intel }, { lazy: bad }, { children: [{ lazy: intel }] }, {}] }];
  assert.equal(lazyLoaders(routes).length, 3);
  let idles = 0;
  const done = await prefetchRoutes(routes, { idle: (cb) => { idles += 1; cb(); }, startDelayMs: 0 });
  assert.deepEqual(calls, ["watch", "intel", "bad"]);
  assert.equal(done, 2);
  assert.equal(idles, 3, "每取一个都先等空闲");
});

test("只在打包好的页面里预取（开发服务器取一页要现编译）", () => {
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /if \(import\.meta\.env\.PROD\) void prefetchRoutes\(router\.routes\);/);
});
