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
const fetchResult = (n: number, extraMore: Record<string, unknown> = {}) => ({
  envelope: {
    script: "x.py", symbol: "MARKET", market: "CN", status: "ok", fetched_at: "2026-12-18T12:10:45+08:00",
    evidence: Array.from({ length: n }, (_, i) => row(i)), errors: [],
    extra: { raw_files: ["raw/a.json"], raw_binding: "single", provenance: { python: "3.12" }, date: "2026-12-18", ...extraMore },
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
  assert.equal((shown.envelope.extra as Record<string, unknown>).date, "2026-12-18");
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
    name: "fetch", description: "", schema, run: () => big, present: (r, max) => presentFetchResult(r, max),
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

test("有整份摘要:默认只给摘要、状态、时间、条数和怎么取明细,不给逐条和附加大块", () => {
  const raw = fetchResult(400, { text: "[摘要] 一共 400 条，最大 399", result: { rows: Array.from({ length: 400 }, (_, i) => ({ i })) } });
  raw.envelope.errors = [{ source: "s", error: "一段报错 ".repeat(100) }] as never;
  const shown = presentFetchResult(raw, 12_000) as Record<string, unknown>;
  const text = JSON.stringify(shown);
  assert.ok(text.length < 2_000, `只有几百字:${text.length}`);
  assert.equal(shown.text, "[摘要] 一共 400 条，最大 399");
  assert.equal(shown.status, "ok");
  assert.equal(shown.evidence_count, 400);
  assert.equal(shown.as_of, "2026-12-18");
  assert.equal(shown.fetched_at, "2026-12-18T12:10:45+08:00");
  assert.match(String(shown.hint), /detail/);
  assert.ok(!("evidence" in shown) && !text.includes("rows"), "不给逐条和 result");
  assert.ok((shown.errors as { error: string }[])[0]!.error.length <= 200, "报错收短");
  for (const hidden of ["/Users/someone", "raw/", "trace"]) assert.ok(!text.includes(hidden), hidden);
});

test("摘要本身超上限:按字截断并写明", () => {
  const raw = fetchResult(3, { text: "长".repeat(30_000) });
  const shown = presentFetchResult(raw, 12_000) as Record<string, unknown>;
  assert.ok(JSON.stringify(shown).length <= 12_000);
  assert.match(String(shown.text), /摘要太长/);
});

test("带 detail:只给匹配关键词的几条,每条一行,保留编号、数值、期间;超出写明匹配总数", () => {
  const raw = fetchResult(400, { text: "摘要" });
  const one = presentFetchResult(raw, 12_000, { match: ["第 7 条"] }) as Record<string, unknown>;
  assert.equal(one.matched, 1);
  assert.equal(one.total, 400);
  assert.deepEqual(one.rows, ["ev-000000000007 | row_value=7只 | 2026-12-18 | 第 7 条的备注"]);
  const many = presentFetchResult(raw, 12_000, { match: ["row_value"], limit: 5 }) as Record<string, unknown>;
  assert.equal((many.rows as string[]).length, 5);
  assert.equal(many.matched, 399);
  assert.match(String(many.rows_note), /匹配到 399 条，只给了前 5 条/);
  const tight = presentFetchResult(raw, 3_000, { match: ["row_value"], limit: 200 }) as Record<string, unknown>;
  assert.ok(JSON.stringify(tight).length <= 3_000);
  assert.match(String(tight.rows_note), /字数到上限/);
  const none = presentFetchResult(raw, 12_000, { match: ["不存在"] }) as Record<string, unknown>;
  assert.deepEqual(none.rows, []);
  assert.match(String(none.rows_note), /不要当成没有数据/);
});

test("没有摘要、有逐条明细:附加信息里的大块结构不给,写明省掉了哪些键", () => {
  const raw = fetchResult(20, { result: { rows: Array.from({ length: 400 }, (_, i) => ({ i, name: `名字${i}` })) }, small: "口径说明" });
  const shown = presentFetchResult(raw, 12_000) as { envelope: Record<string, unknown> };
  const extra = shown.envelope.extra as Record<string, unknown>;
  assert.equal(extra.result, undefined);
  assert.equal(extra.small, "口径说明");
  assert.deepEqual((shown.envelope.extra_omitted as { keys: string[] }).keys, ["result"]);
  assert.equal((shown.envelope.evidence as unknown[]).length, 20);
});

test("没有逐条明细、内容在附加信息的列表里:列表按条裁到上限以内并写明总数", () => {
  const raw = fetchResult(0, { items: Array.from({ length: 500 }, (_, i) => ({ id: i, title: `第 ${i} 条快讯的标题` })) });
  const shown = presentFetchResult(raw, 6_000) as { envelope: Record<string, unknown> };
  assert.ok(JSON.stringify(shown).length <= 6_000);
  const extra = shown.envelope.extra as Record<string, unknown>;
  const t = extra.items_truncated as { shown: number; total: number };
  assert.equal(t.total, 500);
  assert.equal((extra.items as unknown[]).length, t.shown);
  assert.ok(t.shown > 10 && t.shown < 500);
});

test("执行器把校验过的参数交给 present:取数工具按 detail 筛明细", async () => {
  const schema = z.object({ detail: z.object({ match: z.array(z.string()) }).optional() }).strict();
  const big = fetchResult(400, { text: "摘要" });
  const ex = createToolExecutor([{ name: "fetch", description: "", schema, run: () => big,
    present: (r, max, a: { detail?: { match: string[] } }) => presentFetchResult(r, max, a.detail) }], new AbortController().signal, { maxResultChars: 12_000 });
  const plain = await ex.call("fetch", {});
  assert.ok(plain.kind === "result" && /"text":"摘要"/.test(plain.text));
  const picked = await ex.call("fetch", { detail: { match: ["第 9 条"] } });
  assert.ok(picked.kind === "result" && /第 9 条的备注/.test(picked.text) && /"matched":1/.test(picked.text));
});
