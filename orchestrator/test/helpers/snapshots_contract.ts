/** 共用快照的行为约定:每一种实现都跑这同一组用例 */
import assert from "node:assert/strict";
import { type Snapshots, snapshotStamp } from "../../src/snapshots.ts";

const until = async (ok: () => boolean, ms = 3000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 20)); } };

/** `a` 是发布方,`b` 是另一个进程里的读取方(同一范围) */
export async function snapshotsContract(a: Snapshots, b: Snapshots): Promise<void> {
  assert.equal(await b.read("board"), null);
  b.track("board");
  assert.equal(b.stamp("board"), null);
  const seen: Array<[string, string]> = [];
  const off = b.onChange((n, s) => seen.push([n, s]));
  const mine: string[] = [];
  const offA = a.onChange((n) => mine.push(n));

  const s1 = await a.publish("board", '{"v":1}');
  assert.equal(s1, snapshotStamp('{"v":1}'));
  assert.deepEqual(mine, ["board"]);            // 自己发布的也通知
  await until(() => b.stamp("board") === s1);
  assert.deepEqual(await b.read("board"), { stamp: s1, body: '{"v":1}' });

  // 内容没变不算变
  await a.publish("board", '{"v":1}');
  const s2 = await a.publish("board", '{"v":2}');
  await until(() => b.stamp("board") === s2);
  await until(() => seen.some(([n, s]) => n === "board" && s === s2));
  assert.equal(seen.filter(([, s]) => s === s1).length <= 1, true);
  assert.equal(mine.length, 2);

  // 带层级的名字,互不影响
  b.track("minute/600000");
  const m = await a.publish("minute/600000", "x");
  await until(() => b.stamp("minute/600000") === m);
  assert.equal(b.stamp("board"), s2);

  off(); offA();
  const n = seen.length;
  await a.publish("board", '{"v":3}');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(seen.length, n);
  for (const bad of ["", "../x", "A", "a//b", "a/b/c/d"]) await assert.rejects(a.publish(bad, "1"));
}
