import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { MAX_READ_CHARS, TOOL_RESULT_CAP, callRunTool, readRunFile, runToolResultText } from "../src/run_tools.ts";
import { compactEnvelopeText } from "../src/tool_present.ts";

/**
 * read_run_file 交给模型的样子:取数信封给紧凑版(无损,只是相同字段写一次、不缩进),其余文件原样;
 * 单次最多 MAX_READ_CHARS 字,加上读取信息也在单条工具结果上限以内 —— 不再「读了被整份拒、白跑一轮」。
 */

const row = (i: number) => ({
  id: `ev-${String(i).padStart(12, "0")}`, symbol: "000066", market: "SZ", field: i % 2 ? "revenue_cum" : "net_profit_cum",
  value: 1000 + i, unit: "元", currency: "CNY", period: `2026-0${(i % 4) + 1}-30`, as_of: "2026-12-07", source: "sina",
  endpoint: "akshare.stock_financial_abstract", fetched_at: "2026-12-07T14:38:31+08:00", adjustment: "not_applicable",
  raw_ref: "raw/extracted_a.csv", ...(i === 3 ? { note: "第 3 条单独的备注" } : {}),
});
const envelope = (n: number) => ({
  script: "fetch_financials", symbol: "000066", market: "SZ", status: "ok", fetched_at: "2026-12-07T14:38:30+08:00",
  primary_source: "sina", used_sources: ["sina"], evidence: Array.from({ length: n }, (_, i) => row(i)),
  extra: { periods: ["2026-09-30"], raw_files: ["raw/a.csv"], raw_binding: "single", provenance: { python: "3.12" }, traceback_tail: "Traceback..." },
  errors: [], missing: [],
});

function runDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vra-read-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ctxOf = (dir: string) => ({ runDir: dir, repoRoot: dir, python: "python3" });

/** 紧凑文本 → 还原成每条完整的证据(evidence_shared 并回每一条) */
function expand(text: string): { head: Record<string, unknown>; rows: Record<string, unknown>[] } {
  const parsed = JSON.parse(text) as Record<string, unknown> & { evidence: Record<string, unknown>[]; evidence_shared?: Record<string, unknown> };
  const { evidence, evidence_shared, ...head } = parsed;
  return { head, rows: evidence.map((r) => ({ ...(evidence_shared ?? {}), ...r })) };
}

test("取数信封压缩无损:每条证据的字段一个不少(含序列计算要照抄的 raw_ref),只去掉附加信息里的内部字段", () => {
  const env = envelope(30);
  const text = compactEnvelopeText(env)!;
  const { head, rows } = expand(text);
  assert.equal(rows.length, 30);
  for (const [i, r] of rows.entries()) assert.deepEqual(Object.fromEntries(Object.keys(env.evidence[i]!).map((k) => [k, r[k]])), env.evidence[i], `第 ${i} 条`);
  assert.deepEqual(Object.keys(rows[0]!).sort(), Object.keys(env.evidence[0]!).sort(), "不多出字段");
  assert.equal(head.status, "ok");
  assert.deepEqual(head.extra, { periods: ["2026-09-30"] });
  for (const hidden of ["raw_files", "raw_binding", "provenance", "Traceback"]) assert.ok(!text.includes(hidden), hidden);
  assert.ok(text.includes('"raw_ref":"raw/extracted_a.csv"'), "raw_ref 提到 evidence_shared 里,仍在");
  assert.equal(text.split("\n").length, 30 + 2, "每条证据单占一行");
  assert.ok(text.length < JSON.stringify(env, null, 2).length * 0.4, "比缩进版短一半以上");
  // 不是信封:不动
  assert.equal(compactEnvelopeText({ status: "ok" }), null);
  assert.equal(compactEnvelopeText([1, 2]), null);
  assert.deepEqual(expand(compactEnvelopeText({ status: "failed", evidence: [] })!).rows, []);
});

test("read_run_file:fetch 下的信封给紧凑版,其余文件原样;偏移按交给模型的文本算", () => {
  const big = JSON.stringify(envelope(40), null, 2);
  const stage = JSON.stringify({ stage: "profile", evidence: [{ id: "ev-1" }], status: "complete" }, null, 2);
  const dir = runDir({ "fetch/fetch_financials.json": big, "fetch/_ledger.json": '{"a":{"status":"ok"}}\n', "stages/profile.json": stage, "report.md": "# 报告\n正文\n" });
  try {
    const r = readRunFile(ctxOf(dir), "fetch/fetch_financials.json");
    assert.equal(r.text, compactEnvelopeText(JSON.parse(big)));
    assert.equal(r.total_chars, r.text.length);
    assert.equal(readRunFile(ctxOf(dir), "fetch/_ledger.json").text, '{"a":{"status":"ok"}}\n', "账本不是信封,原样");
    assert.equal(readRunFile(ctxOf(dir), "stages/profile.json").text, stage, "阶段产物原样(哪怕长得像信封)");
    assert.equal(fs.readFileSync(path.join(dir, "fetch/fetch_financials.json"), "utf8"), big, "磁盘文件不动");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("大文件分段读:单次不超过上限,在条目之间断开,按 next_offset 接着读能拼回全文;limit 超上限按上限给不拒", () => {
  const file = JSON.stringify(envelope(600), null, 2);
  const dir = runDir({ "fetch/big.json": file });
  try {
    const ctx = ctxOf(dir);
    let offset: number | null = 0;
    let all = "";
    let reads = 0;
    while (offset !== null) {
      const r = callRunTool(ctx, "read_run_file", { path: "fetch/big.json", offset, limit_chars: 999_999_999 }) as ReturnType<typeof readRunFile>;
      assert.ok(r.text.length <= MAX_READ_CHARS);
      assert.ok(runToolResultText("read_run_file", r).length <= TOOL_RESULT_CAP, "交给模型的整条结果在上限以内");
      if (r.next_offset !== null) assert.ok(r.text.endsWith("\n"), "断点落在条目之间");
      all += r.text;
      offset = r.next_offset;
      reads += 1;
    }
    assert.ok(reads > 1);
    assert.equal(all, compactEnvelopeText(JSON.parse(file)), "拼回全文");
    assert.equal(expand(all).rows.length, 600);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("read_run_file 的工具结果:第一行读取信息,第二行起是原文,内容不再包一层 JSON 转义", () => {
  const text = runToolResultText("read_run_file", { path: "fetch/a.json", text: '{"a":"x"}\n第二行', offset: 0, next_offset: null, total_chars: 13 });
  const [first, ...rest] = text.split("\n");
  assert.deepEqual(JSON.parse(first!), { path: "fetch/a.json", offset: 0, next_offset: null, total_chars: 13 });
  assert.equal(rest.join("\n"), '{"a":"x"}\n第二行');
  assert.equal(runToolResultText("list_run_files", { files: [] }), '{"files":[]}');
});
