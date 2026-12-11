/**
 * 用户数据存储的行为约定:每一种实现都要跑过这同一组用例(数据目录里的文件、别的存储),保证换了存储行为不变。
 */
import assert from "node:assert/strict";
import { declareDocKind, declareStreamKind, type UserStore, UserStoreError } from "../../src/user_store.ts";

declareDocKind("contract-doc");
declareDocKind("contract-small", { maxBytes: 16 });
declareStreamKind("contract-log");

const code = (c: string) => (e: unknown) => e instanceof UserStoreError && e.code === c;

/** `make` 每次给一份空的存储;`other` 给另一个使用者的(查隔离),没有就不查 */
export async function userStoreContract(make: () => Promise<UserStore>, other?: () => Promise<UserStore>): Promise<void> {
  const s = await make();

  // 文档:读写、版本、对得上才写
  assert.equal(await s.docs.get("contract-doc", "a"), null);
  const v1 = await s.docs.put("contract-doc", "a", "{\"n\":1}");
  const got = (await s.docs.get("contract-doc", "a"))!;
  assert.deepEqual([got.body, got.version], ["{\"n\":1}", v1]);
  assert.ok(got.updatedAt > 0);
  await assert.rejects(s.docs.put("contract-doc", "a", "x", { ifVersion: 0 }), code("conflict"));
  await assert.rejects(s.docs.put("contract-doc", "a", "x", { ifVersion: v1 + 1 }), code("conflict"));
  const v2 = await s.docs.put("contract-doc", "a", "{\"n\":2}", { ifVersion: v1 });
  assert.notEqual(v2, v1);
  assert.equal(await s.docs.put("contract-doc", "新 的".replace(" ", "_"), "中文编号", { ifVersion: 0 }) > 0, true);
  assert.deepEqual((await s.docs.list("contract-doc")).map((d) => [d.id, d.size]).sort(), [["a", 7], ["新_的", 12]]);

  // 文档:原子的读-改-写,并发不丢;返回 undefined 不改、null 删除
  await s.docs.put("contract-doc", "count", "0");
  await Promise.all(Array.from({ length: 12 }, () => s.docs.update("contract-doc", "count", (cur) => ({ body: String(Number(cur) + 1), result: null }))));
  assert.equal((await s.docs.get("contract-doc", "count"))!.body, "12");
  assert.equal(await s.docs.update("contract-doc", "count", (cur) => ({ result: `看到 ${cur}` })), "看到 12");
  assert.equal((await s.docs.get("contract-doc", "count"))!.body, "12");
  await assert.rejects(s.docs.update("contract-doc", "count", () => { throw new Error("中途出错"); }), /中途出错/);
  assert.equal((await s.docs.get("contract-doc", "count"))!.body, "12");
  await s.docs.update("contract-doc", "count", () => ({ body: null, result: null }));
  assert.equal(await s.docs.get("contract-doc", "count"), null);
  assert.equal(await s.docs.update("contract-doc", "fresh", (cur) => ({ body: "new", result: cur })), null);
  assert.deepEqual([await s.docs.remove("contract-doc", "fresh"), await s.docs.remove("contract-doc", "fresh")], [true, false]);

  // 带层级的编号:各层互不相干;按前缀列举;同样能原子读-改-写
  await s.docs.put("contract-doc", "甲/2026-01-01", "j1");
  await s.docs.put("contract-doc", "甲/2026-01-02", "j2");
  await s.docs.put("contract-doc", "乙/2026-01-01", "y1");
  assert.equal((await s.docs.get("contract-doc", "甲/2026-01-02"))!.body, "j2");
  assert.deepEqual((await s.docs.list("contract-doc", "甲")).map((d) => d.id), ["甲/2026-01-01", "甲/2026-01-02"]);
  assert.deepEqual((await s.docs.list("contract-doc", "没有")).length, 0);
  assert.ok((await s.docs.list("contract-doc")).every((d) => !d.id.includes("/")), "不给前缀只列不带层级的");
  assert.equal(await s.docs.update("contract-doc", "甲/2026-01-01", (cur) => ({ body: `${cur}!`, result: cur })), "j1");
  for (const id of ["甲/2026-01-01", "甲/2026-01-02", "乙/2026-01-01"]) assert.equal(await s.docs.remove("contract-doc", id), true);
  for (const bad of ["a/b/c/d/e", "a//b", "a/../b", "/a"]) await assert.rejects(s.docs.get("contract-doc", bad), code("bad_name"));

  // 名字、大小、没登记的种类
  for (const bad of ["", "..", ".hidden", "a\\b", "x".repeat(200)]) await assert.rejects(s.docs.get("contract-doc", bad), code("bad_name"));
  await assert.rejects(s.docs.get("never-declared", "a"), code("bad_name"));
  await assert.rejects(s.docs.put("contract-small", "a", "x".repeat(17)), code("too_large"));

  // 记录流
  assert.deepEqual(await s.streams.read("contract-log", "2026-01-01"), []);
  await s.streams.append("contract-log", "2026-01-01", ["{\"i\":1}", "{\"i\":2}"]);
  await s.streams.append("contract-log", "2026-01-02", ["{\"i\":3}"]);
  await s.streams.append("contract-log", "2026-01-01", []);
  await Promise.all(Array.from({ length: 10 }, (_, i) => s.streams.append("contract-log", "2026-01-03", [`{"p":${i}}`])));
  assert.deepEqual((await s.streams.read("contract-log", "2026-01-01")).map((r) => r.body), ["{\"i\":1}", "{\"i\":2}"]);
  assert.equal((await s.streams.read("contract-log", "2026-01-03")).length, 10);
  const last = await s.streams.read("contract-log", "2026-01-03", { last: 3 });
  assert.equal(last.length, 3);
  assert.ok(last[0]!.seq < last[1]!.seq && last[1]!.seq < last[2]!.seq);
  await assert.rejects(s.streams.append("contract-log", "2026-01-01", ["两\n行"]), code("bad_name"));
  // 原子追加:每条都接在上一条后面,并发时不会有两条接在同一条后面
  await Promise.all(Array.from({ length: 8 }, () => s.streams.appendWith("contract-log", "chain", (prev, n) => [JSON.stringify({ n: n + 1, prev: prev ? JSON.parse(prev).n : 0 })])));
  assert.deepEqual((await s.streams.read("contract-log", "chain")).map((r) => JSON.parse(r.body)), Array.from({ length: 8 }, (_, i) => ({ n: i + 1, prev: i })));
  assert.deepEqual(await s.streams.parts("contract-log"), ["2026-01-01", "2026-01-02", "2026-01-03", "chain"]);
  assert.equal(await s.streams.prune("contract-log", "2026-01-03"), 2);
  assert.deepEqual(await s.streams.parts("contract-log"), ["2026-01-03", "chain"]);
  assert.deepEqual([await s.streams.remove("contract-log", "chain"), await s.streams.remove("contract-log", "chain")], [true, false]);
  assert.deepEqual([await s.streams.parts("contract-log"), await s.streams.read("contract-log", "chain")], [["2026-01-03"], []]);

  // 文件
  assert.equal(await s.files.get("up/a.bin"), null);
  const put = await s.files.put("up/a.bin", Buffer.from([0, 1, 2, 255]));
  assert.deepEqual([put.size, put.sha256.length], [4, 64]);
  await s.files.put("up/sub/b.txt", "文本");
  await s.files.put("else/c.txt", "c");
  assert.deepEqual([...(await s.files.get("up/a.bin"))!], [0, 1, 2, 255]);
  assert.equal((await s.files.get("up/sub/b.txt"))!.toString("utf8"), "文本");
  assert.deepEqual((await s.files.list("up")).map((f) => [f.key, f.size]), [["up/a.bin", 4], ["up/sub/b.txt", 6]]);
  assert.equal((await s.files.stat("up/a.bin"))!.size, 4);
  assert.equal(await s.files.stat("up/none"), null);
  for (const bad of ["", "/abs", "../x", "a/../b", "a//b"]) await assert.rejects(s.files.get(bad), code("bad_name"));
  assert.deepEqual([await s.files.remove("up/a.bin"), await s.files.remove("up/a.bin")], [true, false]);
  assert.equal(await s.files.removePrefix("up"), 1);
  assert.deepEqual([(await s.files.list("up")).length, (await s.files.list("else")).length], [0, 1]);

  // 各人的互不相见
  if (other) {
    const o = await other();
    await s.docs.put("contract-doc", "mine", "A");
    await s.streams.append("contract-log", "mine", ["A"]);
    await s.files.put("mine/x", "A");
    assert.deepEqual([await o.docs.get("contract-doc", "mine"), await o.streams.read("contract-log", "mine"), await o.files.get("mine/x"), (await o.docs.list("contract-doc")).length], [null, [], null, 0]);
  }
}
