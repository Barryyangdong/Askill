import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BackgroundJobs } from "../src/background_jobs.ts";
import { setUserStoreBackend, userStore, type UserStore } from "../src/user_store.ts";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test("an interrupted record that cannot be marked failed is still reported failed and keeps its output", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-recover-write-"));
  const dir = path.join(root, "background-jobs");
  fs.mkdirSync(dir);
  const id = "11111111-2222-3333-4444-555555555555";
  const file = path.join(dir, `${id}.json`);
  const stored = { id, key: "key", title: "title", status: "running", created_at: "2026-11-17", updated_at: "2026-11-17", seq: 1, events: [{ seq: 1, event: { text: "retained output" } }] };
  fs.writeFileSync(file, JSON.stringify(stored));
  const rename = t.mock.method(fs, "renameSync", () => { throw Error("recovery rename failed"); });
  try {
    const jobs = new BackgroundJobs(root);
    const seen = await jobs.get(id);
    assert.equal(seen?.status, "failed");
    assert.deepEqual(seen?.events, stored.events);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), stored);
    rename.mock.restore();
    const reopened = new BackgroundJobs(root);
    try {
      assert.equal((await reopened.get(id))?.status, "failed");
      assert.deepEqual((await reopened.get(id))?.events, stored.events);
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).status, "failed");
    } finally { reopened.close(); jobs.close(); }
  } finally { rename.mock.restore(); fs.rmSync(root, { recursive: true, force: true }); }
});

/** 默认存储包一层:放闸前,把终态写进记录的那一次挡住 */
function gatedStore(t: TestContext, root: string) {
  const base = userStore(root);
  let open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  const store: UserStore = { ...base, docs: { ...base.docs,
    update: async (kind, id, fn) => base.docs.update(kind, id, (cur) => {
      const out = fn(cur);
      const status = typeof out.body === "string" ? JSON.parse(out.body).status : null;
      if (["completed", "failed", "cancelled"].includes(status)) throw Object.assign(Error("gated"), { gated: true });
      return out;
    }).catch(async (error) => {
      if (!(error as { gated?: boolean }).gated) throw error;
      await gate;
      return base.docs.update(kind, id, fn);
    }),
  } };
  setUserStoreBackend(d => (path.resolve(d) === path.resolve(root) ? store : null));
  t.after(() => setUserStoreBackend(null));
  return open;
}

for (const terminal of ["completed", "failed", "cancelled"] as const) {
  for (const action of ["close", "cancel"] as const) {
    test(`${action} between ${terminal} settlement and persistence preserves the terminal state`, async t => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-settle-"));
      const release = gatedStore(t, root);
      const jobs = new BackgroundJobs(root);
      try {
        const id = await jobs.start("key", "title", async () => {
          if (terminal === "failed") throw Error("runner failed");
        });
        if (terminal === "cancelled") assert.equal(await jobs.cancel(id), true);
        let turns = 0;
        while ((await jobs.get(id))?.status !== terminal) { assert.ok(++turns < 100, "runner must settle"); await sleep(5); }
        // 终态已定、还没落盘
        const disk = JSON.parse(fs.readFileSync(path.join(root, "background-jobs", `${id}.json`), "utf8"));
        assert.equal(disk.status, terminal === "cancelled" ? "cancelling" : "running");
        if (action === "cancel") assert.equal(await jobs.cancel(id), false);
        jobs.close();
        assert.equal((await jobs.get(id))?.status, terminal);
        release();
        await sleep(30);
        const reopened = new BackgroundJobs(root);
        try { assert.equal((await reopened.get(id))?.status, terminal); }
        finally { reopened.close(); }
      } finally {
        release();
        await sleep(10);
        jobs.close();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

test("detached output survives reload; active keys deduplicate; another instance sees the running job", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-jobs-"));
  const jobs = new BackgroundJobs(root);
  let finish!: () => void;
  const id = await jobs.start("same", "public title", async (_signal, emit) => {
    emit({type:"preview",text:"public output"}); await new Promise<void>(r => {finish=r;});
    emit({type:"done"});
  });
  assert.equal(await jobs.start("same", "same", async () => {throw Error("must not start");}), id);
  await sleep(15);
  const other = new BackgroundJobs(root);
  assert.equal(await other.start("same", "same", async () => {throw Error("must not start");}), id);
  assert.equal((await other.get(id))?.status, "running");
  assert.equal((await other.get(id))?.events.length, 1);
  assert.equal((await jobs.get(id))?.events.length, 1);
  finish(); await sleep(30);
  assert.equal((await jobs.get(id))?.status, "completed");
  jobs.close(); other.close();
  const reopened = new BackgroundJobs(root); assert.equal((await reopened.get(id,1))?.events.length,1); reopened.close();
  assert.equal(await jobs.cancel(id),false);
});

test("cancellation waits for runner settlement", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-cancel-"));
  const jobs = new BackgroundJobs(root);
  const id = await jobs.start("cancel", "title", async signal => {
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once:true}));
  });
  await sleep(5);
  const requested = jobs.cancel(id);
  assert.equal((await jobs.get(id))?.status,"cancelling");
  assert.equal(await requested, true);
  await sleep(10);
  assert.equal((await jobs.get(id))?.status,"cancelled");
});

test("late callbacks cannot alter a settled job or its persisted result", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-late-"));
  try {
    const jobs = new BackgroundJobs(root);
    let emitLate!: (event: unknown) => void;
    const id = await jobs.start("late", "original", async (_signal, emit) => {
      emitLate = emit;
      emit({ type: "guided_result", reply: { status: "complete", title: "confirmed" } });
    });
    await sleep(20);
    assert.equal((await jobs.get(id))?.status, "completed");
    emitLate({ type: "guided_result", reply: { status: "needs_input", title: "stale" } });
    jobs.close(); const reopened = new BackgroundJobs(root); const saved = (await reopened.get(id))!; reopened.close();
    assert.equal(saved.title, "confirmed");
    assert.equal(saved.outcome, "complete");
    assert.equal(saved.events.length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("cancelling before the runner starts prevents execution", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-precancel-"));
  try {
    const jobs = new BackgroundJobs(root);
    let called = false;
    const id = await jobs.start("pre", "title", async () => { called = true; });
    assert.equal(await jobs.cancel(id), true);
    await sleep(20);
    assert.equal(called, false);
    jobs.close(); const reopened = new BackgroundJobs(root); assert.equal((await reopened.get(id))?.status, "cancelled"); reopened.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("partial stage results survive archival and old completed snapshots keep their original bytes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "job-quality-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "background-jobs");
  fs.mkdirSync(dir);
  const stages = [{ id: "first", status: "done", text: "kept" }, { id: "second", status: "failed", text: "" }];
  const result = {type: "done", state: { outcome: "completed_with_errors", stages }};
  const legacy = JSON.stringify({ id: "abba", key: "old", title: "old", status: "completed", created_at: "", updated_at: "",
    seq: 1, events: [{seq: 1, event: result}] });
  fs.writeFileSync(path.join(dir, "abba.json"), legacy);
  const jobs = new BackgroundJobs(root);
  const id = await jobs.start("new", "new", async (_signal, emit) => { emit(result); });
  await sleep(20);
  jobs.close();
  const restored = new BackgroundJobs(root);
  try {
    for (const key of [id, "abba"]) {
      assert.equal((await restored.list()).find(j => j.id === key)?.outcome, "partial");
      assert.deepEqual((await restored.get(key))?.events, [{seq: 1, event: result}]);
    }
    assert.equal(fs.readFileSync(path.join(dir, "abba.json"), "utf8"), legacy);
  } finally { restored.close(); }
});

test("journal recovery keeps confirmed lines before a torn tail and never guesses completion", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "job-tail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "background-jobs");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "abc.json"), JSON.stringify({ id: "abc", key: "test", title: "job", status: "running",
    event_storage: "jsonl", created_at: "", updated_at: "", seq: 0, events: [] }));
  const entry = {seq: 1, event: {type: "state", text: "confirmed" }};
  fs.writeFileSync(path.join(dir, "abc.events.jsonl"), JSON.stringify(entry) + '\n{"seq":2');
  const jobs = new BackgroundJobs(root);
  try {
    assert.equal((await jobs.list())[0]!.seq, 1);
    assert.equal((await jobs.get("abc"))?.status, "failed");
    assert.match((await jobs.get("abc"))!.error!, /不完整/);
    assert.deepEqual((await jobs.get("abc"))?.events, [entry]);
  } finally { jobs.close(); }
});

test("one missing or damaged journal does not take down its siblings or hide later valid events", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "job-damaged-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "background-jobs"); fs.mkdirSync(dir);
  const first = {seq:1, event:{text:"first"}}, last = {seq:3, event:{text:"last"}};
  for (const [id,status] of [["a","running"],["b","completed"],["c","completed"],["d","completed"]]) {
    fs.writeFileSync(path.join(dir, id+".json"), JSON.stringify({id,key:id,title:id,status,seq:3,
      event_storage:"jsonl",created_at:"",updated_at:"",events:[]}));
    if (id !== "c") fs.writeFileSync(path.join(dir, id+".events.jsonl"), [JSON.stringify(first),
      ...(id === "d" ? [] : ["{broken", JSON.stringify(first)]), JSON.stringify(last), ""].join("\n"));
  }
  const jobs = new BackgroundJobs(root);
  try {
    for (const id of ["a","b"]) {
      const job=(await jobs.get(id))!;
      assert.equal(job.status,"failed");assert.match(job.error!,/不完整|序号/);
      assert.deepEqual(job.events,[first,last]);
    }
    assert.match((await jobs.get("c"))!.error!,/缺失/);
    assert.equal((await jobs.get("d"))!.status,"completed");
  } finally { jobs.close(); }
});
