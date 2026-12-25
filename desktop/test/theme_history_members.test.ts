import { test } from "node:test";
import { strict as assert } from "node:assert";
import { reduceThemeHistory } from "../src/verticals/finance/shortline/themeHistoryMembers.ts";
import type { LineDay } from "../../orchestrator/src/finance/shortline/theme_lines.ts";

const day = (date: string, stocks: [string, string[], number?][], over: Partial<LineDay> = {}): LineDay => ({ date, available: true, unknown: 0, total: stocks.length,
  stocks: stocks.map(([code, tags, boards = 1]) => ({ code, name: `股${code}`, boards, first: null, tags })), ...over });

test("历史活跃股：整条线的标签都算，按代码合并，最近涨停的在前", () => {
  const result = reduceThemeHistory(["机器人", "人形机器人"], [
    day("2026-12-21", [["600000", ["机器人"]], ["000001", ["人形机器人"], 2]]),
    day("2026-12-22", [["600000", ["人形机器人", "机器人"], 2], ["600001", ["机器人零部件"]]]),
    day("2026-12-23", [["600000", ["机器人"], 3]]),
  ]);
  assert.deepEqual(result.members, [
    { code: "600000", name: "股600000", lastHit: "2026-12-23", hitDays: 3, maxBoards: 3 },
    { code: "000001", name: "股000001", lastHit: "2026-12-21", hitDays: 1, maxBoards: 2 },
  ]);
  assert.deepEqual(result.availableDays, ["2026-12-23", "2026-12-22", "2026-12-21"]);
  assert.deepEqual(result.missingDays, []);
});

test("没取到的日子、有涨停股缺原因的日子都写成有缺口", () => {
  const result = reduceThemeHistory(["机器人"], [day("2026-12-22", [], { available: false }), day("2026-12-23", [["600000", ["机器人"]]], { unknown: 1 })]);
  assert.deepEqual(result.missingDays, ["2026-12-23", "2026-12-22"]);
  assert.deepEqual(result.availableDays, ["2026-12-23"]);
  assert.equal(result.members.length, 1);
});
