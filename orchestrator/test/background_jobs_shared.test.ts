/**
 * 后台任务跨进程:几份服务共用同一个使用者的任务记录(两个实例互不共享内存,等同两个进程)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BackgroundJobs } from "../src/background_jobs.ts";
import { userStore } from "../src/user_store.ts";
import { coordination } from "../src/coordination.ts";
import { filesUnder, swapStore } from "./helpers/swap_store.ts";
import { useMemoryCoordination } from "./helpers/memory_coordination.ts";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const tmp = (t: { after: (fn: () => void) => void }, name: string) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
async function until(check: () => Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw Error("等待超时"); await sleep(20); }
}
const blocker = () => { let open!: () => void; const gate = new Promise<void>(r => { open = r; }); return { gate, open }; };

test("甲发起的任务,乙能列出、读进度与增量事件、取消;甲那边停下并落成 cancelled", async t => {
  const root = tmp(t, "jobs-shared-");
  const a = new BackgroundJobs(root), b = new BackgroundJobs(root);
  t.after(() => { a.close(); b.close(); });
  let stopped = false;
  const id = await a.start("work", "公开标题", async (signal, emit) => {
    for (let i = 1; !signal.aborted; i++) { emit({ type: "state", n: i }); await sleep(15); }
    stopped = true;
    signal.throwIfAborted();
  });
  await sleep(120);
  const listed = (await b.list()).find(j => j.id === id);
  assert.equal(listed?.status, "running");
  const all = (await b.get(id))!;
  assert.equal(all.status, "running");
  assert.ok(all.events.length >= 3, `至少有几条事件:${all.events.length}`);
  assert.deepEqual(all.events.map(e => e.seq), all.events.map((_, i) => i + 1));
  const tail = (await b.get(id, 2))!;
  assert.deepEqual(tail.events.slice(0, all.events.length - 2), all.events.slice(2));
  assert.ok(tail.events.every(e => e.seq > 2));

  assert.equal(await b.cancel(id), true);
  assert.equal((await b.get(id))?.status, "cancelling");
  await until(async () => (await a.get(id))?.status === "cancelled");
  assert.equal(stopped, true);
  await until(async () => (await b.get(id))?.status === "cancelled");
  assert.equal(await b.cancel(id), false);
  assert.equal(await coordination(root).getFlag(`jobs/cancel/${id}`), null);
});

test("甲崩了(记录标着运行中、没人占着):乙读到时改成失败;有人占着的照旧是运行中;换存储后数据目录下不落文件", async t => {
  const root = tmp(t, "jobs-crash-");
  const other = swapStore(t, root);
  const coord = useMemoryCoordination();
  t.after(coord.restore);
  const dead = "dead0000-0000-0000-0000-000000000001", alive = "a11e0000-0000-0000-0000-000000000002";
  const store = userStore(root);
  for (const id of [dead, alive]) {
    await store.docs.put("background-job", id, JSON.stringify({ id, key: `k-${id}`, title: "t", status: "running", created_at: "2026-12-01", updated_at: "2026-12-01", seq: 1, events: [], event_storage: "jsonl" }));
    await store.streams.append("background-job-events", id, [JSON.stringify({ seq: 1, event: { type: "state", text: "已生成" } }), JSON.stringify({ seq: 2, event: { type: "state", text: "更多" } })]);
  }
  const holding = await coordination(root).tryHold(`jobs/run/${alive}`);
  t.after(() => holding?.());
  const b = new BackgroundJobs(root);
  t.after(() => b.close());
  const got = (await b.get(dead))!;
  assert.equal(got.status, "failed");
  assert.match(got.error!, /服务重启，任务已中断/);
  assert.equal(got.seq, 2);
  assert.equal(got.events.length, 2);
  assert.equal(JSON.parse((await store.docs.get("background-job", dead))!.body).status, "failed");
  assert.equal((await b.get(alive))?.status, "running");
  assert.deepEqual((await b.list()).map(j => [j.id, j.status]).sort(), [[alive, "running"], [dead, "failed"]].sort());
  assert.equal(await b.cancel(dead), false);
  assert.deepEqual(filesUnder(root), []);
  assert.ok(fs.existsSync(path.join(other, "background-jobs", `${dead}.json`)));
});

test("同一个 key 两边同时发起只跑一份、返回同一个编号", async t => {
  const root = tmp(t, "jobs-key-");
  const a = new BackgroundJobs(root), b = new BackgroundJobs(root);
  t.after(() => { a.close(); b.close(); });
  let calls = 0;
  const { gate, open } = blocker();
  const run = async () => { calls++; await gate; };
  const [x, y] = await Promise.all([a.start("same", "t", run), b.start("same", "t", run)]);
  assert.equal(x, y);
  await sleep(30);
  assert.equal(calls, 1);
  open();
  await until(async () => (await b.get(x))?.status === "completed");
});

test("每个使用者同时最多 3 个,跨进程生效", async t => {
  const root = tmp(t, "jobs-cap-");
  const a = new BackgroundJobs(root), b = new BackgroundJobs(root);
  t.after(() => { a.close(); b.close(); });
  const gates = [blocker(), blocker(), blocker()];
  await a.start("one", "t", () => gates[0]!.gate);
  await a.start("two", "t", () => gates[1]!.gate);
  await b.start("three", "t", () => gates[2]!.gate);
  await assert.rejects(a.start("four", "t", async () => {}), /三个/);
  await assert.rejects(b.start("four", "t", async () => {}), /三个/);
  assert.equal(a.busy() + b.busy(), 3);
  gates[2]!.open();
  await until(async () => b.busy() === 0);
  const id = await a.start("four", "t", async () => {});
  await until(async () => (await b.get(id))?.status === "completed");
  for (const g of gates) g.open();
});

test("换存储和占位后整套照常,原数据目录下不落 background-jobs 文件", async t => {
  const root = tmp(t, "jobs-swap-");
  const other = swapStore(t, root);
  const coord = useMemoryCoordination();
  t.after(coord.restore);
  const a = new BackgroundJobs(root, { retention: { maxAgeDays: 0, maxFinished: 1 } }), b = new BackgroundJobs(root);
  t.after(() => { a.close(); b.close(); });
  const first = await a.start("x", "X", async (_s, emit) => { emit({ type: "done", state: { outcome: "completed" } }); });
  await until(async () => (await b.get(first))?.status === "completed");
  assert.equal((await b.get(first))?.outcome, "complete");
  const second = await a.start("y", "Y", async (_s, emit) => { emit({ type: "state" }); });
  await until(async () => (await b.get(second))?.status === "completed");
  await until(async () => (await b.get(first)) === null);
  assert.deepEqual(filesUnder(root), []);
  assert.deepEqual(fs.readdirSync(path.join(other, "background-jobs")).filter(n => !n.endsWith(".lockdb")).sort(), [`${second}.events.jsonl`, `${second}.json`]);
});

test("旧格式:已有的 <编号>.json 与 <编号>.events.jsonl(含压缩标记)照样列出和读取", async t => {
  const root = tmp(t, "jobs-legacy-");
  const dir = path.join(root, "background-jobs");
  fs.mkdirSync(dir);
  const id = "01d00000-0000-0000-0000-00000000000f";
  const record = { id, key: "debate:x", title: "旧任务", status: "completed", created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z", seq: 5, events: [], event_storage: "jsonl", outcome: "complete" };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(record));
  const rows = [{ seq: 2, event: { type: "state", n: 2 } }, { seq: 4, event: { type: "done", state: { outcome: "completed" } } }];
  fs.writeFileSync(path.join(dir, `${id}.events.jsonl`), [...rows.map(r => JSON.stringify(r)), JSON.stringify({ through_seq: 5 }), ""].join("\n"));
  fs.writeFileSync(path.join(dir, "ownership.sqlite"), "");
  const jobs = new BackgroundJobs(root, { retention: { maxAgeDays: 0, maxFinished: 0 } });
  t.after(() => jobs.close());
  const listed = await jobs.list();
  assert.deepEqual(listed.map(j => [j.id, j.status, j.seq, j.title]), [[id, "completed", 5, "旧任务"]]);
  assert.equal("event_storage" in listed[0]!, false);
  const got = (await jobs.get(id))!;
  assert.equal(got.status, "completed");
  assert.deepEqual(got.events, rows);
  assert.deepEqual((await jobs.get(id, 2))!.events, [rows[1]]);
  assert.deepEqual((await jobs.get(id, 5))!.events, []);
});

test("事件多时压缩换段:读取方看到的与跑任务的进程一致(600 条上限、先丢 preview)", async t => {
  const root = tmp(t, "jobs-compact-");
  const a = new BackgroundJobs(root), b = new BackgroundJobs(root);
  t.after(() => { a.close(); b.close(); });
  const { gate, open } = blocker();
  const id = await a.start("many", "t", async (_s, emit) => {
    emit({ type: "state", text: "开头" });
    for (let i = 0; i < 1250; i++) emit({ type: "preview", text: `第 ${i} 段` });
    await gate;
    emit({ type: "done", state: { outcome: "completed" } });
  });
  await until(async () => ((await a.get(id))?.seq ?? 0) === 1251);
  const mine = (await a.get(id))!;
  assert.equal(mine.events.length, 600);
  assert.deepEqual(mine.events[0], { seq: 1, event: { type: "state", text: "开头" } });
  await until(async () => (await b.get(id))?.seq === 1251 && (await b.get(id))!.events.length === 600, 10000);
  assert.deepEqual((await b.get(id))!.events, mine.events);
  open();
  await until(async () => (await b.get(id))?.status === "completed", 10000);
  const done = (await b.get(id))!;
  assert.equal(done.seq, 1252);
  assert.deepEqual(done.events, [mine.events[0], ...mine.events.slice(2), { seq: 1252, event: { type: "done", state: { outcome: "completed" } } }]);
  const record = JSON.parse(fs.readFileSync(path.join(root, "background-jobs", `${id}.json`), "utf8"));
  assert.match(record.event_part, new RegExp(`^${id}\\.\\d+$`));
  assert.deepEqual(fs.readdirSync(path.join(root, "background-jobs")).filter(n => n.endsWith(".events.jsonl")), [`${record.event_part}.events.jsonl`]);
  assert.equal("event_part" in done, false);
});
