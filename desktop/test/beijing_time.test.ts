import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 🔴 在日本时区下跑：页面上的时间必须照样是北京时间
process.env.TZ = "Asia/Tokyo";
const { beijingText, beijingToday, sameBeijingDay, beijingParts } = await import("../src/core/lib/beijingTime.ts");
const { formatInboxTime } = await import("../src/verticals/finance/lib/notify.ts");

test("时间一律按北京时间写，不跟电脑时区（电脑在日本时区也一样）", () => {
  const at = "2026-12-04T07:40:05Z"; // 北京 15:40:05，东京 16:40:05
  assert.equal(new Date(at).getHours(), 16, "测试确实跑在日本时区");
  assert.equal(beijingText(at), "2026-12-04 15:40:05");
  assert.equal(beijingText(at, "datetime"), "2026-12-04 15:40");
  assert.equal(beijingText(at, "date"), "2026-12-04");
  assert.equal(beijingText(at, "md-time"), "12-04 15:40");
  assert.equal(beijingText(at, "md"), "12-04");
  assert.equal(beijingText(at, "time"), "15:40");
  assert.equal(beijingText(at, "time-sec"), "15:40:05");
  assert.equal(beijingText(Date.parse(at), "time"), "15:40");
  assert.equal(beijingText("不是时间"), "");
  assert.equal(beijingText(null, "time", "—"), "—");
  // 北京 23:30 = 东京次日 00:30：日子按北京算
  assert.equal(beijingToday(new Date("2026-12-04T15:30:00Z")), "2026-12-04");
  assert.equal(beijingParts("2026-12-04T16:00:00Z")?.day, "05");
  assert.ok(sameBeijingDay("2026-12-04T01:00:00Z", "2026-12-04T15:59:00Z"));
  assert.ok(!sameBeijingDay("2026-12-04T15:59:00Z", "2026-12-04T16:00:00Z"));
});

test("收件箱时间：同一天写时分，跨天写月日时分，都是北京时间", () => {
  const now = new Date("2026-12-04T09:00:00Z");
  assert.equal(formatInboxTime("2026-12-04T01:05:00Z", now), "09:05");
  assert.equal(formatInboxTime("2026-12-03T07:40:00Z", now), "12-03 15:40");
  assert.equal(formatInboxTime("坏时间", now), "");
});

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
function* files(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/\.(ts|tsx)$/.test(e.name)) yield p;
  }
}

test("绝不能出现：按本机时区格式化日期（toLocaleTimeString / toLocaleDateString、对日期调 toLocaleString、getHours 这类）", () => {
  const bad: string[] = [];
  const rules: [RegExp, string][] = [
    [/\.toLocale(Time|Date)String\(/, "toLocaleTimeString / toLocaleDateString"],
    [/new Date\([^()]*(\([^()]*\))?[^()]*\)\.toLocaleString\(/, "new Date(...).toLocaleString"],
    [/\b(d|t|date|now|latest|at|time|when)\.toLocaleString\(/, "日期变量.toLocaleString"],
    [/\.get(Hours|Minutes|Seconds|Date|Day|Month|FullYear)\(\)/, "本机时区的 getHours 等"],
    [/\.toDateString\(\)/, "toDateString"],
  ];
  for (const f of files(SRC)) {
    if (f.endsWith(path.join("core", "lib", "beijingTime.ts"))) continue;
    fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      for (const [re, what] of rules) if (re.test(line)) bad.push(`${path.relative(SRC, f)}:${i + 1} ${what}`);
    });
  }
  assert.deepEqual(bad, [], "改用 core/lib/beijingTime.ts 的 beijingText");
});
