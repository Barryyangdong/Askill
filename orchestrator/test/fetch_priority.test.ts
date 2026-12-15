/**
 * 取数的「谁在等」(fetch_priority.ts):后台服务里的取数按后台档排队,标记跟着它起的定时器走;页面请求默认是 user。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { registerBackgroundService, startBackgroundServices } from "../src/background_services.ts";
import { currentFetchPriority, fetchPriorityRank, withFetchPriority } from "../src/fetch_priority.ts";
import type { ServiceContext } from "../src/service.ts";

test("没标过 = 有人在等;withFetchPriority 只管里面那一段", () => {
  assert.equal(currentFetchPriority(), "user");
  assert.equal(withFetchPriority("background", () => currentFetchPriority()), "background");
  assert.equal(withFetchPriority("background", () => withFetchPriority("user", () => currentFetchPriority())), "user", "后台里替页面备读数的服务可以标回 user");
  assert.equal(currentFetchPriority(), "user");
});

test("后台服务整体标成后台档:它起的定时器里取数也是后台档", async () => {
  const seen: string[] = [];
  let done!: () => void;
  const fired = new Promise<void>((r) => { done = r; });
  registerBackgroundService("test-priority", () => {
    seen.push(currentFetchPriority());
    const t = setTimeout(() => { seen.push(currentFetchPriority()); done(); }, 10);
    return () => clearTimeout(t);
  });
  const stop = startBackgroundServices({ repoRoot: "/nonexistent", dataRoot: "/nonexistent", python: "python3", node: process.execPath } as ServiceContext,
    { inWorker: false });
  try {
    await fired;
    assert.deepEqual(seen, ["background", "background"]);
    assert.equal(currentFetchPriority(), "user", "外面不受影响");
  } finally { stop(); }
});

test("点开的图(interactive)比页面请求高一档,页面请求比后台高一档 —— 合并进同一次取数时按更高的排", () => {
  assert.ok(fetchPriorityRank("interactive") > fetchPriorityRank("user"));
  assert.ok(fetchPriorityRank("user") > fetchPriorityRank("background"));
});
