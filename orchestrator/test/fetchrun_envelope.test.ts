/**
 * 取数脚本写出来的文件读不出来或不合契约时:按「这个来源没取到」记账,研究照常往下做。
 * 留着坏文件的话,每个阶段的校验都过不了(2026-12-21 有一次研究因为一个 NaN 白跑了 43 分钟)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { makeConfig } from "../src/config.ts";
import { runFetchScripts, type Ledger } from "../src/fetchrun.ts";
import { sha256File } from "../src/fsutil.ts";
import { loadRun, validateFetchIntegrity } from "../src/validator.ts";

const TS = "2026-12-21T10:00:00+08:00";
const envelope = (script: string, over: Record<string, unknown> = {}) => ({ script, symbol: "688801", market: "SH", status: "ok", fetched_at: TS,
  primary_source: "tencent", used_sources: ["tencent"], extra: {}, errors: [], missing: [],
  evidence: [{ id: "ev-aaaaaa", symbol: "688801", market: "SH", field: "price", value: 1.5, unit: "元", currency: "CNY", period: "2026-12-21", as_of: "2026-12-21",
    source: "tencent", endpoint: "qt", fetched_at: TS, adjustment: "none", raw_ref: null }], ...over });

/** 假取数进程:不看参数里的脚本内容,只按脚本名写出事先给好的文件 */
async function fetchWith(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-envelope-"));
  const bin = path.join(root, "fetcher");
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const files = ${JSON.stringify(files)};
const name = path.basename(process.argv[2], ".py");
fs.writeFileSync(path.join(process.argv[process.argv.indexOf("--out-dir") + 1], "fetch", name + ".json"), files[name]);
`, { mode: 0o700 });
  const cfg = makeConfig({ symbol: "688801", runId: "envelope", repoRoot: root, python: bin, endpointScope: "core" });
  for (const dir of ["raw", "fetch"]) fs.mkdirSync(path.join(cfg.runDir, dir), { recursive: true });
  const ledger: Ledger = {};
  await runFetchScripts(cfg, "financials", Object.keys(files), () => {}, ledger);
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(cfg.runDir, "fetch", `${name}.json`), "utf8")) as { status: string; evidence: unknown[]; errors: { error: string }[] };
  return { root, cfg, ledger, read };
}

test("坏的取数文件按没取到记账，不拖垮后面的阶段；好的照旧", { skip: process.platform === "win32" }, async () => {
  const { root, cfg, ledger, read } = await fetchWith({
    fetch_financials: JSON.stringify(envelope("fetch_financials")).replace("1.5", "NaN"),
    fetch_estimates: JSON.stringify(envelope("fetch_estimates", { fetched_at: 123 })),
    fetch_quote: JSON.stringify(envelope("fetch_quote")),
  });
  try {
    for (const [name, why] of [["fetch_financials", /读不出来/], ["fetch_estimates", /不合契约.*fetched_at/]] as const) {
      const env = read(name);
      assert.equal(env.status, "failed", name);
      assert.deepEqual(env.evidence, [], "坏文件里的数一个都不带进研究");
      assert.match(env.errors[0]!.error, why);
      assert.match(env.errors[0]!.error, /脚本退出码 0/, "脚本自己说成功也要写明,方便查");
      assert.equal(ledger[name]!.status, "error");
      assert.equal(ledger[name]!.sha256, sha256File(path.join(cfg.runDir, "fetch", `${name}.json`)));
    }
    assert.equal(read("fetch_quote").status, "ok");
    assert.equal(ledger.fetch_quote!.status, "ok");
    assert.equal(ledger.fetch_quote!.exit_code, 0);
    // 只剩假数据自己缺原始响应这一条,没有一条是取数文件坏了
    const { errors } = validateFetchIntegrity(loadRun(cfg.runDir, ledger));
    assert.deepEqual(errors.filter((e) => !e.includes("缺 raw_ref")), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
