/** 占位与标记的行为约定:每一种实现都跑这同一组用例 */
import assert from "node:assert/strict";
import { type Coordination, runHolding } from "../../src/coordination.ts";

/** `make` 给同一个范围的两个入口(相当于两个进程);`other` 给另一个范围的 */
export async function coordinationContract(make: () => Promise<[Coordination, Coordination]>, other?: () => Promise<Coordination>): Promise<void> {
  const [a, b] = await make();
  assert.equal(await a.held("loop"), false);
  const r1 = await a.tryHold("loop");
  assert.ok(r1);
  assert.equal(await b.tryHold("loop"), null);
  assert.deepEqual([await a.held("loop"), await b.held("loop")], [true, true]);
  assert.deepEqual([...await b.heldAmong(["jobs/x/run", "loop", "nobody"])], ["loop"]);
  assert.equal((await b.heldAmong([])).size, 0);
  const r2 = await b.tryHold("jobs/x/run");   // 不同名字互不影响
  assert.ok(r2);
  await r1();
  await r1();
  assert.equal(await b.held("loop"), false);
  const r3 = await b.tryHold("loop");
  assert.ok(r3);
  await r3();
  await r2!();

  // 多名额:最多 N 个,还一个才能再占
  const s = [await a.tryHold("slots", { limit: 2 }), await b.tryHold("slots", { limit: 2 }), await a.tryHold("slots", { limit: 2 })];
  assert.deepEqual(s.map((x) => x !== null), [true, true, false]);
  assert.equal(await b.held("slots"), true);
  await s[0]!();
  const again = await b.tryHold("slots", { limit: 2 });
  assert.ok(again);
  await again();
  await s[1]!();
  assert.equal(await a.held("slots"), false);

  // 占着跑一段
  let inside = false;
  const ran = await runHolding(a, "once", async () => { inside = await b.held("once"); return (await runHolding(b, "once", async () => 1)).ran; });
  assert.deepEqual([ran, inside, await a.held("once")], [{ ran: true, value: false }, true, false]);
  await assert.rejects(runHolding(a, "once", async () => { throw new Error("出错也要归还"); }), /出错也要归还/);
  assert.equal(await a.held("once"), false);

  // 标记
  assert.equal(await a.getFlag("jobs/x/cancel"), null);
  await a.setFlag("jobs/x/cancel");
  assert.equal(await b.getFlag("jobs/x/cancel"), "1");
  await b.setFlag("jobs/x/cancel", "原因");
  assert.equal(await a.getFlag("jobs/x/cancel"), "原因");
  await b.clearFlag("jobs/x/cancel");
  await b.clearFlag("jobs/x/cancel");
  assert.equal(await a.getFlag("jobs/x/cancel"), null);

  // 只留一次:几方同时来只有一方成
  const won = await Promise.all([a.setFlagIfAbsent("jobs/x/decision", "甲"), b.setFlagIfAbsent("jobs/x/decision", "乙"), a.setFlagIfAbsent("jobs/x/decision", "丙")]);
  assert.equal(won.filter(Boolean).length, 1);
  assert.equal(await b.getFlag("jobs/x/decision"), ["甲", "乙", "丙"][won.indexOf(true)]);
  await a.clearFlag("jobs/x/decision");
  assert.equal(await b.setFlagIfAbsent("jobs/x/decision"), true);
  await b.clearFlag("jobs/x/decision");

  for (const bad of ["", "../x", "a//b", "/abs", "a/b/c/d/e", "有空 格"]) await assert.rejects(a.tryHold(bad));

  if (other) {
    const o = await other();
    const mine = await a.tryHold("loop");
    await a.setFlag("f");
    assert.deepEqual([await o.held("loop"), await o.getFlag("f")], [false, null]);
    const theirs = await o.tryHold("loop");
    assert.ok(theirs);
    await theirs();
    await mine!();
    await a.clearFlag("f");
  }
}
