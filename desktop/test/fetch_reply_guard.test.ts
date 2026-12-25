/**
 * 取数接口回「已过期、后台在补」的旧数时，整理出来的内容必须带着这个标记，否则旧的会被当成新的记住。
 * 守门：backend.fetch 的回包在类型上看不到内容，只能经 readReply 整理（标记自动带上），漏了类型检查过不了。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { readReply, readReplyEach, serverStale } from "../src/verticals/finance/lib/query/cached.ts";
import { withRenderer } from "./helpers/render.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIB = path.join(ROOT, "src/verticals/finance/lib");

/** 按项目的类型设置检查几段写法，返回每段有没有类型错误（文件只在内存里） */
function typeErrors(bodies: Record<string, string>): Record<string, boolean> {
  const { config } = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT);
  const files = new Map(Object.entries(bodies).map(([name, body]) => [path.join(LIB, `__guard_${name}.ts`),
    `import { backend } from "./backend.ts";\nimport { readReply } from "./query/cached.ts";\nexport async function probe() {\n${body}\n}\n`]));
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = f => files.has(f) || fileExists.call(host, f);
  host.readFile = f => files.get(f) ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, ...rest) => files.has(f) ? ts.createSourceFile(f, files.get(f)!, lang) : getSourceFile.call(host, f, lang, ...rest);
  const program = ts.createProgram([...files.keys(), path.join(ROOT, "src/vite-env.d.ts")].filter(f => files.has(f) || fs.existsSync(f)), options, host);
  return Object.fromEntries([...files.keys()].map((f, i) => [Object.keys(bodies)[i]!, program.getSemanticDiagnostics(program.getSourceFile(f)).length > 0]));
}

test("不经 readReply 就读取数回包的内容，类型检查过不了", () => {
  assert.deepEqual(typeErrors({
    good: `const r = await backend.fetch("x"); return readReply(r, ({ envelope }) => ({ n: envelope.evidence.length }));`,
    direct: `const r = await backend.fetch("x"); return r.envelope.evidence.length;`,
    destructured: `const { envelope } = await backend.fetch("x"); return envelope;`,
    passthrough: `const r = await backend.fetch("x"); return readReply(r, x => x.envelope);`,
  }), { good: false, direct: true, destructured: true, passthrough: true });
});

test("整理结果带着「已过期」：对象、列表、按代码的表；新的不带", () => {
  const reply = (stale?: true) => ({ envelope: { evidence: [1, 2] }, cached: true, fetched_at: "", duration_ms: 1, ...(stale && { stale }) }) as never;
  assert.equal(serverStale(readReply(reply(true), () => ({ n: 1 }))), true);
  const list = readReply<number[]>(reply(true), () => [1, 2]);
  assert.deepEqual([serverStale(list), [...list]], [true, [1, 2]]);
  assert.equal(serverStale(readReply(reply(), () => ({ n: 1 }))), false);
  assert.equal(readReply(reply(true), () => null), null);
  assert.deepEqual(readReplyEach(reply(true), () => ({ "600000": { price: 1 } })), { "600000": { price: 1, stale: true } }, "表里不多出别的键");
});

test("补上的几处：报价、行业成分、联播、外围快讯、指数、概率、题材快讯，旧数都不算新鲜", async () => {
  await withRenderer(async r => {
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    const { serverStale: isStale } = await r.load("/src/verticals/finance/lib/query/cached.ts");
    const { quoteQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
    const { api } = await r.load("/src/verticals/finance/lib/api.ts");
    const { cctvQuery, wscnQuery } = await r.load("/src/verticals/finance/news/OutsidePanel.tsx");
    const { industriesQuery } = await r.load("/src/verticals/finance/shortline/ThemeWorkspace.tsx");
    const { limitsQuery } = await r.load("/src/verticals/finance/components/ReviewMarketCharts.tsx");
    const { rhythmQuery } = await r.load("/src/verticals/finance/components/ReviewSentimentRhythm.tsx");
    const day = "2026-12-09";
    const price = (key: string) => ({ record_key: key, field: "price", value: 10, note: "" });
    backend.fetch = async () => ({ cached: true, stale: true, fetched_at: "", envelope: {
      status: "ok", fetched_at: "", errors: [], missing: [], extra: { date: day, groups: [{ name: "银行", members: [] }] },
      evidence: [price("sh600000"), price("usINX"), price("hkHSI")],
    } });
    backend.shortlineView = async () => ({ date: day, series: [{ date: day, up: 1, down: 1, total: 1, score: 50 }], stale: true });
    const quote = await quoteQuery.read("600000");
    assert.deepEqual([quote.price, isStale(quote)], [10, true]);
    assert.equal(quoteQuery.peek("600000"), undefined, "旧的不算新鲜，下次照常重取");
    for (const got of [await api.globalIndices(), await api.macroProbability(), await cctvQuery.read(), await wscnQuery.read(),
      await industriesQuery.read(day), await limitsQuery.read(day), await rhythmQuery.read(day)]) assert.equal(isStale(got), true);
  });
});
