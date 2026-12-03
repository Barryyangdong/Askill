import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mentorDeedImage, mentorDeeds, mentorDeedsMonth, postExcerpt } from "../src/finance/mentor_trades.ts";
import { mentorRoute } from "../src/finance/mentors.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SHA = "a".repeat(64);
const jsonl = (rows: object[]) => rows.map(r => JSON.stringify(r)).join("\n") + "\n";

function setup(t: test.TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-trades-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const dir = path.join(dataRoot, "mentor-data", "tuixue");
  fs.mkdirSync(dir, { recursive: true });
  const deal = { date: "2017-03-01", time: "09:31:02", code: "603960", name_that_day: "克来机电", side: "buy", price: 30.1, qty: 1000, amount: 30100, source: "deal-image", image_sha: SHA, verify: "A", business: "stock", checks: { notes: [] } };
  fs.writeFileSync(path.join(dir, "trades.jsonl"), jsonl([
    deal,
    { ...deal, image_sha: "b".repeat(64) }, // 同一笔在另一张图里又出现一次
    { ...deal, date: "2017-03-02", time: null, side: "sell", price: null, amount: null, source: "inferred-from-positions", image_sha: null, verify: "C", checks: { note: "两张快照之间的净变化" } },
    { ...deal, date: "2017-12-20", verify: "B" },
    { date: "坏日期", verify: "A" },
  ]));
  fs.writeFileSync(path.join(dir, "positions.jsonl"), jsonl([
    { date: "2017-03-01", code: "603960", name_that_day: "克来机电", qty: 600, image_sha: SHA },
    { date: "2017-03-01", code: "603960", name_that_day: "克来机电", qty: 1000, image_sha: SHA },
    { date: "2017-03-02", code: "603960", name_that_day: "克来机电", qty: 0 },
  ]));
  fs.writeFileSync(path.join(dir, "posts.jsonl"), jsonl([
    { published_at: "2017-03-01T15:10", topic_title: "实盘", text: "今天买了克来机电［图片］[quote]别人的话[/quote]", source_url: "https://m.tgb.cn/a/x", body_status: "full" },
    { published_at: "2017-03-01T20:00", topic_title: "实盘", text: "", body_status: "full" },
  ]));
  fs.writeFileSync(path.join(dir, "images.jsonl"), jsonl([{ sha: SHA, file: "pics/one.png" }, { sha: "c".repeat(64), file: "../../etc/passwd.png" }]));
  fs.mkdirSync(path.join(dataRoot, "mentor-raw", "all", "collection", "pics"), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "mentor-raw", "all", "collection", "pics", "one.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { repoRoot, dataRoot, node: process.execPath, python: "python" };
}

test("总览：按级别和来源计数，重复出现的同一笔只算一次，按月给出密度", t => {
  const ctx = setup(t);
  const view = mentorDeeds(ctx, "tuixue");
  assert.ok(view.available);
  assert.deepEqual(view.totals, { trades: 3, deal: 2, inferred: 1, byLevel: { A: 1, B: 1, C: 1 }, dealDays: 2, snapshotDays: 2, postDays: 1 });
  assert.deepEqual(view.months.map(m => [m.month, m.deal, m.inferred]), [["2017-03", 1, 1], ["2017-12", 1, 0]]);
  assert.equal(view.focus, "2017-12", "成交一样多时取较晚的月");
  assert.ok(view.holdoutFrom && view.trainTo, "边界取自人格档案");
  assert.deepEqual(mentorDeeds(ctx, "tgb-0"), { available: false });
});

test("某月：逐日的成交、去重后的持仓和当天发言；清仓的不算持仓，留出期单独标出", t => {
  const ctx = setup(t);
  const march = mentorDeedsMonth(ctx, "tuixue", "2017-03");
  assert.ok(march.available);
  const [d1, d2] = march.days;
  assert.equal(d1!.trades[0]!.time, "09:31:02");
  assert.equal(d1!.trades.length, 1);
  assert.deepEqual(d1!.holdings, [{ code: "603960", name: "克来机电", qty: 1000, image: SHA }]);
  assert.deepEqual(d1!.posts.map(p => p.text), ["今天买了克来机电"]);
  assert.equal(d2!.trades[0]!.source, "inferred");
  assert.equal(d2!.trades[0]!.note, "两张快照之间的净变化");
  assert.deepEqual(d2!.holdings, [], "有截图、收盘空仓");
  assert.equal(mentorDeedsMonth(ctx, "tuixue", "2017-12").available && (mentorDeedsMonth(ctx, "tuixue", "2017-12") as { days: { holdings: unknown }[] }).days[0]!.holdings, null, "没有截图");
  const dec = mentorDeedsMonth(ctx, "tuixue", "2017-12");
  assert.ok(dec.available && dec.days[0]!.holdout);
  assert.throws(() => mentorDeedsMonth(ctx, "tuixue", "2017-13"), /月份格式/);
});

test("原图只给登记过的、留在用户数据区里的文件", t => {
  const ctx = setup(t);
  assert.deepEqual(mentorDeedImage(ctx, "tuixue", SHA), { mime: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") });
  assert.throws(() => mentorDeedImage(ctx, "tuixue", "d".repeat(64)), /没有这张图/);
  assert.throws(() => mentorDeedImage(ctx, "tuixue", "c".repeat(64)), /不在这台电脑上/);
  assert.throws(() => mentorDeedImage(ctx, "tuixue", "../x"), /图片编号/);
});

test("路由：/mentors/<id>/deeds、/deeds/<月>、/deeds/image/<sha>，只读", async t => {
  const ctx = setup(t);
  const call = (method: string, parts: string[]) => mentorRoute(ctx, method, parts, async () => ({}));
  assert.equal((await call("GET", ["tuixue", "deeds"]) as { totals: { trades: number } }).totals.trades, 3);
  assert.equal((await call("GET", ["tuixue", "deeds", "2017-03"]) as { days: unknown[] }).days.length, 2);
  assert.equal((await call("GET", ["tuixue", "deeds", "image", SHA]) as { mime: string }).mime, "image/png");
  await assert.rejects(call("POST", ["tuixue", "deeds"]), /只读/);
  await assert.rejects(call("GET", ["tuixue", "ledger", "x"]), /无效的人物路径/);
});

test("帖子摘录去掉引用和图片占位，过长截断", () => {
  assert.equal(postExcerpt("a［图片］b [quote]x[/quote] c"), "ab c");
  assert.equal(postExcerpt("一".repeat(200), 10), "一".repeat(10) + "…");
});

test("本机没有原料时读随仓库公开的精简表：成交、持仓和发言摘录照常，原图如实说只在资料包里", t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-trades-public-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const ctx = { repoRoot, dataRoot, node: process.execPath, python: "python" };
  const view = mentorDeeds(ctx, "tuixue");
  assert.ok(view.available, "仓库里有 tuixue 的公开表");
  assert.equal(view.rawImages, false);
  assert.ok(view.totals.trades > 0 && view.totals.snapshotDays > 0);
  const month = mentorDeedsMonth(ctx, "tuixue", view.focus!);
  assert.ok(month.available && month.days.length > 0);
  const day = month.days.find(d => d.posts.length);
  if (day) assert.ok(day.posts.every(p => p.url?.startsWith("https://") && p.text.length <= 161));
  assert.ok(month.days.every(d => d.trades.every(tr => tr.image === null)), "公开表不带图片编号");
  assert.throws(() => mentorDeedImage(ctx, "tuixue", SHA), /只在资料包里/);

  const local = setup(t);
  assert.equal((mentorDeeds(local, "tuixue") as { rawImages?: boolean }).rawImages, true, "本机有原料就用本机的");
});

test("公开表里没有成交时间的几笔各算各的，不被当成重复并掉", t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-trades-public-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-trades-repo-"));
  t.after(() => fs.rmSync(fakeRepo, { recursive: true, force: true }));
  const dir = path.join(fakeRepo, "knowledge", "mentors", "deeds", "tgb-1");
  fs.mkdirSync(dir, { recursive: true });
  const row = { date: "2018-01-02", code: "600000", name_that_day: "浦发银行", side: "buy", price: 12, qty: 100, source: "deal-image", verify: "B" };
  fs.writeFileSync(path.join(dir, "trades.jsonl"), jsonl([row, row]));
  const view = mentorDeeds({ repoRoot: fakeRepo, dataRoot, node: process.execPath, python: "python" }, "tgb-1");
  assert.ok(view.available);
  assert.equal(view.totals.trades, 2);
});
