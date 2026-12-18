import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { createToolExecutor, type AssistantTool } from "../src/assistant_bridge.ts";
import { presentFetchResult } from "../src/tool_present.ts";
import "../src/finance/register.ts";

// 仿一份行数多的取数结果:每条都重复带着来源、时间、端点说明和原始文件位置
const row = (i: number) => ({
  id: `ev-${String(i).padStart(12, "0")}`, symbol: "MARKET", market: "CN", field: i === 0 ? "count" : "row_value",
  value: i, unit: "只", currency: "n/a", period: "2026-12-18", as_of: "2026-12-18", source: "src",
  endpoint: "一段很长的端点说明 ".repeat(6), fetched_at: "2026-12-18T12:10:45+08:00", adjustment: "not_applicable",
  raw_ref: `raw/file_${i}.json`, note: `第 ${i} 条的备注`, record_key: `k${i}`,
});
const fetchResult = (n: number) => ({
  envelope: {
    script: "x.py", symbol: "MARKET", market: "CN", status: "ok", fetched_at: "2026-12-18T12:10:45+08:00",
    evidence: Array.from({ length: n }, (_, i) => row(i)), errors: [],
    extra: { text: "整份摘要", raw_files: ["raw/a.json"], raw_binding: "single", provenance: { python: "3.12" }, date: "2026-12-18" },
  },
  exit_code: 0, out_dir: "/Users/someone/private/run", duration_ms: 10, stderr_tail: "trace", cached: false, fetched_at: "2026-12-18T12:10:45+08:00",
});

test("取数结果交给模型:相同字段只写一次,数值、编号、备注不丢,内部路径不交出去", () => {
  const raw = fetchResult(50);
  const shown = presentFetchResult(raw, 1_000_000) as { envelope: Record<string, unknown> } & Record<string, unknown>;
  const text = JSON.stringify(shown);
  assert.ok(text.length < JSON.stringify(raw).length / 2, "压缩后不到原来一半");
  assert.equal(shown.envelope.evidence_truncated, undefined);
  assert.deepEqual(shown.envelope.evidence_shared, {
    symbol: "MARKET", market: "CN", unit: "只", currency: "n/a", period: "2026-12-18", as_of: "2026-12-18", source: "src",
    endpoint: "一段很长的端点说明 ".repeat(6), fetched_at: "2026-12-18T12:10:45+08:00", adjustment: "not_applicable",
  });
  const rows = shown.envelope.evidence as Record<string, unknown>[];
  assert.equal(rows.length, 50);
  assert.deepEqual(rows[7], { id: "ev-000000000007", field: "row_value", value: 7, note: "第 7 条的备注", record_key: "k7" });
  for (const hidden of ["/Users/someone", "raw/file_", "raw/a.json", "trace", "provenance", "out_dir"]) assert.ok(!text.includes(hidden), hidden);
  assert.equal((shown.envelope.extra as Record<string, unknown>).text, "整份摘要");
  assert.equal(shown.envelope.status, "ok");
  assert.equal(shown.cached, false);
});

test("压缩后仍放不下:按条裁到上限以内,写明给了几条、一共几条", () => {
  const raw = fetchResult(400);
  const cap = 6_000;
  const shown = presentFetchResult(raw, cap) as { envelope: Record<string, unknown> };
  assert.ok(JSON.stringify(shown).length <= cap);
  const t = shown.envelope.evidence_truncated as { shown: number; total: number; note: string };
  assert.equal(t.total, 400);
  assert.ok(t.shown > 10 && t.shown < 400);
  assert.equal((shown.envelope.evidence as unknown[]).length, t.shown);
  assert.match(t.note, /不要拿给出的条数当总数/);
  // 最前面的汇总条目留着
  assert.equal((shown.envelope.evidence as Record<string, unknown>[])[0]!.field, "count");
});

test("不是取数结果的形状:原样返回", () => {
  assert.deepEqual(presentFetchResult({ a: 1 }, 10), { a: 1 });
  assert.equal(presentFetchResult(null, 10), null);
});

test("执行器:工具有 present 时按它的样子交给模型,来源和失败判定仍按原始结果算;放得下就不再报「结果过大」", async () => {
  const schema = z.object({}).strict();
  const big = fetchResult(400);
  const tools: AssistantTool[] = [{
    name: "fetch", description: "", schema, run: () => big, present: presentFetchResult,
    cite: (_a: unknown, r: unknown) => ({ label: "数据", count: ((r as typeof big).envelope.evidence).length }),
  }, { name: "plain", description: "", schema, run: () => big }];
  const ex = createToolExecutor(tools, new AbortController().signal, { maxResultChars: 40_000 });
  assert.ok(JSON.stringify(big).length > 40_000, "原样超过上限");
  const out = await ex.call("fetch", {});
  assert.equal(out.kind, "result");
  if (out.kind !== "result") return;
  assert.equal(out.isError, false);
  assert.ok(out.text.length <= 40_000);
  assert.ok(!out.text.includes("结果过大"));
  assert.equal(ex.receipts[0]!.ok, true);
  assert.equal(ex.receipts[0]!.cite?.count, 400, "来源面板按原始条数记");
  assert.equal(ex.texts[0], out.text, "数字核对拿的是模型实际看到的文本");
  // 收紧的上限照样生效
  const tight = await ex.call("fetch", {}, { maxResultChars: 5_000 });
  assert.ok(tight.kind === "result" && tight.text.length <= 5_000 && /evidence_truncated/.test(tight.text));
  // 没有 present 的工具照旧:超了就告诉模型缩小范围
  const plain = await ex.call("plain", {});
  assert.ok(plain.kind === "result" && plain.isError && /结果过大/.test(plain.text));
});

test("执行器:present 自己出错不连累调用,退回原样再按大小检查", async () => {
  const schema = z.object({}).strict();
  const ex = createToolExecutor([{ name: "t", description: "", schema, run: () => ({ ok: 1 }), present: () => { throw new Error("bug"); } }], new AbortController().signal);
  const out = await ex.call("t", {});
  assert.ok(out.kind === "result" && !out.isError && out.text === '{"ok":1}');
});
