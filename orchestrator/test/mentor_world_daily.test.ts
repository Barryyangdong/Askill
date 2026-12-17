import assert from "node:assert/strict";
import test from "node:test";
import { commonWatch, roster } from "../src/finance/mentor_daily.ts";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";
import { journalEntry, repoRoot } from "./helpers/mentor_world.ts";

const day = "2026-12-16";
const hot = roster(repoRoot).filter(p => p.card.tier === "hot").map(p => p.id);
const all = roster(repoRoot).map(p => p.id);

test("名单：全部档案人物，当红的在前", () => {
  assert.ok(hot.length >= 1 && hot.length < all.length);
  assert.deepEqual(all.slice(0, hot.length), hot);
});

test("本机没有后台能用的模型：不登记午间、收盘两趟自动看盘，看盘看票都由用户点了才写", () => {
  assert.equal(FINANCE_SCHEDULE.jobs.some(j => j.id.startsWith("mentor_")), false);
});

test("大家都在盯的票：点名的人多的在前，一样多时当红的点的在前", () => {
  const p = (id: string) => readMentorPersona(repoRoot, id)!;
  const e = (id: string, stocks: Record<string, string>) => ({ persona: p(id), entry: journalEntry(p(id), day, {
    reading: { ...journalEntry(p(id), day).reading, watch: Object.keys(stocks).map(stock => ({ stock, modeId: "x", why: "x", need: "x", drop: "x" })) },
    watchCodes: stocks,
  }) });
  const classic = all.filter(id => !hot.includes(id));
  const rows = commonWatch([
    e(classic[0]!, { "甲 600001": "600001", "乙": "600002" }),
    e(classic[1]!, { "乙": "600002", "没有代码": "" }),
    e(hot[0]!, { "丙": "600003" }),
    e(classic[2]!, { "丁": "600004" }),
  ]);
  assert.deepEqual(rows.map(r => r.symbol), ["600002", "600003", "600001", "600004"]);
  assert.equal(rows[2]!.name, "甲", "名字去掉后面的代码");
});
