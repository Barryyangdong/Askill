/** 个股所属题材(stock_themes.ts):题材全集里成分股有它的;属性 / 风格类概念滤掉;二级在前、成分少的在前;没有名单时写明原因 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { stockThemes, themesOfStock } from "../src/finance/shortline/stock_themes.ts";
import { resetUniverse, universeFile, type Universe } from "../src/finance/shortline/theme_universe.ts";
import { DEFAULT_WATCH_CONFIG } from "../src/finance/shortline/watch_config.ts";
import type { ServiceContext } from "../src/service.ts";

const theme = (code: string, name: string, level: 1 | 2, members: string[], parent: string | null = null, kind: "industry1" | "industry2" | "concept" = level === 1 ? "industry1" : "concept") =>
  ({ code, name, kind, level, parent, parent_overlap: null, cross: false, members });
const U: Universe = {
  schema: 1, date: "2026-12-09", built_at: "", source: "", rule: "", stocks: {}, excluded: [], failed: [],
  counts: { level1: 1, level2: 3, industry2: 0, concept: 3, stocks: 3 },
  themes: [
    theme("I1", "社会服务", 1, ["sz000721", "sh600000"]),
    theme("C1", "预制菜", 2, ["sz000721", "sh600001", "sh600002"], "I1"),
    theme("C2", "旅游概念", 2, ["sz000721"], "I1"),
    theme("C3", "高市净率", 2, ["sz000721"], "I1"),
    theme("C4", "白酒概念", 2, ["sh600519"], "I1"),
  ],
};

test("成分股有它的题材:二级在前、成分少的在前;名字含屏蔽词的概念滤掉", () => {
  const deny = DEFAULT_WATCH_CONFIG.universe.concept_name_deny;
  const rows = themesOfStock(U, "000721", deny);
  assert.deepEqual(rows.map((r) => r.name), ["旅游概念", "预制菜", "社会服务"]);
  assert.equal(rows[0]!.parent, "社会服务");
  assert.equal(rows[2]!.level, 1);
  assert.deepEqual(themesOfStock(U, "abc"), []);
});

test("屏蔽词里有指数成分、风格、财务属性、热度榜这类", () => {
  const deny = DEFAULT_WATCH_CONFIG.universe.concept_name_deny;
  for (const n of ["HS300_", "上证180_", "中证500", "大盘成长", "小盘价值", "高市净率", "股东户数减少", "定增预案", "反转股", "东方财富热股", "最近多板"])
    assert.ok(deny.some((w) => n.includes(w)), n);
  for (const n of ["预制菜", "中华老字号", "低空经济", "白酒概念", "量子通信"]) assert.ok(!deny.some((w) => n.includes(w)), n);
});

test("读本机名单;没有名单时回空、写明原因", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-stock-themes-"));
  const ctx = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath } as ServiceContext;
  try {
    resetUniverse();
    const none = await stockThemes(ctx, root, { symbol: "000721" });
    assert.equal(none.date, null);
    assert.match(none.note ?? "", /还没取到/);
    fs.mkdirSync(path.dirname(universeFile(root, U.date)), { recursive: true });
    fs.writeFileSync(universeFile(root, U.date), JSON.stringify(U));
    const r = await stockThemes(ctx, root, { symbol: "000721" });
    assert.equal(r.date, "2026-12-09");
    assert.deepEqual(r.themes.map((t) => t.name), ["旅游概念", "预制菜", "社会服务"]);
    assert.match((await stockThemes(ctx, root, { symbol: "600003" })).note ?? "", /2026-12-09 的题材名单里没有这只/);
    await assert.rejects(stockThemes(ctx, root, { symbol: "12" }));
  } finally { resetUniverse(); fs.rmSync(root, { recursive: true, force: true }); }
});
