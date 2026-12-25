/** 夜里回补、整条重算的 Python 拿得到「大块内存用完就还给系统」那三个开关；别的 Python 调用照旧，密钥一律不带。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MALLOC_ENV_KEYS, tacticsDeps } from "../src/finance/tactics.ts";
import { LINUX_MALLOC_ENV } from "../src/startup.ts";

test("名字和启动器设的是同一组", () => {
  assert.deepEqual([...MALLOC_ENV_KEYS].sort(), Object.keys(LINUX_MALLOC_ENV).sort());
});

test("只有回补带上这三个开关，密钥不带", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backfill-env-"));
  const saved = Object.fromEntries([...MALLOC_ENV_KEYS, "VRA_TEST_SECRET"].map((key) => [key, process.env[key]]));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  // 假的解释器：把自己拿到的环境原样交回来
  const python = path.join(dir, "python");
  fs.writeFileSync(python, `#!/bin/sh
printf '{"ok":true,"result":{"args":"%s","arena":"%s","mmap":"%s","trim":"%s","secret":"%s"}}' "$*" "$MALLOC_ARENA_MAX" "$MALLOC_MMAP_THRESHOLD_" "$MALLOC_TRIM_THRESHOLD_" "$VRA_TEST_SECRET"
`, { mode: 0o755 });
  const ctx = { repoRoot: dir, dataRoot: dir, python };
  const seen = async (call: Promise<{ ok: boolean; result?: Record<string, unknown> }>) => {
    const reply = await call;
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.result!;
  };

  Object.assign(process.env, { ...LINUX_MALLOC_ENV, VRA_TEST_SECRET: "不该带出去" });
  assert.deepEqual(await seen(tacticsDeps.backfill(ctx, ["rederive"], { timeoutMs: 60_000 })),
    { args: "-m backtest.tactics.sources.backfill rederive", arena: "2", mmap: "131072", trim: "131072", secret: "" });
  assert.deepEqual(await seen(tacticsDeps.python(ctx, { action: "status" }, { timeoutMs: 60_000 })),
    { args: "-m backtest.tactics.cli", arena: "", mmap: "", trim: "", secret: "" });

  for (const key of MALLOC_ENV_KEYS) delete process.env[key];
  assert.deepEqual(await seen(tacticsDeps.backfill(ctx, ["nightly"], { timeoutMs: 60_000 })),
    { args: "-m backtest.tactics.sources.backfill nightly", arena: "", mmap: "", trim: "", secret: "" }, "外面没设就不带");
});
