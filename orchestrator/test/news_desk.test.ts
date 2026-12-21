import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { listViews } from "../src/views.ts";
import { registeredBackgroundServices } from "../src/background_services.ts";
import { buildDict, mergeInto, minutesToSeal, similarity, tagItem, type FlashItem } from "../src/finance/news/tag.ts";
import { decorate, poolMaxAge, pullStale, readArchive, type DeskItem, type Market } from "../src/finance/news/desk.ts";
import { pairThemes, prevWeekday, RECAP } from "../src/finance/news/review.ts";
import { buildPack, newsDigestAct, readDigests, verifyDigest, windowRange } from "../src/finance/news/digest.ts";
import { nextDelayMs } from "../src/finance/news/register.ts";
import type { ServiceContext } from "../src/service.ts";

const item = (over: Partial<FlashItem>): FlashItem => ({
  id: "cls:1", source: "财联社", also: [], time: "2026-12-04 14:05:00", title: "", content: "", url: "", important: false, src_themes: [], src_stocks: [], ...over,
});
const dict = buildDict({
  themes: ["量子科技", "固态电池", "电池", "算力租赁", "融资融券", "黄金"],
  stocks: [["sh603169", "兰石重装"], ["sz300750", "宁德时代"], ["sh600000", "浦发银行"], ["sz300059", "东方财富"], ["sh600123", "*ST某某"]],
});

test("消息台的视图和后台预取都已登记", () => {
  const ids = listViews().map((v) => v.id);
  for (const id of ["news_desk", "news_review", "news_digest"]) assert.ok(ids.includes(id), id);
  assert.ok(registeredBackgroundServices().includes("finance-news"));
});

test("打标按词典记住结果:同一条再打一遍结果不变,改了返回值不影响下一次;换了词典重新算", () => {
  const it = item({ title: "宁德时代固态电池量产", content: "", src_themes: [], src_stocks: [] });
  const a = tagItem(it, dict);
  a.themes.push({ name: "被改了", via: "正文" });
  a.stocks[0]!.name = "被改了";
  const b = tagItem({ ...it }, dict);
  assert.deepEqual(b, { themes: [{ name: "固态电池", via: "正文" }], stocks: [{ code: "300750", name: "宁德时代", via: "正文" }] });
  const other = buildDict({ themes: ["电池"], stocks: [] });
  assert.deepEqual(tagItem(it, other), { themes: [{ name: "电池", via: "正文" }], stocks: [] });
});

test("打标:长词优先、泛词不收、源站主题要同名才收,命中方式写在标签上", () => {
  const t = tagItem(item({ title: "固态电池量产提速 宁德时代回应", content: "融资融券余额…", src_themes: ["量子科技", "人工智能颠覆未来"], src_stocks: ["603169"] }), dict);
  assert.deepEqual(t.themes, [{ name: "量子科技", via: "源站" }, { name: "固态电池", via: "正文" }]);
  assert.deepEqual(t.stocks, [{ code: "603169", name: "兰石重装", via: "源站" }, { code: "300750", name: "宁德时代", via: "正文" }]);
});

test("打标:和来源同名的公司不按正文匹配;ST 前缀去掉后按全称匹配", () => {
  const t = tagItem(item({ title: "东方财富网讯 某某公告", content: "某某重组" }), dict);
  assert.deepEqual(t.stocks, []);
  assert.deepEqual(buildDict({ themes: [], stocks: [["sh600123", "*ST海越"]] }).names.get("海越"), undefined, "两个字的名字不按正文匹配");
  assert.equal(buildDict({ themes: [], stocks: [["sh600123", "*ST中华"]] }).codes.get("600123"), "*ST中华", "显示的名字留着 ST");
});

test("跨轮合并:同 id 更新;别的源 30 分钟内相似的并进早的那条", () => {
  const a = item({ id: "cls:1", title: "某公司签订算力服务合同 金额占上年营收35%" });
  const b = item({ id: "em:9", source: "东方财富", time: "2026-12-04 14:03:00", title: "某公司签订算力服务合同，金额占上年营收35%", important: true });
  const c = item({ id: "wscn:3", source: "华尔街见闻", time: "2026-12-04 15:00:00", title: "某公司签订算力服务合同，金额占上年营收35%" });
  const merged = mergeInto([a], [b, c]);
  assert.equal(merged.length, 2);
  const m = merged.find((x) => x.id === "cls:1")!;
  assert.deepEqual(m.also, ["东方财富"]);
  assert.equal(m.time, "2026-12-04 14:03:00");
  assert.equal(m.important, true);
  assert.ok(similarity("财联社12月4日电，央行开展逆回购", "央行开展逆回购") > 0.9);
});

test("消息后几分钟封板:封板在前或格式不对返回 null", () => {
  assert.equal(minutesToSeal("2026-12-04 09:40:00", "09:46:10"), 6);
  assert.equal(minutesToSeal("2026-12-04 09:40:00", "093000"), null);
  assert.equal(minutesToSeal("2026-12-04 09:40:00", null), null);
});

const market = (): Market => ({
  pool: new Map([["603169", { symbol: "603169", name: "兰石重装", industry: "机械", boards: 1, first_seal: "14:11:00" }],
    ["600000", { symbol: "600000", name: "浦发银行", industry: "银行", boards: 2, first_seal: "09:31:00" }]]),
  reasons: new Map([["603169", ["量子科技"]], ["600000", ["量子科技", "金融"]]]),
  quotes: new Map([["300750", { symbol: "sz300750", name: "宁德时代", pct: 3.2 } as never]]),
  hot: [{ name: "量子科技", limit_up: 2 }, { name: "金融", limit_up: 1 }],
  notes: [],
});

test("盘面反应:涨停、首封时间、消息后几分钟封板、此刻涨跌都由程序配上", () => {
  const [d] = decorate([item({ title: "量子科技概念股掀涨停潮 兰石重装 宁德时代", src_stocks: [] })], dict, market());
  assert.deepEqual(d!.themes, [{ name: "量子科技", via: "正文", limit_up: 2 }]);
  const lan = d!.stocks.find((s) => s.code === "603169")!;
  assert.equal(lan.limit_up, true);
  assert.equal(lan.seal_after_min, 6);
  const ning = d!.stocks.find((s) => s.code === "300750")!;
  assert.equal(ning.pct, 3.2);
  assert.equal(ning.limit_up, false);
});

test("收盘配对:按题材标签或点名题材里的涨停股配;配不上的题材 news 为空,不编", () => {
  const m = market();
  const items: DeskItem[] = decorate([
    item({ id: "a", time: "2026-12-04 09:20:00", title: "浦发银行公告" }),
    item({ id: "b", time: "2026-12-04 08:00:00", title: "量子科技迎来重磅政策" }),
  ], dict, m);
  const [q, f] = pairThemes(items, m, "2026-12-04");
  assert.equal(q!.name, "量子科技");
  assert.deepEqual(q!.news.map((n) => [n.id, n.via]), [["b", "题材"], ["a", "个股"]]);
  assert.equal(q!.first_seal, "09:31:00");
  assert.equal(q!.lead_min, 91);
  assert.equal(f!.name, "金融");
  assert.deepEqual(f!.news.map((n) => n.id), ["a"]);
  assert.deepEqual(pairThemes([], m, "2026-12-04").map((t) => t.news.length), [0, 0]);
});

test("收盘配对:收评、早报这类盘面回顾不算对应消息;一条点名超过 3 只票的不按个股配", () => {
  const m = market();
  const items: DeskItem[] = decorate([
    item({ id: "r", time: "2026-12-04 08:00:00", title: "午间收评：量子科技走强，浦发银行涨停" }),
    item({ id: "w", time: "2026-12-04 08:10:00", title: "浦发银行、宁德时代、兰石重装、东方财富成交居前", src_stocks: ["600000", "300750", "603169", "300059"] }),
  ], dict, m);
  const [q, f] = pairThemes(items, m, "2026-12-04");
  assert.deepEqual(q!.news, []);
  assert.deepEqual(f!.news, []);
  assert.ok(RECAP.test("财联社早报") && !RECAP.test("量子科技迎来重磅政策"));
});

test("快讯取数:最近一轮超过 90 秒才补取;涨停池缓存盘中 1 分钟、收盘后只认 15:30 以后取的", () => {
  const now = Date.parse("2026-12-04T03:00:00Z");
  assert.equal(pullStale(null, now), true);
  assert.equal(pullStale({ at: new Date(now - 30_000).toISOString() }, now), false);
  assert.equal(pullStale({ at: new Date(now - 120_000).toISOString() }, now), true);
  assert.equal(pullStale({ at: "坏时间" }, now), true);
  assert.equal(poolMaxAge("2026-12-04", { day: "2026-12-04", hm: "10:00" }), 60_000);
  assert.equal(poolMaxAge("2026-12-04", { day: "2026-12-04", hm: "23:30" }), 8 * 3600_000);
  assert.equal(poolMaxAge("2026-12-03", { day: "2026-12-04", hm: "10:00" }), 24 * 3600_000);
});

test("窗口:上一个工作日 15:00 起;周一往回找到周五", () => {
  assert.equal(prevWeekday("2026-12-07"), "2026-12-04");
  assert.deepEqual(windowRange("2026-12-07", "pre", "x"), { from: "2026-12-04 15:00:00", to: "2026-12-07 09:30:00" });
});

test("消息解读核对:无引用、编号不存在、数字找不到、推荐类说法都不收", () => {
  const pack = buildPack(decorate([
    item({ id: "a", time: "2026-12-04 09:20:00", title: "某公司签订算力服务合同 金额占上年营收35%", important: true }),
    item({ id: "b", time: "2026-12-04 10:00:00", title: "央行开展2000亿元逆回购操作" }),
  ], dict, market()));
  assert.deepEqual(pack.map((p) => p.n), [1, 2]);
  assert.match(pack[0]!.text, /^\[消息:1\] 12-04 09:20 财联社｜/);
  const ok = verifyDigest("- 算力服务合同金额占上年营收35% [消息:1]\n- 央行开展2000亿元逆回购 [消息:2]", pack);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.bullets.map((b) => b.cites), [[1], [2]]);
  const bad = verifyDigest("- 没有引用的话\n- 央行逆回购 [消息:9]\n- 央行开展3000亿元逆回购 [消息:2]\n- 算力合同利好相关公司 [消息:1]\n不是要点", pack);
  assert.equal(bad.errors.length, 5);
  assert.match(bad.errors.join("\n"), /没有标引用编号/);
  assert.match(bad.errors.join("\n"), /不存在的编号 9/);
  assert.match(bad.errors.join("\n"), /3000/);
  assert.match(bad.errors.join("\n"), /利好/);
});

test("消息解读:第一稿不过把问题交回重写;第二稿通过才存成新版本", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "news-digest-"));
  const ctx = { dataRoot: dir, repoRoot: path.resolve("..") } as unknown as ServiceContext;
  const day = "2026-12-04";
  fs.mkdirSync(path.join(dir, "news"), { recursive: true });
  fs.writeFileSync(path.join(dir, "news", `flash-${day}.json`), JSON.stringify({ schema: 1, day, updated_at: "", items: [item({ id: "a", time: `${day} 10:00:00`, title: "央行开展2000亿元逆回购操作" })] }));
  assert.equal(readArchive(ctx, day).length, 1);
  const seen: string[] = [];
  const replies = ["- 央行开展3000亿元逆回购 [消息:1]", "- 央行开展2000亿元逆回购 [消息:1]"];
  const fakeTurn = (() => ({ fingerprint: "f", brain: "测试", turn: async (msg: string) => { seen.push(msg); return replies.shift()!; } })) as never;
  // 涨停池等取数在测试里取不到:marketOf 吞掉错误,标签照常
  const v = await newsDigestAct({ ...ctx, python: "/nonexistent" } as never, { action: "start", day, window: "session" }, new AbortController().signal, fakeTurn);
  assert.equal(v.attempts, 2);
  assert.match(seen[1]!, /上一稿没通过核对/);
  assert.deepEqual((await readDigests(ctx, day)).map((x) => x.id), [v.id]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("后台预取节奏:交易时段 08:30 起每分钟,其余每 10 分钟", () => {
  assert.equal(nextDelayMs(new Date("2026-12-04T02:00:00Z")), 60_000);
  assert.equal(nextDelayMs(new Date("2026-12-04T00:00:00Z")), 600_000);
  assert.equal(nextDelayMs(new Date("2026-12-05T02:00:00Z")), 600_000);
});

test("多轮重复报道只计一次，修订前正文和采集时刻分开留存",()=>{
 const a=item({id:"a",title:"公开材料中的进度更新至百分之五十"});
 const b={...a,id:"b",source:"另一公开来源"};
 const merged=mergeInto([], [a,b],"2026-12-04T06:00:00Z");
 const again=mergeInto(merged,[b],"2026-12-04T06:01:00Z");
 assert.equal(again.length,1);
 const edited=mergeInto(again,[{...a,title:"公开材料中的进度更新至百分之六十"}],"2026-12-04T06:02:00Z")[0]!;
 assert.equal(edited.revision_count,1);
 assert.equal(edited.previous?.title,a.title);
 assert.equal(edited.captured_at,"2026-12-04T06:00:00Z");
 assert.notEqual(edited.revised_at,edited.captured_at);
 assert.equal(merged[0]?.revision_count,undefined);
});
