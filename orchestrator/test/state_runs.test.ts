/**
 * 研究运行:列表索引缓存(清单变了就作废)与过程日志只读尾部。运行目录本身仍是文件。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { tailLines } from "../src/fsutil.ts";
import { cachedRunRow, forgetRun } from "../src/run_index.ts";
import { stateDbFast } from "../src/state_db.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-runidx-"));

test("tailLines:只取最后 n 行,跨块、末尾无换行、空文件都对", () => {
  const dir = tmp();
  const f = path.join(dir, "events.jsonl");
  const lines = Array.from({ length: 5000 }, (_, i) => JSON.stringify({ i, pad: "x".repeat(i % 97) }));
  fs.writeFileSync(f, `${lines.join("\n")}\n`);
  assert.deepEqual(tailLines(f, 8), lines.slice(-8));
  assert.deepEqual(tailLines(f, 50), lines.slice(-50));
  fs.writeFileSync(f, "a\n\nb\nc");
  assert.deepEqual(tailLines(f, 2), ["b", "c"]);
  assert.deepEqual(tailLines(f, 10), ["a", "b", "c"]);
  fs.writeFileSync(f, "");
  assert.deepEqual(tailLines(f, 3), []);
  // 一行比 maxBytes 还长:不返回半截
  fs.writeFileSync(f, `${"y".repeat(200_000)}\nlast\n`);
  assert.deepEqual(tailLines(f, 2, 100), ["last"]);
});

test("运行索引:已结束的运行用缓存;清单改了就重读;没结束的不缓存;删除后清掉", () => {
  const root = tmp();
  const manifest = path.join(root, "runs", "r1", "manifest.json");
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ finished_at: "2026-10-09T10:00:00+08:00", symbol: "A" }));
  const extra = path.join(root, "runs", "r1", "fetch", "name.json");
  let builds = 0;
  const build = () => {
    builds++;
    const m = JSON.parse(fs.readFileSync(manifest, "utf8")) as { finished_at?: string; symbol: string };
    return { row: { symbol: m.symbol }, cacheable: !!m.finished_at };
  };
  assert.deepEqual(cachedRunRow(root, "r1", [manifest, extra], build), { symbol: "A" });
  assert.deepEqual(cachedRunRow(root, "r1", [manifest, extra], build), { symbol: "A" });
  assert.equal(builds, 1, "第二次直接用缓存");

  fs.writeFileSync(manifest, JSON.stringify({ finished_at: "2026-10-09T10:00:00+08:00", symbol: "BB" }));
  assert.deepEqual(cachedRunRow(root, "r1", [manifest, extra], build), { symbol: "BB" }, "清单变了就重读");
  assert.equal(builds, 2);

  fs.mkdirSync(path.dirname(extra), { recursive: true });
  fs.writeFileSync(extra, "{}");
  cachedRunRow(root, "r1", [manifest, extra], build);
  assert.equal(builds, 3, "这一行用到的别的文件出现了也要重读");

  fs.writeFileSync(manifest, JSON.stringify({ symbol: "running" }));
  assert.deepEqual(cachedRunRow(root, "r1", [manifest, extra], build), { symbol: "running" });
  assert.deepEqual(cachedRunRow(root, "r1", [manifest, extra], build), { symbol: "running" });
  assert.equal(builds, 5, "没结束的每次都重读");
  assert.equal(stateDbFast(root).prepare("SELECT COUNT(*) AS n FROM run_index").get()!.n, 0, "没结束的不留缓存行");

  fs.writeFileSync(manifest, JSON.stringify({ finished_at: "2026-10-09T11:00:00+08:00", symbol: "done" }));
  cachedRunRow(root, "r1", [manifest, extra], build);
  forgetRun(root, "r1");
  assert.equal(stateDbFast(root).prepare("SELECT COUNT(*) AS n FROM run_index").get()!.n, 0);
});
