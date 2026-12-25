import assert from "node:assert/strict";
import test from "node:test";

import { MOBILE_TABS } from "../src/verticals/finance/lib/nav.ts";
import { COMMON_PAGES, prefetchRoutes } from "../src/verticals/finance/lib/routePrefetch.ts";

test("页面代码预取：只取点名的那几页，一个个等空闲再取，失败跳过；没点名的页面不下载", async () => {
  const calls: string[] = [];
  const page = (name: string, bad = false) => ({ path: `/${name}`, lazy: async () => { calls.push(name); if (bad) throw new Error("旧文件没了"); return {}; } });
  const routes = [{ children: [page("shortline"), page("watch", true), page("intel"), page("backtest"), page("settings")] }];
  let idles = 0;
  const done = await prefetchRoutes(["/shortline", "/watch", "/intel"], { routes, idle: (cb) => { idles += 1; cb(); }, startDelayMs: 0 });
  assert.deepEqual(calls, ["shortline", "watch", "intel"]);
  assert.equal(done, 2);
  assert.equal(idles, 3, "每取一页都先等空闲");
});

test("空闲时取的是最常去的那几页（和手机底栏同一份）", () => {
  assert.deepEqual([...COMMON_PAGES], MOBILE_TABS.map((t) => t.to));
  assert.ok(COMMON_PAGES.length <= 6);
});
