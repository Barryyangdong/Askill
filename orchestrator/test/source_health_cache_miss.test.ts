/**
 * 只读缓存没命中(cache_only + 没快照)没有联网,不算数据源失败:不进连续失败计数。
 * 只当候补的端点取坏了:连续失败照记,不算成它登记的来源这个小时坏了一次。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fetchEndpoint, ServiceError, type ServiceContext } from "../src/service.ts";
import { sourceHealth, sourceHourly } from "../src/source_health.ts";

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

test("只当候补的端点(backup_only)取坏了:端点自己的连续失败照记,不记进登记来源按小时的统计 —— 报警线按那份看这家数据源坏没坏", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-backup-only-"));
  try {
    const ctx = { repoRoot: REPO, dataRoot, python: "/usr/bin/false", node: process.execPath } as ServiceContext;
    const broken = (endpoint: string, codes: string[]) => assert.rejects(fetchEndpoint(ctx, { endpoint, args: { codes, parts: ["kline"], count: 20 }, signal: new AbortController().signal }));
    await broken("em_board_series", ["BK1130"]);
    await broken("tx_board_series", ["pt01801080"]);
    assert.deepEqual(sourceHealth(dataRoot).map((r) => [r.endpoint, r.consecutive_failures]).sort(), [["em_board_series", 1], ["tx_board_series", 1]]);
    assert.deepEqual(sourceHourly(dataRoot).filter((r) => r.iface === "").map((r) => [r.source, r.broken]), [["tencent", 1]]);
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
