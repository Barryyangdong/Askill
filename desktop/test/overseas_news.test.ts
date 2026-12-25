// 海外产业线索：按链的词表筛选（字面匹配，不经过模型）、几个行业源合成一份、按收盘分段，以及面板各种状态下用户看到什么。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";

import { SECTOR_NEWS } from "../src/verticals/finance/data/sectorNews.ts";
import { api, type RadarIndustry, type RadarItem } from "../src/verticals/finance/lib/api.ts";
import { backend, type FetchResult } from "../src/verticals/finance/lib/backend.ts";
import { feedsOf, groupByClose, isFiller, lastCloseOf, mergeOverseas, tagsOf, wordPattern } from "../src/verticals/finance/lib/overseasNews.ts";
import { segmentHref } from "../src/verticals/finance/lib/sectorChain.ts";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const json = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const names = (sector: string, title: string, summary?: string) => tagsOf(sector, { title, summary }).map((t) => (t.segment ? "#" : "") + t.tag);

test("词表和别处对得上：每个板块都有一份、环节名都在环节表里、行业源都存在、最多看三个", () => {
  const sectors = json("../src/verticals/finance/data/sectors.json").sectors as { key: string }[];
  const chains = json("../../knowledge/chains/chains.json").chains as { key: string; stages: { segments: { name: string }[] }[] }[];
  const feeds = new Set((json("../../datasources/rss_sources.json").industries as { key: string }[]).map((i) => i.key));
  assert.deepEqual(Object.keys(SECTOR_NEWS).sort(), sectors.map((s) => s.key).sort());
  for (const [key, rule] of Object.entries(SECTOR_NEWS)) {
    const segments = new Set(chains.find((c) => c.key === key)!.stages.flatMap((s) => s.segments.map((g) => g.name)));
    assert.ok(rule.feeds.length >= 1 && rule.feeds.length <= 3 && new Set(rule.feeds).size === rule.feeds.length, `${key} 的行业源个数`);
    for (const f of rule.feeds) assert.ok(feeds.has(f), `${key} 的行业源 ${f} 不存在`);
    for (const t of rule.terms) if (t.segment) assert.ok(segments.has(t.tag), `${key} 的「${t.tag}」不是环节表里的环节`);
    assert.equal(new Set(rule.terms.map((t) => t.tag)).size, rule.terms.length, `${key} 有重复的标签`);
    for (const w of rule.terms.flatMap((t) => t.words)) { assert.equal(w, w.trim()); assert.ok(w.replace("*", "").length >= 2, `${key} 有空词`); }
  }
});

test("词的匹配：整词、自动认复数、空格和连字符互换、末尾 * 是前缀、带大写的按原样", () => {
  const hit = (word: string, text: string) => wordPattern(word).test(text);
  assert.ok(hit("data center", "New York restricts large Data Centers"));
  assert.ok(hit("data center", "GaN FET for AI data-center power systems"));
  assert.ok(hit("humanoid", "Humanoid Robots Take a Step Back"));
  assert.ok(!hit("robot", "The Top 5 Robotics Stories"), "robot 不顺带认 robotics，要另写");
  assert.ok(hit("superconduct*", "A superconducting magnet"));
  assert.ok(hit("HBM*", "SK hynix ships HBM4 samples") && !hit("HBM*", "the hbm of it"));
  assert.ok(hit("GaN", "BluGlass GaN lasers") && !hit("GaN", "How it all began") && !hit("GaN", "GANs for images"));
  assert.ok(hit("AI chip", "AI Chips Get Export Curbs") && hit("physical AI", "Physical AI hits factories"), "英文标题每个词首字母大写也认");
  assert.ok(!hit("AI chip", "ai chip"), "带大写的那一段按原样");
  assert.ok(!hit("SiC", "Basic science") && !hit("radar", "Radarr app"));
  assert.ok(hit("1.6T", "1.6T optics ship") && !hit("1.6T", "106T"), "点号按字面");
});

test("标题提到才算有关；摘要只用来补它落在哪个环节；环节标在话题前面", () => {
  assert.deepEqual(names("humanoid", "Physical AI could extend stretchable display tech to robot e-skin"), ["#传感器", "#物理 AI", "机器人"]);
  assert.deepEqual(names("semiconductor", "Trump set to impose export controls on AI chips to China"), ["出口管制"]);
  assert.deepEqual(names("cpo", "Spain’s Tech Investment Chief Outlines a Photonics Strategy", "advanced packaging and an Ethernet switch"), ["#光芯片", "#交换机"]);
  assert.deepEqual(names("ai-computing", "MediaTek's Rick Tsai named as one of 2026's top-performing CEOs", "the data center business grew"), [], "只在摘要里顺带一提的不算");
  assert.deepEqual(names("pcb", "Apple Watch gets new fitness-focused ad"), []);
  assert.deepEqual(names("nope", "Humanoid robots"), [], "没有词表的板块不硬配");
});

const item = (title: string, time: string, o: Partial<RadarItem> = {}): RadarItem => ({ title, time, source: "DIGITIMES", url: `https://x.test/${encodeURIComponent(title)}`, ...o });
const LIST = [{ key: "semi", name: "半导体 / 芯片" }, { key: "tech", name: "科技 / 互联网" }, { key: "macro", name: "财经 / 宏观" }];
const feed = (key: string, items: RadarItem[], o: Partial<RadarIndustry> & { error?: string; failedSources?: number } = {}): RadarIndustry => {
  const { error, failedSources, ...rest } = o;
  return { industry: { key, name: LIST.find((l) => l.key === key)?.name ?? key, accent: "", total: items.length, items, ...(error ? { error } : {}), ...(failedSources ? { failedSources } : {}) },
    list: LIST, generated_at: "2026-12-25T00:46:00.000Z", recent_days: 3, sources_ok: 9, ...rest };
};
const EXPORT = item("Trump set to impose export controls on AI chips to China", "2026-12-25 06:09", { source: "Financial Times" });
const MCU = item("Microchip PIC32CM MCU wins two honors", "2026-12-24 14:00");

test("几个行业合成一份：去重、新的在前、中文稿和非网页地址不要；没取到的行业单列，全没取到给原因", () => {
  const semi = feed("semi", [MCU, EXPORT, item("荣耀 X10 手机搭载新 MCU", "2026-12-25 09:00"), item("Free MCU", "2026-12-25 09:01", { url: "javascript:alert(1)" }), item("Holiday quiz", "2026-12-25 08:00")]);
  const macro = feed("macro", [{ ...EXPORT }, { ...EXPORT, url: "https://y.test/copy" }], { sources_ok: 11, failedSources: 2, generated_at: "2026-12-24T23:00:00.000Z" });
  const got = [{ key: "semi", data: semi }, { key: "tech", error: "请求超时" }, { key: "macro", data: macro }];
  const read = mergeOverseas(got, "semiconductor");
  assert.deepEqual(read.items.map((i) => i.title), [EXPORT.title, MCU.title]);
  assert.deepEqual([read.seen, read.sources_ok, read.sources_failed, read.generated_at, read.failed], [3, 20, 2, "2026-12-24T23:00:00.000Z", null]);
  assert.deepEqual(read.missing, [{ name: "科技 / 互联网", why: "请求超时" }]);

  const wp = item("Siemens buys Breker for chip design", "2026-12-24 07:00", { summary: "Reusable verification products. The post Siemens buys Breker for chip design appeared firs" });
  assert.equal(mergeOverseas([{ key: "semi", data: feed("semi", [wp]) }], "semiconductor").items[0]!.summary, "Reusable verification products.", "博客系统自动加的尾巴去掉");

  const all = mergeOverseas([{ key: "semi", data: semi }]);
  assert.deepEqual(all.items.map((i) => i.time), ["2026-12-25 09:00", "2026-12-25 08:00", "2026-12-25 06:09", "2026-12-24 14:00"], "按行业全看时不筛，中文稿也在");
  assert.deepEqual(all.items[0]!.tags, []);

  const none = mergeOverseas([{ key: "semi", data: feed("semi", [], { error: "9 个来源都没取到（timeout）" }) }, { key: "tech", error: "x" }], "semiconductor");
  assert.equal(none.failed, "9 个来源都没取到（timeout）");
  assert.deepEqual(mergeOverseas([], "semiconductor").failed, null, "还没取完不是没取到");
});

test("按链看时不列年终盘点、榜单、节日专题、评测和教程，写明有几条；按行业全看照列", () => {
  // 都是 2026-12-25 各行业源里真的出现过的标题
  for (const t of ["The Top 5 Robotics Stories of 2026", "Happy holidays robot videos", "Robots in society, business and culture: December 2026",
    "2026 Editors’ Favorites: From AI Chips to Space Telescopes", "Year in Review: TWAICE on the BESS industry’s shifting approach to battery analytics",
    "2026 review: US and China tighten controls in escalating chip rivalry", "Top 5 of 2026: National Security", "2026 Wrapped: Funding Boom",
    "5 Fun Projects to Build Over the Holiday Break (Claude Code + Local Models)", "Top 6 Python Libraries for Structured LLM Outputs",
    "AI for Business Automation: How to Build and Run a Company With AI Agents", "A year in Energy-Storage.news exclusive Guest Blogs Part Two: July to December",
    "Pebble Index 01 Review: The Smart Ring for Voice Notes"]) assert.equal(isFiller(t), true, t);
  for (const t of [EXPORT.title, MCU.title, "TSMC widens foundry lead as AI boom lifts rivals", "FDA begins review of Merck, Moderna vaccine", "BYD falls out of top 5 battery makers",
    "Samsung and SK hynix disagree on how to price HBM4", "Launch Preview: Falcon 9, Soyuz, and Electron to launch", "NASA orders emergency spacewalks to replace space station cooling system pump"]) assert.equal(isFiller(t), false, t);
  const robot = feed("robot", [item("Happy holidays robot videos", "2026-12-23 16:36"), item("Renesas and Atom hook up for humanoid robot ICs", "2026-12-24 16:56"), item("Top 5 of 2026: National Security", "2026-12-24 01:00")]);
  const read = mergeOverseas([{ key: "robot", data: robot }], "humanoid");
  assert.deepEqual([read.items.map((i) => i.title), read.seen, read.fillers], [["Renesas and Atom hook up for humanoid robot ICs"], 3, 1], "和这条链无关的盘点稿不算进「没列的」");
  assert.deepEqual([mergeOverseas([{ key: "robot", data: robot }]).items.length, mergeOverseas([{ key: "robot", data: robot }]).fillers], [3, 0]);
});

test("按最近一次收盘分段：盘前、盘中是上个交易日收盘，收盘后是当天", () => {
  const days = ["2026-12-23", "2026-12-24", "2026-12-25"];
  const live = (iso: string) => lastCloseOf({ available: true, date: "2026-12-25", live: true, as_of: iso, days });
  assert.equal(live("2026-12-25T02:43:00.000Z"), "2026-12-24 15:00", "盘中");
  assert.equal(live("2026-12-25T07:10:00.000Z"), "2026-12-25 15:00", "收盘后、定稿前");
  assert.equal(lastCloseOf({ available: true, date: "2026-12-24", live: false, as_of: null, days: days.slice(0, 2) }), "2026-12-24 15:00");
  assert.equal(lastCloseOf(undefined), null);
  assert.equal(lastCloseOf({ available: false, date: null, live: false, as_of: null, days: [] }), null);
  const items = [EXPORT, MCU, item("only a date", "2026-12-24")].map((i) => ({ ...i, tags: [] }));
  assert.deepEqual(groupByClose(items, "2026-12-24 15:00").map((g) => [g.title, g.items.length]), [["12-24 收盘以后出来的", 1], ["更早的", 2]]);
  assert.deepEqual(groupByClose(items.slice(1), "2026-12-24 15:00").map((g) => g.title), ["更早的"], "空的一段不写");
  assert.deepEqual(groupByClose(items, null).map((g) => [g.title, g.items.length]), [[null, 3]]);
});

test("取数整理：时刻带到分钟，红线条目不摆出来，天数按取数层给的写", async () => {
  const original = backend.fetch;
  const ev = (key: string, title: string, note: string) => ({ id: key, field: "news_title", value: title, unit: "text", period: "2026-12-25", note, record_key: key });
  backend.fetch = async () => ({ cached: false, fetched_at: "2026-12-25T00:46:00Z", envelope: { errors: [], extra: { industries: LIST, failures: [], recent_days: 5 }, evidence: [
    ev("a", "Export curbs", "source=Financial Times;industry=macro;time=2026-12-25 06:09;link=https://ft.test/a?x=1;y"),
    ev("b", "Crypto bank stake", "source=CNBC;industry=macro;time=2026-12-25 05:00;link=https://cnbc.test/b;redline=crypto"),
    ev("c", "No time given", "source=CNBC;industry=macro;time=;link=https://cnbc.test/c"),
  ] } }) as unknown as FetchResult;
  try {
    const got = await api.radarIndustry("macro");
    assert.deepEqual(got.industry.items.map((i) => [i.title, i.time, i.source]), [["Export curbs", "2026-12-25 06:09", "Financial Times"], ["No time given", "2026-12-25", "CNBC"]]);
    assert.equal(got.recent_days, 5);
  } finally { backend.fetch = original; }
});

const BODY = { available: true, reason: null, date: "2026-12-24", live: false, as_of: null, days: ["2026-12-23", "2026-12-24"],
  chain: { stages: [{ name: "设计", segments: [{ name: "MCU", stat: { limit_up: 2 } }, { name: "EDA", stat: { limit_up: 0 } }] }] } };

async function panel(r: Renderer, props: { sectorKey: string; body?: unknown }, feeds: Record<string, RadarIndustry>) {
  const { MemoryRouter } = await r.load("react-router-dom");
  const { OverseasNewsPanel, overseasFeedKey } = await r.load("/src/verticals/finance/components/OverseasNewsPanel.tsx");
  const client = r.queryClient();
  for (const [k, v] of Object.entries(feeds)) client.setQueryData(overseasFeedKey(k), v);
  return r.html(() => createElement(MemoryRouter, null, createElement(OverseasNewsPanel, props as never)), {}, { client });
}

test("面板：默认只看这条链；写明看了几条、挑出几条；按收盘分段；环节小标带当天涨停、点了去那张环节卡", async () => {
  await withRenderer(async (r) => {
    const semi = feed("semi", [{ ...MCU, summary: "Synopsys tools were used" }, item("Holiday quiz", "2026-12-25 08:00")]);
    const html = await panel(r, { sectorKey: "semiconductor", body: BODY }, { semi, tech: feed("tech", []), macro: feed("macro", [EXPORT]) });
    const text = textOf(html);
    assert.match(text, /只看这条链 按行业全看/);
    assert.match(text, /27 个源取到 12-25 08:46/);
    assert.match(text, /近 3 天看了 3 条境外报道，标题提到这条链的有 2 条。/);
    assert.match(text, /12-24 收盘以后出来的 1 12-25 06:09 · Financial Times Trump set to impose export controls on AI chips to China Financial Times 出口管制 更早的 1 12-24 14:00/);
    assert.match(text, /Microchip PIC32CM MCU wins two honors Synopsys tools were used DIGITIMES MCU 涨停 2 EDA/, "有涨停的环节带数，没有的不写 0");
    assert.doesNotMatch(text, /Holiday quiz/);
    assert.ok(html.includes(`href="${segmentHref("semiconductor", "MCU")}"`));
    assert.ok(html.includes(`href="${EXPORT.url}" target="_blank" rel="noreferrer"`));
    // 盘面读数还没到：不分段，照样能看
    const bare = textOf(await panel(r, { sectorKey: "semiconductor" }, { semi, tech: feed("tech", []), macro: feed("macro", [EXPORT]) }));
    assert.doesNotMatch(bare, /收盘以后|更早的|涨停/);
    assert.match(bare, /06:09.*14:00/);
  });
});

test("面板：还没取到写在取；取到一栏先摆一栏；没有提到这条链的写明；没取到不写成没有消息", async () => {
  await withRenderer(async (r) => {
    assert.match(textOf(await panel(r, { sectorKey: "semiconductor" }, {})), /正在取海外源，第一次要十几秒/);

    const part = textOf(await panel(r, { sectorKey: "semiconductor" }, { semi: feed("semi", [MCU]) }));
    assert.match(part, /还有 2 栏在取.*标题提到这条链的有 1 条，其余的还在取。.*Microchip/);

    const none = textOf(await panel(r, { sectorKey: "pcb" }, { semi: feed("semi", [MCU]), tech: feed("tech", [], { failedSources: 2 }) }));
    assert.match(none, /标题提到这条链的有 0 条。另有 2 个来源这次没取到，下面不含它们的条目。 没有标题提到这条链的，可以 按行业全看 自己翻。/);

    const recap = textOf(await panel(r, { sectorKey: "semiconductor" }, { semi: feed("semi", [MCU, item("Year in Review: chipmaker margins", "2026-12-24 09:00")]), tech: feed("tech", []), macro: feed("macro", []) }));
    assert.match(recap, /近 3 天看了 2 条境外报道，标题提到这条链的有 1 条（不含 1 条年终盘点、榜单或教程）。/);
    assert.doesNotMatch(recap, /chipmaker margins/);

    const gap = textOf(await panel(r, { sectorKey: "pcb" }, { semi: feed("semi", [MCU]), tech: feed("tech", [], { error: "16 个来源都没取到（timeout）" }) }));
    assert.match(gap, /「科技 \/ 互联网」这一栏这次没取到（16 个来源都没取到（timeout））/);

    const down = textOf(await panel(r, { sectorKey: "innovative-drug" }, { bio: feed("bio", [], { error: "7 个来源都没取到（timeout）" }) }));
    assert.match(down, /这次没取到（7 个来源都没取到（timeout）），不是没有消息/);
    assert.doesNotMatch(down, /标题提到这条链的有 0 条/);
  });
});

test("面板：没有词表的板块直接按行业看；行业按钮、中文稿照列", async () => {
  await withRenderer(async (r) => {
    assert.deepEqual(feedsOf("nope"), []);
    const text = textOf(await panel(r, { sectorKey: "nope" }, { ai: feed("ai", [item("量子位：新模型", "2026-12-25 09:13", { source: "量子位" })]) }));
    assert.doesNotMatch(text, /只看这条链|标题提到这条链/);
    assert.match(text, /半导体 \/ 芯片 科技 \/ 互联网 财经 \/ 宏观/);
    assert.match(text, /12-25 09:13 · 量子位 量子位：新模型/);
  });
});
