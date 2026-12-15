/**
 * 只读缓存没命中(cache_only + 没快照)没有联网,不算数据源失败:不进连续失败计数。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fetchEndpoint, ServiceError, type ServiceContext } from "../src/service.ts";
import { sourceHealth } from "../src/source_health.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("只读缓存没命中:抛 no_snapshot,但不记成数据源失败", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-cache-miss-"));
  try {
    const ctx = { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath } as ServiceContext;
    const registry = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: { id: string; args?: unknown }[] };
    const endpoint = registry.endpoints.find((e) => e.id === "tx_kline")?.id ?? registry.endpoints[0].id;
    for (let i = 0; i < 6; i++) {
      await assert.rejects(
        fetchEndpoint(ctx, { endpoint, symbol: "600519", consistency: { mode: "cache_only" }, signal: new AbortController().signal }),
        (e: unknown) => e instanceof ServiceError && e.code === "no_snapshot",
      );
    }
    const row = sourceHealth(dataRoot).find((r) => r.endpoint === endpoint);
    assert.equal(row?.consecutive_failures ?? 0, 0);
    assert.equal(row?.failed ?? 0, 0);
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
