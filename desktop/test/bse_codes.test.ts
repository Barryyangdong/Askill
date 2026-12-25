// 北交所 2025 年换过代码（2025-05-06 先换 6 只，2025-10-09 换完其余）：页面上一律是现在的代码。
// 以前在这台电脑上记下的老代码（最近看过、持仓先后、旧链接、旧任务）跟着认；换代码以前的成交带一句「当时代码」。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";

import { textOf, withRenderer } from "./helpers/render.ts";
import { makeSpell } from "../src/verticals/finance/lib/pinyin.ts";
import { PINYIN_CODES, PINYIN_SYLLABLES } from "../src/verticals/finance/lib/pinyinTable.ts";
import { latestCodes, type RecentItem } from "../src/verticals/finance/lib/recents.ts";
import { buildIndex, needsRemote, searchLocal, type SymbolIndex } from "../src/verticals/finance/lib/symbolIndex.ts";
import { jobTitle } from "../src/verticals/finance/lib/taskResults.ts";
import { parseTradeCsv } from "../src/verticals/finance/lib/tradeCsv.ts";
import { workspaceReturn } from "../src/verticals/finance/lib/workspaceJourney.ts";

const F = "/src/verticals/finance";

test("最近看过的：老代码换成现在的，新老各看过一次的只留最近那条，别的一条不动", () => {
  const seen: RecentItem[] = [
    { kind: "stock", id: "920932", label: "科达自控", sub: "920932", at: 9 },
    { kind: "stock", id: "600519", label: "贵州茅台", sub: "600519", at: 8 },
    { kind: "stock", id: "831832", label: "831832", sub: "831832", at: 7 },
    { kind: "stock", id: "430047", label: "430047", sub: "430047", at: 6 },
    { kind: "theme", id: "831832", label: "题材", at: 5 },
  ];
  assert.deepEqual(latestCodes(seen), [seen[0], seen[1], { kind: "stock", id: "920047", label: "920047", sub: "920047", at: 6 }, seen[4]]);
});

test("旧任务、旧链接里的老代码：标题写现在的代码，返回地址照样回得去", () => {
  assert.equal(jobTitle({ key: "debate:831832", title: "831832" }), "多空辩论 · 920932");
  assert.equal(jobTitle({ key: "debate:600519", title: "600519" }), "多空辩论 · 600519");
  assert.equal(workspaceReturn("/watch?symbol=831832"), "/watch?symbol=920932");
  assert.equal(workspaceReturn("/watch?symbol=600000"), "/watch?symbol=600000");
});

test("搜老代码：本机名单当场给出现在那只，不用联网；只打了一半的不算", () => {
  const list: [string, string][] = [["600519", "贵州茅台"], ["920932", "科达自控"], ["920047", "诺思兰德"]];
  const index = buildIndex({ version: "v", codes: list.map(([c]) => c).join("\n"), names: list.map(([, n]) => n).join("\n"), kinds: "sss" }, makeSpell(PINYIN_SYLLABLES, PINYIN_CODES)) as SymbolIndex;
  for (const q of ["831832", "bj831832", "831832.BJ", "920932"]) {
    const hit = searchLocal(index, q);
    assert.deepEqual([hit.matches.map((m) => m.symbol), needsRemote(hit)], [["920932"], false], q);
  }
  assert.deepEqual(searchLocal(index, "83183").matches, []);
});

test("表格导入：换代码以前的成交按现在的代码记，说明里写一句；换代码以后的和沪深的不写", () => {
  const head = "日期,代码,名称,买卖,数量,价格\n";
  const both = parseTradeCsv(`${head}2025-09-26,831832,科达自控,买入,1000,10\n2025-09-29,831832,科达自控,买入,200,10.5\n2025-10-10,920932,科达自控,卖出,1200,12`);
  assert.ok(both.ok);
  assert.deepEqual(both.rows.map((r) => [r.error, r.record?.symbol]), Array(3).fill([null, "920932"]));
  assert.deepEqual(both.warnings, ["北交所换代码以前的成交，按现在的代码记，和换代码以后的算同一只股票。"]);
  // 券商自己把历史改成了新代码再导出的，同样认得出那天还是老代码
  const renamed = parseTradeCsv(`${head}2025-09-26,920932,科达自控,买入,1000,10`);
  assert.ok(renamed.ok && renamed.warnings?.some((w) => w.includes("北交所")));
  const others = parseTradeCsv(`${head}2025-10-09,920932,科达自控,买入,1000,10\n2025-01-06,600519,贵州茅台,买入,100,1500\n2025-01-06,920118,太湖远大,买入,100,20`);
  assert.ok(others.ok);
  assert.deepEqual([others.rows.map((r) => r.record?.symbol), others.warnings], [["920932", "600519", "920118"], undefined]);
});

test("界面：抽屉打开的是现在那只；持仓先后跟着认；旧辩论对得上；「当时代码」只在换代码以前的日子出现", async () => {
  const kept = new Map([["order", JSON.stringify(["831832", "600519", "920932", "430047"])]]);
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
  try {
    await withRenderer(async (r) => {
      const { useStockDrawer } = await r.load(`${F}/lib/stockDrawer.ts`);
      useStockDrawer.getState().open("831832", { name: "科达自控" });
      assert.equal(useStockDrawer.getState().current.symbol, "920932");
      useStockDrawer.getState().follow("430047");
      assert.equal(useStockDrawer.getState().current.symbol, "920047");

      const { useRowOrder } = await r.load(`${F}/hooks/useRowOrder.ts`);
      assert.equal(textOf(r.html(() => createElement("p", null, useRowOrder("order").order.join(" ")), {})), "920932 600519 920047");

      const { validateDebateJob } = await r.load(`${F}/pages/HistoricalDebate.tsx`);
      const job = { id: "A", key: "debate:831832" };
      assert.equal(validateDebateJob(job, "A", "920932"), job);
      assert.throws(() => validateDebateJob(job, "A", "600000"), /对不上/);

      const { CodeThen } = await r.load(`${F}/components/CodeThen.tsx`);
      const then = (code: string, day: string) => textOf(r.html(CodeThen, { code, day }));
      assert.deepEqual([then("920932", "2025-10-08"), then("920932", "2025-10-09"), then("920819", "2025-05-06"), then("600519", "2020-01-02")], ["当时代码 831832", "", "", ""]);
    });
  } finally {
    if (had) Object.defineProperty(globalThis, "localStorage", had); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
