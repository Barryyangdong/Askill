import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { listViews } from "../src/views.ts";
import { registeredBackgroundServices } from "../src/background_services.ts";
import { buildDict, mergeInto, minutesToSeal, sameReport, similarity, tagItem, type FlashItem } from "../src/finance/news/tag.ts";
import { decorate, dictCount, dictOf, marketThemes, newsDesk, poolMaxAge, pullStale, readArchive, resetDeskState, type DeskItem, type Market } from "../src/finance/news/desk.ts";
import { afterTheFact, newsReview, pairThemes, prevTradingDay, RECAP } from "../src/finance/news/review.ts";
import { buildPack, newsDigestAct, readDigests, verifyDigest, windowRange } from "../src/finance/news/digest.ts";
import { nextDelayMs } from "../src/finance/news/register.ts";
import { resetHand } from "../src/finance/hand_fetch.ts";
import { resetBehind } from "../src/finance/shortline/behind.ts";
import { resetIndexDays } from "../src/finance/shortline/index_days.ts";
import { resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { linesOf } from "../src/finance/shortline/theme_line_day.ts";
import type { LadderView } from "../src/finance/shortline/theme_lines.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import type { ServiceContext } from "../src/service.ts";
import { servingStale } from "../src/snapshot.ts";
import { fakeUpstream, until } from "./helpers/fake_upstream.ts";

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

test("并过的稿子按编号认:先发的那条滑出取数窗口后,另一家的单独回来也不再出现第二遍", () => {
  const cls = item({ id: "cls:1", title: "国务院国资委：积极扩大有效投资", content: "财联社12月4日电，国务院国资委表示，积极扩大有效投资。", also: ["东方财富"], related: [{ id: "em:9", source: "东方财富", url: "u9", time: "2026-12-04 14:05:00" }] });
  const back = item({ id: "em:9", source: "东方财富", title: "国务院国资委：积极扩大有效投资 加大力度", content: "【国务院国资委：积极扩大有效投资】国务院国资委党委召开扩大会议。" });
  const first = mergeInto([], [cls], "2026-12-04T06:06:00Z");
  assert.deepEqual(mergeInto(first, [back], "2026-12-04T08:10:00Z").map((x) => x.id), ["cls:1"]);
  // 别家先到、并好的那条后到:按编号并进先到的,「另有」里不写它自己
  const late = mergeInto(mergeInto([], [back], "2026-12-04T06:05:00Z"), [cls], "2026-12-04T06:06:00Z");
  assert.deepEqual(late.map((x) => [x.id, x.also, x.related?.map((v) => v.id)]), [["em:9", ["财联社"], ["cls:1"]]]);
});

test("两家是不是同一篇:标题一样就算;只换了公司和数字的套话稿不算", () => {
  const a = { title: "生态环境部：要加强一般工业固体废物污染防治监管", content: "财联社12月24日电，生态环境部部长主持召开会议，审议有关文件。" };
  assert.ok(sameReport(a, { title: "生态环境部：要加强一般工业固体废物污染防治监管", content: "【生态环境部：要加强一般工业固体废物污染防治监管】据生态环境部消息，12月24日，部务会议在京召开。" }));
  // 太短的标题是栏目名,不凭它认
  assert.ok(!sameReport({ title: "午间公告", content: "【午间公告】甲股份拟回购不超过一亿元" }, { title: "午间公告", content: "【午间公告】乙科技中标智算中心项目" }));
  const stake = (who: string, from: string, to: string) => ({ title: `贝莱德在${who}H股的持股比例于12月18日从${from}%升至${to}%`, content: `贝莱德在${who}H股的持股比例于12月18日从${from}%升至${to}%。` });
  assert.ok(!sameReport(stake("中金公司", "5.84", "6.23"), stake("宁德时代", "5.95", "6.09")));
  assert.ok(sameReport(stake("中金公司", "5.84", "6.23"), { title: "香港交易所信息显示，贝莱德在中金公司H股的持股比例于12月18日从5.84%升至6.23%", content: "" }));
});

test("正文换成另一家更长的那份不算改稿;同一家改了字才算", () => {
  const own = item({ id: "cls:1", title: "美股AI云服务公司转涨，IREN涨超7%", content: "财联社12月24日电，美股AI云服务公司转涨，IREN涨超7%。" });
  const longer = { ...own, also: ["东方财富"], content: "【美股AI云服务公司转涨】美股AI云服务公司转涨，IREN涨超7%，甲骨文涨超1%。", content_from: "东方财富" };
  const one = mergeInto([own], [longer], "2026-12-04T06:06:00Z")[0]!;
  assert.deepEqual([one.revision_count, one.content, one.content_from], [undefined, longer.content, "东方财富"]);
  // 另一家滑出窗口,只剩自己那份短的:正文留长的,也不算改稿
  const back = mergeInto([one], [own], "2026-12-04T08:06:00Z")[0]!;
  assert.deepEqual([back.revision_count, back.content, back.content_from], [undefined, longer.content, "东方财富"]);
  // 同一家的正文真改了
  const edited = mergeInto([own], [{ ...own, content: "财联社12月24日电，美股AI云服务公司转涨，IREN涨超8%。" }], "2026-12-04T06:06:00Z")[0]!;
  assert.deepEqual([edited.revision_count, edited.previous?.content], [1, own.content]);
});

test("消息后几分钟封板:封板在前或格式不对返回 null", () => {
  assert.equal(minutesToSeal("2026-12-04 09:40:00", "09:46:10"), 6);
  assert.equal(minutesToSeal("2026-12-04 09:40:00", "093000"), null);
  assert.equal(minutesToSeal("2026-12-04 09:40:00", null), null);
});

const market = (): Market => ({
  pool: new Map([["603169", { symbol: "603169", name: "兰石重装", industry: "机械", boards: 1, first_seal: "14:11:00" }],
    ["600000", { symbol: "600000", name: "浦发银行", industry: "银行", boards: 2, first_seal: "09:31:00" }]]),
  themes: new Map([["量子科技", { limit_up: 2, first_seal: "09:31:00", codes: ["600000", "603169"] }], ["金融", { limit_up: 1, first_seal: "09:31:00", codes: ["600000"] }]]),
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

test("收盘配对:同一条发了两三遍的只留最早那条,差标点、语序、一两个字的也算;不同的消息照留,一个题材最多 5 条", () => {
  const m = market();
  const news = (rows: [string, string][]) => pairThemes(decorate(rows.map(([hm, title], i) => item({ id: `n${i}`, time: `2026-12-04 ${hm}:00`, title })), dict, m), m, "2026-12-04")[0]!.news.map((n) => n.id);
  assert.deepEqual(news([
    ["07:10", "量子科技国家级数据中心启动筹建"], ["07:10", "量子科技国家级数据中心启动筹建"], ["07:30", "量子科技国家级数据中心启动建设"],
    ["08:00", "某报告：2028年全球量子科技设备销售额预计将达2790亿美元"], ["08:02", "某报告：预计2028年全球量子科技设备销售额将达2790亿美元"],
    ["08:10", "某公司进军量子科技市场，签订最高300万美元的协议。"], ["08:11", "某公司进军量子科技市场 签订最高300万美元的协议"],
    ["08:20", "量子科技迎来重磅政策"], ["08:30", "某地支持民间资本布局量子科技"], ["08:40", "某大学发布量子科技新成果"],
  ]), ["n0", "n3", "n5", "n7", "n8"]);
  assert.deepEqual(news([
    ["08:00", "甲公司中标量子科技项目"], ["08:01", "乙公司中标量子科技项目"], ["08:02", "中国某寿：前11月量子科技投入保费收入合计增长"], ["08:03", "中国某保：前11月量子科技投入保费收入合计增长"], ["08:04", "量子科技"],
  ]), ["n0", "n1", "n2", "n3", "n4"], "说的不是同一家,格式再像也不并;标题很短的不误并");
});

test("收盘配对:前一晚、周末的消息也算提前多久;首封之后的、首封时间没取到的不算", () => {
  const m = market();
  const lead = (time: string, over = m) => pairThemes(decorate([item({ time, title: "量子科技迎来重磅政策" })], dict, over), over, "2026-12-07")[0]!.lead_min;
  assert.equal(lead("2026-12-06 23:11:00"), 10 * 60 + 20, "前一晚 23:11 → 当天 09:31");
  assert.equal(lead("2026-12-04 15:31:00"), (2 * 24 + 18) * 60, "周五收盘后 → 周一开盘");
  assert.equal(lead("2026-12-07 09:31:00"), 0);
  assert.equal(lead("2026-12-07 10:00:00"), null, "在首封之后");
  const noSeal = market();
  noSeal.themes.get("量子科技")!.first_seal = null;
  assert.equal(lead("2026-12-06 23:11:00", noSeal), null);
});

test("收盘配对的窗口:按交易日历往前找上一个交易日,长假不按工作日切;日历没取到、没列到的按年度休市安排数", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "va-news-window-"));
  t.after(() => { resetCalendarCache(); fs.rmSync(root, { recursive: true, force: true }); });
  const ctx = { dataRoot: root, repoRoot: root, python: "/nonexistent-python" } as unknown as ServiceContext;
  const signal = AbortSignal.timeout(20_000), now = new Date();
  assert.deepEqual(await prevTradingDay(ctx, "2026-10-09", signal, now), { prev: "2026-10-08", known: true });
  assert.deepEqual(await prevTradingDay(ctx, "2027-01-04", signal, now), { prev: "2026-12-31", known: true }, "元旦是周五,不能当成上一个交易日");
  assert.deepEqual(await prevTradingDay(ctx, "2028-01-04", signal, now), { prev: "2028-01-03", known: false }, "那一年的安排还没公布:按工作日估,写明");
  const guessed = await newsReview(ctx, { date: "2026-10-08" }, signal);
  assert.equal(guessed.window.from, "2026-09-30 15:00:00");
  assert.ok(!guessed.notes.some((n) => n.includes("交易日历")), guessed.notes.join("|"));
  rememberCalendar(root, clockOf(now).day, { is_today_trading_day: true } as never, ["2026-09-29", "2026-09-30", "2026-10-08", "2026-10-09"]);
  assert.deepEqual(await prevTradingDay(ctx, "2026-10-08", signal, now), { prev: "2026-09-30", known: true });
  assert.deepEqual(await prevTradingDay(ctx, "2026-09-01", signal, now), { prev: "2026-08-31", known: true }, "日历没列到的更早日子");
  fs.mkdirSync(path.join(root, "news"), { recursive: true });
  fs.writeFileSync(path.join(root, "news", "flash-2026-09-30.json"), JSON.stringify({ schema: 1, day: "2026-09-30", updated_at: "", items: [item({ id: "x", time: "2026-09-30 18:00:00", title: "量子科技迎来重磅政策" })] }));
  const r = await newsReview(ctx, { date: "2026-10-08" }, signal);
  assert.equal(r.window.from, "2026-09-30 15:00:00");
  assert.equal(r.coverage_from, "2026-09-30 18:00:00", "放假前收盘后的快讯在窗口里");
  assert.ok(!r.notes.some((n) => n.includes("交易日历") || n.includes("更早的消息")), r.notes.join("|"));
});

/** 一天的连板天梯:代码、首封、涨停原因标签 */
const ladder = (rows: [string, string, string][]): LadderView => ({ available: true, reason_available: true, reason_missing: [], prev_available: true, total_limit_up: rows.length,
  levels: [{ boards: 1, stocks: rows.map(([code, first_seal, tags]) => ({ code, name: `票${code}`, boards: 1, first_seal, tags: tags.split("+") })), fell: [] }] });
const ROBOTS: [string, string, string][] = [["600376", "09:25:00", "人形机器人"], ["002514", "09:26:00", "人形机器人+股权收购"], ["600001", "09:40:00", "机器人零部件"], ["600002", "10:00:00", "股权收购"], ["600003", "10:10:00", "算力租赁"]];
const robots = () => { const got = linesOf(["2026-12-16", "2026-12-17"], [ladder([["600001", "09:30:00", "机器人概念"]]), ladder(ROBOTS)]); assert.ok(!("why" in got)); return got; };

test("题材只数和题材页同一份题材线:线名说整条线,并进来的写法说自己那几只;公司自己的事不进热门", () => {
  const got = marketThemes(robots());
  assert.deepEqual(got.hot, [{ name: "机器人", limit_up: 3 }, { name: "算力租赁", limit_up: 1 }]);
  assert.deepEqual(got.themes.get("机器人"), { limit_up: 3, first_seal: "09:25:00", codes: ["600376", "002514", "600001"] });
  assert.deepEqual(got.themes.get("人形机器人"), { limit_up: 2, first_seal: "09:25:00", codes: ["600376", "002514"] });
  assert.deepEqual(["人形机器人", "机器人", "机器人概念", "没见过"].map(got.lineOf), ["机器人", "机器人", "机器人", "没见过"]);
});

test("消息和盘面对上:说「人形机器人」的算在「机器人」这条线里,引的是正文里那个词;收购不带别家的涨停只数", () => {
  const m: Market = { ...market(), ...marketThemes(robots()) };
  const words = buildDict({ themes: [...m.themes.keys()], stocks: [] });
  const items = decorate([
    item({ id: "a", time: "2026-12-17 08:50:00", title: "多部门开会部署明年工作", content: "会议谈到产业升级。其中提到人形机器人量产。" }),
    item({ id: "b", time: "2026-12-17 09:10:00", title: "某公司披露股权收购进展" }),
  ], words, m);
  assert.deepEqual(items.map((x) => x.themes.map((t) => [t.name, t.limit_up])), [[["人形机器人", 2]], [["股权收购", null]]]);
  const [robot, compute] = pairThemes(items, m, "2026-12-17");
  assert.deepEqual([robot!.name, robot!.limit_up, robot!.news.map((n) => [n.id, n.quote])], ["机器人", 3, [["a", "其中提到人形机器人量产"]]]);
  assert.deepEqual([compute!.name, compute!.news], ["算力租赁", []]);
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

test("收盘配对:源站标了「盘面直播」的盘面回顾按原样那条认,标题看不出来的也不当成第二天的事前消息", () => {
  const m = market();
  const raw = [
    item({ id: "live", time: "2026-12-03 15:38:00", title: "量子科技多只个股午后获资金关注", content: "今日共32股涨停，量子科技仍有局部活跃。", src_themes: ["盘面直播"] }),
    item({ id: "real", time: "2026-12-03 20:00:00", title: "量子科技迎来重磅政策" }),
  ];
  const items = decorate(raw, dict, m);
  assert.deepEqual([...afterTheFact(raw)], ["live"]);
  const [loose] = pairThemes(items, m, "2026-12-04");
  assert.deepEqual(loose!.news.map((n) => n.id), ["live", "real"], "打完标签就认不出它是盘面播报了");
  const [q] = pairThemes(items, m, "2026-12-04", 1, afterTheFact(raw));
  assert.deepEqual(q!.news.map((n) => n.id), ["real"]);
  assert.equal(q!.earliest, "2026-12-03 20:00:00");
  assert.equal(q!.lead_min, 13 * 60 + 31);
});

test("收盘配对:首封之前、标题就写到它(或点名了它今天涨停的票)的优先;没有才用正文提到的,再没有才用首封之后的", () => {
  const words = buildDict({ themes: ["量子科技", "AI安全", "机器人"], stocks: [["sh603169", "兰石重装"], ["sh600000", "浦发银行"]] });
  const m: Market = { ...market(), hot: [{ name: "量子科技", limit_up: 2 }, { name: "AI安全", limit_up: 1 }, { name: "机器人", limit_up: 1 }],
    themes: new Map([["量子科技", { limit_up: 2, first_seal: "09:31:00", codes: ["600000", "603169"] }], ["AI安全", { limit_up: 1, first_seal: "09:31:00", codes: [] }], ["机器人", { limit_up: 1, first_seal: "09:31:00", codes: [] }]]) };
  const body = item({ id: "body", time: "2026-12-03 15:30:00", title: "某同业结算公司：网站已恢复正常", content: "基于量子科技安全考虑，曾短暂停止其公众网站服务。" });
  const night = item({ id: "night", time: "2026-12-03 22:52:00", title: "美国量子科技股上涨，某公司创历史新高" });
  const firm = item({ id: "firm", time: "2026-12-04 08:54:00", title: "浦发银行中标某集团项目" });
  const late = item({ id: "late", time: "2026-12-04 13:32:00", title: "某省：聚焦量子科技培育未来产业" });
  const pick = (rows: FlashItem[], at = 0) => { const t = pairThemes(decorate(rows, words, m), m, "2026-12-04")[at]!; return [t.news.map((n) => `${n.id}:${n.via}`), t.lead_min]; };
  assert.deepEqual(pick([body, night, firm, late]), [["night:题材", "firm:个股"], 10 * 60 + 39], "早了七个小时的那条只是正文带了一句,不顶掉隔夜外盘的");
  assert.deepEqual(pick([body, late]), [["body:题材"], 18 * 60 + 1], "首封之后的标题再贴题也不是事前消息");
  assert.deepEqual(pick([late]), [["late:题材"], null]);
  const named = item({ id: "named", time: "2026-12-04 08:00:00", title: "兰石重装签下大单", content: "量子科技业务占比不高。" });
  assert.deepEqual(pick([named]), [["named:个股"], 91], "标题点名了票、正文才提到题材:按点名的票算");
  // 「OpenAI安全主管」里没有「AI安全」,「聊天机器人」不是机器人这条线:标题不算写到它
  const openai = item({ id: "openai", time: "2026-12-03 16:00:00", title: "OpenAI安全主管将向首席研究官报告" });
  const chat = item({ id: "chat", time: "2026-12-03 16:42:00", title: "AI聊天机器人倾向于向散户推荐指数基金" });
  assert.deepEqual(pick([openai, item({ id: "worry", time: "2026-12-04 07:00:00", title: "担忧AI安全 多家公司员工离职" })], 1)[0], ["worry:题材"]);
  assert.deepEqual(pick([chat, item({ id: "arm", time: "2026-12-04 07:00:00", title: "某公司投建机器人柔性部件产线" })], 2)[0], ["arm:题材"]);
  // 点名了这条线的票、但整条只提到别的题材的,算顺带:智微智能新设智算公司,讲的是算力,不是机器人
  const other = item({ id: "other", time: "2026-12-03 16:00:00", title: "浦发银行新设机器人子公司" });
  const seven = item({ id: "seven", time: "2026-12-04 07:00:00", title: "量子科技重点项目开工" });
  assert.deepEqual(pick([other, seven])[0], ["seven:题材"]);
  assert.deepEqual(pick([other])[0], ["other:个股"], "没有别的时照样给");
  // 栏目导语不点名、一句话串好几个题材:有正经消息时不拿它打头;都没有时,标题写到它的导语先于正文顺带的
  const column = item({ id: "column", time: "2026-12-03 17:28:00", title: "【风口研报·公司】量子科技+机器人，这家公司已进入送样阶段" });
  assert.deepEqual(pick([column, seven])[0], ["seven:题材"]);
  assert.deepEqual(pick([body, column])[0], ["column:题材"]);
  // 首封时间没取到:不分前后,照样标题优先
  m.themes.get("量子科技")!.first_seal = null;
  assert.deepEqual(pick([body, late]), [["late:题材"], null]);
});

test("收盘配对:标题里没提到这个题材的,给出正文里提到它的那一句;标题里有的不另给", () => {
  const m = market();
  const items = decorate([
    item({ id: "digest", time: "2026-12-03 17:28:00", title: "【研报】创新药放量正在转化为上游耗材采购；另有行业受益", content: "①创新药放量正在转化为上游耗材采购，多家客户均有合作； ②AI算力+量子科技共同支撑市场空间，分析师看好机床行业。" }),
    item({ id: "plain", time: "2026-12-03 20:00:00", title: "量子科技迎来重磅政策", content: "量子科技迎来重磅政策，细则待发。" }),
    item({ id: "named", time: "2026-12-03 21:00:00", title: "某公司公告重大合同", content: "某公司公告重大合同。浦发银行为其提供授信。", src_stocks: ["600000"] }),
  ], dict, m);
  const [q, f] = pairThemes(items.filter((x) => x.id !== "plain"), m, "2026-12-04");
  const byId = new Map(q!.news.map((n) => [n.id, n]));
  assert.equal(byId.get("digest")!.quote, "AI算力+量子科技共同支撑市场空间，分析师看好机床行业");
  assert.deepEqual(pairThemes(items, m, "2026-12-04")[0]!.news.map((n) => [n.id, n.quote]), [["plain", undefined]], "标题就写到它的有了,就不用正文顺带提到的");
  assert.equal(byId.get("digest")!.title, "【研报】创新药放量正在转化为上游耗材采购；另有行业受益", "标题原样留着");
  const named = f!.news.find((n) => n.id === "named")!;
  assert.equal(named.via, "个股");
  assert.equal(named.quote, "浦发银行为其提供授信");
});

test("收盘配对:长标题里排在后半句的、正文里排得很后的,从提到它的那半句起;「概念股盘初冲高」这类盘面播报不算消息", () => {
  const m = market();
  const longTitle = "【研报】创新药放量正在转化为上游耗材采购，这家公司逾60个抗体及ADC项目处于临床Ⅲ期或注册阶段，多家客户均有合作；另有行业受益AI算力+量子科技共同支撑市场空间";
  const raw = [
    item({ id: "tail", time: "2026-12-03 17:28:00", title: longTitle, content: "①创新药放量；②AI算力+量子科技共同支撑市场空间。" }),
    item({ id: "deep", time: "2026-12-03 20:39:00", title: "机器人汽配产线多工种落地实践", content: "【机器人汽配产线多工种落地实践】12月3日晚间，某公司发布消息称，前段时间，成功将双臂机器人部署到汽配工厂，承担量子科技生产中的多个工件上料与下料作业。" }),
    item({ id: "tape", time: "2026-12-04 09:34:00", title: "量子科技概念股盘初冲高 浦发银行、宁德时代涨超10%", content: "量子科技概念股盘初冲高，浦发银行、宁德时代涨超10%。" }),
    item({ id: "price", time: "2026-12-03 19:00:00", title: "量子科技核心器件出厂价涨超10%", content: "量子科技核心器件出厂价涨超10%。" }),
  ];
  const paired = (rows: FlashItem[]) => pairThemes(decorate(rows, dict, m), m, "2026-12-04", 1, afterTheFact(rows))[0]!.news;
  const only = (id: string) => paired(raw.filter((x) => x.id === id));
  const byId = new Map([...paired(raw), ...only("tail"), ...only("deep")].map((n) => [n.id, n]));
  assert.equal(byId.get("tail")!.quote, "另有行业受益AI算力+量子科技共同支撑市场空间", "长标题:显示后半句,不显示讲创新药的开头");
  assert.equal(byId.get("deep")!.quote, "…承担量子科技生产中的多个工件上料与下料作业", "正文那一句开头是标题的重复:从提到它的那半句起,前面加省略号");
  assert.ok(!byId.has("tape"), "盘面播报(和封板同一分钟)不算对应消息");
  assert.ok(byId.has("price") && byId.get("price")!.quote === undefined, "产业消息里的「涨超 10%」照常算,标题开头就有不另给一句");
  // 港股、外盘的指数行情播报一样是盘面回顾;「某某:…」的公司消息不从冒号后切,留着是谁说的
  const more = [
    item({ id: "hk", time: "2026-12-03 16:11:00", title: "恒指收涨1.63%，恒生科技指数涨1.32%。", content: "恒指收涨1.63%。量子科技股整体表现不俗，多只个股走强。" }),
    item({ id: "firm", time: "2026-12-03 19:32:00", title: "某某科技：已与多家知名液晶显示模组企业和终端量子科技品牌达成合作", content: "某某科技在互动平台表示，已与多家企业达成合作。" }),
  ];
  const [q2] = pairThemes(decorate(more, dict, m), m, "2026-12-04", 1, afterTheFact(more));
  assert.deepEqual(q2!.news.map((n) => [n.id, n.quote]), [["firm", undefined]]);
});

test("收盘配对:盘面回顾认得全(12-21 到 12-23 漏掉过的几种写法),产业和公司消息不误伤", () => {
  const flash = (id: string, title: string, src_themes: string[] = []) => item({ id, title, content: title, src_themes });
  const tape = [
    flash("a", "连板股分析：连板股晋级率60% 国光电器走出10天6板", ["盘面直播"]),
    flash("b", "连板股分析：高位股退潮 连板股晋级率仅二成"),
    flash("c", "半导体芯片股盘初拉升，中晶科技、大港股份涨停，立昂微、臻宝科技、西安奕材、华海诚科、上海合晶跟涨。"),
    flash("d", "主力资金监控：东方海洋净买入超10亿"),
    flash("e", "证通电子、寒武纪、东信和平主力资金净流入居前"),
    flash("f", "香港恒生科技指数收跌2.66% 光通信、半导体板块跌幅居前"),
    flash("g", "半导体材料板块异动拉升 中晶科技直线涨停", ["盘面直播", "半导体材料"]),
    flash("h", "某某股份早盘直线涨停"),
    flash("i", "旅游酒店板块延续涨势，西安饮食4连板，峨眉山A2连板，西藏旅游、同庆楼跟涨。"),
    flash("j", "太极股份：连续3个交易日收盘价涨幅偏离值累超20%"),
    flash("k", "兆丰股份：股票交易异常波动 机器人业务营收占比不足1%"),
    flash("l", "2连板捷荣技术：客户代工厂厂家向华为提供公司的产品精密结构件 该部分营收占比不超过4%"),
    flash("m", "8天6板电科网安：抗量子密码相关技术投入、业务市场拓展进度均存在不确定性"),
    flash("n", "两连板太极股份：前三季度亏损近4.6亿元 注意二级市场交易风险"),
    flash("o", "AI炒股与两融扩容共振 金融科技ETF易方达+4.72%"),
    flash("p", "纳指科技ETF(159509)涨超5% 溢价率超38%"),
    // 公司出来撇清的:和题材同一个词,意思正好相反
    flash("q", "佳电股份：公司目前没有机器人产品"),
    flash("s", "德龙激光：公司暂无加工或生产机器人相关业务"),
    flash("t", "大豪科技：与华为昇腾无业务往来"),
    flash("u", "富奥股份：机器人零部件子公司暂未形成规模化订单"),
    flash("v", "铭利达：应用到机器人、液冷行业的产品在公司营业收入中占比极低"),
    flash("w", "广宇集团：连续2个交易日涨幅累计偏离21.13%；外骨骼机器人系公司曾经代理销售的第三方产品"),
  ];
  const real = [
    flash("r1", "半导体硅片供应商环球晶：2027年各尺寸产能均已售罄且已涨价"),
    flash("r2", "天融信：公司已做好后量子密码业务布局"),
    flash("r3", "德豪润达：拟收购临港元企51%股权取得控制权"),
    flash("r4", "SK海力士在硅谷建造AI定制内存验证型数据中心"),
    flash("r5", "碳酸锂期货主力合约涨超5%"),
    flash("r6", "宇树机器人汽配产线多工种落地实践"),
    flash("r7", "马斯克旗下公司的脑机接口产品或将迎来首例人体植入 A股脑机接口概念股梳理"),
    flash("r8", "中直股份：无人机产品获大额订单"),
    flash("r9", "春秋电子：数据中心液冷业务尚处于客户认证阶段"),
    flash("r8", "美股稀土板块走强，美国稀土股价上涨13%"),
    flash("r9", "港股物理AI股走强 欢创科技涨超4%"),
    flash("ra", "周五（12月18日），美股行业ETF普遍收涨，半导体ETF涨8.33%"),
    flash("rb", "美国网络安全股上涨，派拓网络上涨6%，创历史新高"),
    flash("rc", "明阳智能：部分电站项目交易正在推进中 尚存在不确定性"),
  ];
  assert.deepEqual([...afterTheFact([...tape, ...real])].sort(), tape.map((t) => t.id).sort());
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

test("今天还没有存档:页面打开不等取数,写明正在整理并标出过几秒再来,取到就有;点了刷新的等它取完", async () => {
  const ctx = fakeUpstream({ hold: true });
  const reset = () => { resetHand(); resetBehind(); resetRefresh(); resetIndexDays(); resetStockCacheMemory(); resetDeskState(); resetCalendarCache(); };
  const sig = new AbortController().signal, day = clockOf(new Date()).day;
  const flash = (...titles: string[]) => ({ reply: { cn_news_flash: { status: "ok", evidence: [{ field: "flash_count", value: titles.length }], extra: { sources_ok: ["财联社"], failures: [],
    items: titles.map((title, i) => item({ id: `cls:${i + 1}`, time: `${day} 00:0${i}:01`, title })) } } } });
  const pulls = () => ctx.calls().filter((c) => c.ep === "cn_news_flash").length;
  reset();
  // 交易日历和交易日清单是后台常备的,先放好
  const days = Array.from({ length: 8 }, (_, i) => new Date(Date.parse(day) - (7 - i) * 86_400_000).toISOString().slice(0, 10));
  rememberCalendar(ctx.dataRoot, day, { last_trading_day: day, previous_trading_day: days.at(-2)!, is_today_trading_day: true, session_phase: "post_close" }, days);
  writeStockCache(ctx, null, "index-days", days, Date.now());
  try {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("页面在等快讯取完")), 4_000); });
    const first = await Promise.race([servingStale(() => newsDesk(ctx, {}, sig)), late]).finally(() => clearTimeout(timer));
    assert.equal(first.stale, true, "标出来,页面过几秒再取");
    assert.deepEqual(first.value.items, []);
    assert.match(first.value.notes.join("|"), /今天的消息正在整理，整理好就补上/);
    assert.doesNotMatch(first.value.notes.join("|"), /今天还没有存到快讯/, "正在取不等于今天没有");
    ctx.set(flash("一条快讯"));
    await until(async () => (await servingStale(() => newsDesk(ctx, {}, sig))).value.items.length === 1, "快讯取到");
    const before = pulls();
    ctx.set(flash("一条快讯", "另一件事的消息"));
    const refreshed = await servingStale(() => newsDesk(ctx, { refresh: "1" }, sig));
    assert.equal(refreshed.value.items.length, 2, "点了刷新:等取完再给");
    assert.equal(pulls(), before + 1);
  } finally { ctx.set({}); reset(); ctx.close(); }
});

test("打标签的词表:内容没变一直用同一份,变了才换;换多少次、翻多少天都只留两份", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "news-dict-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = { dataRoot: dir, repoRoot: dir } as unknown as ServiceContext;
  const named = (names: string[]): Market => ({ pool: new Map(), themes: new Map(names.map((n) => [n, { limit_up: 1, first_seal: null, codes: [] }])), quotes: new Map(), hot: [], notes: [] });
  const a = dictOf(ctx, "2026-12-17", named(["机器人"]));
  assert.equal(dictOf(ctx, "2026-12-17", named(["机器人"])), a);
  assert.notEqual(dictOf(ctx, "2026-12-17", named(["机器人", "核聚变"])), a);
  for (let i = 0; i < 30; i++) dictOf(ctx, "2026-12-17", named(["机器人", `题材${i}`]));
  for (let i = 10; i < 28; i++) dictOf(ctx, `2026-11-${i}`, named(["机器人"]));
  assert.ok(dictCount() <= 2);
});

test("窗口:上一个交易日 15:00 起;交易日历没有的更早日子按工作日,周一往回找到周五", () => {
  assert.deepEqual(windowRange("2026-12-07", "pre", "x", "2026-12-04"), { from: "2026-12-04 15:00:00", to: "2026-12-07 09:30:00" });
});

test("消息解读:周一盘前带上周末的消息,长假后第一天从节前收盘算起", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "news-digest-window-"));
  const ctx = { dataRoot: dir, repoRoot: path.resolve(".."), python: "/nonexistent" } as unknown as ServiceContext;
  const put = (day: string, id: string, hm: string) => fs.writeFileSync(path.join(dir, "news", `flash-${day}.json`),
    JSON.stringify({ schema: 1, day, updated_at: "", items: [item({ id, time: `${day} ${hm}`, title: `${id}这天的消息` })] }));
  const packOf = async (day: string) => {
    const turn = (() => ({ fingerprint: "f", brain: "测试", turn: async () => "- 有新消息 [消息:1]" })) as never;
    return (await newsDigestAct(ctx, { action: "start", day, window: "pre" }, new AbortController().signal, turn)).pack.map((p) => p.id);
  };
  try {
    resetCalendarCache();
    fs.mkdirSync(path.join(dir, "news"), { recursive: true });
    rememberCalendar(dir, clockOf(new Date()).day, { is_today_trading_day: true } as never, ["2026-09-29", "2026-09-30", "2026-10-08", "2026-12-04", "2026-12-07"]);
    put("2026-12-04", "周五盘中", "10:00:00"); put("2026-12-05", "周六", "12:00:00"); put("2026-12-06", "周日", "20:00:00"); put("2026-12-07", "周一早上", "08:00:00");
    assert.deepEqual(await packOf("2026-12-07"), ["周六", "周日", "周一早上"]);
    put("2026-09-30", "节前晚上", "19:00:00"); put("2026-10-03", "假期中间", "12:00:00"); put("2026-10-08", "节后早上", "08:00:00");
    assert.deepEqual(await packOf("2026-10-08"), ["节前晚上", "假期中间", "节后早上"]);
  } finally { resetCalendarCache(); fs.rmSync(dir, { recursive: true, force: true }); }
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

test("打标签:回购、增持公告里出具贷款承诺函的银行不算点名的个股;标题里点到的银行、说银行自己事的照样算", () => {
  const dict = buildDict({ themes: [], stocks: [["600111", "北方稀土"], ["601988", "中国银行"], ["600036", "招商银行"], ["600900", "长江电力"]] });
  const names = (it: FlashItem) => tagItem(it, dict).stocks.map((s) => s.name);
  assert.deepEqual(names(item({ title: "北方稀土：控股股东拟6亿元-12亿元增持公司A股股份", content: "北方稀土公告，控股股东包钢集团拟增持。中国银行包头分行已出具不超10.8亿元贷款承诺函。", src_stocks: ["600111"] })), ["北方稀土"]);
  assert.deepEqual(names(item({ title: "长江电力：取得1.8亿元股票回购专项贷款承诺函", content: "长江电力公告，近日取得招商银行出具的贷款承诺函，贷款额度不超1.8亿元。" })), ["长江电力"]);
  assert.deepEqual(names(item({ title: "长江电力：取得招商银行股票回购专项贷款承诺函", content: "长江电力公告，取得招商银行上海分行出具的贷款承诺函。" })), ["长江电力"], "标题里点到的也是出钱的一方");
  // 标题以它开头的、正文里说它自己的事的,还是它的消息
  assert.deepEqual(names(item({ title: "招商银行：拟回购不超10亿元股份", content: "招商银行公告，回购资金为自有资金及专项贷款。" })), ["招商银行"]);
  assert.deepEqual(names(item({ title: "北方稀土与多家银行签约", content: "北方稀土取得回购专项贷款。中国银行同日公告董事会换届。" })), ["北方稀土", "中国银行"]);
  assert.deepEqual(names(item({ title: "银行股午后走强", content: "中国银行、招商银行涨超2%。" })), ["中国银行", "招商银行"]);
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
