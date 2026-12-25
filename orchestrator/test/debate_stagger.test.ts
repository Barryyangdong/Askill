/**
 * 整场辩论第一批并行的环节错开发出:第一批开始时共同资料还没被模型接口读过,同时发的两个请求各按全价读一遍;
 * 第二个晚一点发,就能按相同前缀命中缓存(实测:前一个发出 1.5 秒后,后一个的资料包部分 92% 命中)。
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { debateStagger, runStageBatch } from "../src/service.ts";

const saved = debateStagger.firstBatchMs;
after(() => { debateStagger.firstBatchMs = saved; });

test("默认错开 1.5 秒", () => { assert.equal(debateStagger.firstBatchMs, 1500); });

test("整场第一批:第一个马上开始,第二个起错开;后面几批同时开始", async () => {
  debateStagger.firstBatchMs = 80;
  const run = async (cold: boolean) => {
    const t0 = Date.now();
    const started: Record<string, number> = {};
    const out = await runStageBatch(["a", "b"], cold, new AbortController().signal, async (id) => { started[id] = Date.now() - t0; return id; });
    assert.deepEqual(out.map((r) => r.status === "fulfilled" && r.value), ["a", "b"]);
    return started;
  };
  const first = await run(true);
  assert.ok(first.a! < 40, `第一个不等(${first.a}ms)`);
  assert.ok(first.b! >= 70, `第二个错开了(${first.b}ms)`);
  const later = await run(false);
  assert.ok(later.a! < 40 && later.b! < 40, `后面几批不错开(${later.a}ms / ${later.b}ms)`);
});

test("错开的那一小会儿里取消:不再等;一个环节出错不影响另一个的结果", async () => {
  debateStagger.firstBatchMs = 5_000;
  const ctl = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ctl.abort(), 30);
  const out = await runStageBatch(["a", "b"], true, ctl.signal, async (id) => { if (id === "a") throw new Error("a 坏了"); return id; });
  assert.ok(Date.now() - t0 < 1_000, "取消后不该把 5 秒等完");
  assert.equal(out[0]!.status, "rejected");
  assert.deepEqual(out[1], { status: "fulfilled", value: "b" });
});
