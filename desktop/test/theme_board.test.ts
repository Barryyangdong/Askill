import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { THEME_CHAPTERS, THEME_OVERVIEW, THEME_PANELS, THEME_SCENES, themeBoardIssues } from "../src/verticals/finance/shortline/themeBoard.ts";
import { ladderShape, landscapeReadout, sealClock, strengthRows, themeChapterReadout } from "../src/verticals/finance/shortline/themeReadings.ts";
import { canGoBack, exitHref, immersiveHref, mountedScenes, sceneFromSearch, sceneOffset, sceneReducer, initialImmersive } from "../src/verticals/finance/immersive/sceneState.ts";
import { THEME_ROUTE } from "../src/verticals/finance/immersive/themeRoute.ts";

import { buildLineBook, factsOf, followOf, type LineDay } from "../../orchestrator/src/finance/shortline/theme_lines.ts";

const data = JSON.parse(readFileSync(new URL("./fixtures/shortline-2026-10-09.json", import.meta.url), "utf8"));
/** 2026-12-18 至 12-24 五个交易日收盘后的真实涨停名单 */
const real = JSON.parse(readFileSync(new URL("./fixtures/theme-lines-2026-12.json", import.meta.url), "utf8")) as {
  days: { date: string; total: number; unknown: number; stocks: [string, string, number, string | null, string][] }[];
};
const realDays = (): LineDay[] => real.days.map(d => ({ date: d.date, available: true, total: d.total, unknown: d.unknown,
  stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first, tags: tags ? tags.split("+") : [] })) }));
const until = (date: string) => buildLineBook(realDays().filter(d => d.date <= date));
const landscape = (date: string) => { const book = until(date); return landscapeReadout(book.rows, book.days.at(-1)); };
const done = (result: unknown) => ({ state: "done", result, status: "ok", why: "" });

test("题材面板注册表：每个面板恰好落在 1–3 场景的一个格子里、排进信息流的一个位置，格子不重叠", () => {
  assert.deepEqual(themeBoardIssues(), []);
  assert.deepEqual(THEME_SCENES.map(s => s.title), ["总览", "题材轮动", "题材详情", "消息与预期"]);
  for (const p of THEME_PANELS) {
    assert.ok(p.scene >= 1 && p.scene <= 3, p.id);
    assert.ok(["hero", "rail", "chapter"].includes(p.feed.at), p.id);
  }
  // 右栏每一章都有面板；总览只是摘要视图，指向的都是注册表里的面板
  for (const c of THEME_CHAPTERS) assert.ok(THEME_PANELS.some(p => p.feed.at === "chapter" && p.feed.chapter === c.id), c.id);
  assert.ok(THEME_OVERVIEW.every(t => THEME_PANELS.some(p => p.id === t.panel)));
  // 自检真能发现问题
  const broken = [...THEME_PANELS, { ...THEME_PANELS[1]!, id: "dup", grid: { col: 1, row: 2, colSpan: 2, rowSpan: 1 } }];
  assert.match(themeBoardIssues(broken).join("\n"), /dup 和 rotation 重叠/);
});

test("题材看板的场景 = 注册表：1–3 场景的格子一个不落，总览格子都能放大到原面板", async () => {
  await withRenderer(async r => {
    const { THEME_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/ThemeImmersive.tsx");
    const keys = (THEME_SCENE_DEFS as { id: number; tiles: { key: string; focusId: string | null }[] }[]).filter(s => s.id > 0).flatMap(s => s.tiles.map(t => t.key)).sort();
    assert.deepEqual(keys, THEME_PANELS.map(p => p.id).sort());
    const overview = THEME_SCENE_DEFS[0].tiles as { key: string; focusId: string | null }[];
    assert.deepEqual(overview.map(t => t.key), THEME_OVERVIEW.map(t => t.key));
    assert.ok(overview.filter(t => t.key !== "ov-landscape").every(t => t.focusId));
  });
});

test("题材格局：主线几只、占多少、昨天几只、谁最高；其次和退下各列几条；没有成规模的线就直说", () => {
  const strong = landscape("2026-12-24");
  assert.equal(strong.sentence, "主线 机器人 36 只，占 62 只涨停的 58%，昨天 4 只，连续 5 天以上，最高 3 板 广东鸿图；其次 量子科技 3、算力 3、网络安全 2、“羊”字辈 2 等 8 条；退下 半导体 3→1。");
  assert.equal(strong.short, "机器人 36");
  assert.deepEqual(strong.stats.map(s => `${s.label} ${s.text}`), ["当天涨停 62 只", "主线 机器人 36", "最高板 3 板 广东鸿图", "2 只以上的线 9 条"]);
  // 退潮日：昨天成片的线今天没了、或只剩 1 只，要写出来（网络安全剩的那只也在别的线里，照样要列）
  const ebb = landscape("2026-12-22");
  assert.match(ebb.sentence, /^主线 机器人 10 只，占 31 只涨停的 32%，昨天 21 只，/);
  assert.match(ebb.sentence, /退下 网络安全 20→1、量子科技 10→0、AI应用 7→0 等 \d+ 条。$/);
  assert.ok(ebb.gone.every(r => r.today <= 1 && r.prev! - r.today >= 2 && !r.event), "公司自己的事不写进退下");
  // 只数最多的也不成规模：不硬叫主线
  const thin = (n: number, total: number) => {
    const stocks = Array.from({ length: total }, (_, i) => ({ code: `60000${i}`, name: `股${i}`, boards: 1, first: null, tags: [i < n ? "甲题材" : String.fromCharCode(0x4e00 + i * 53, 0x5e00 + i * 71)] }));
    const book = buildLineBook([{ date: "2026-12-24", available: true, unknown: 0, total, stocks }]);
    return landscapeReadout(book.rows, book.days[0]);
  };
  assert.equal(thin(2, 9).main, null);
  assert.equal(thin(2, 9).sentence, "9 只涨停里没有成规模的线，最多的 甲题材 也只有 2 只。");
  assert.equal(thin(2, 9).short, "没有主线");
  assert.equal(thin(3, 9).main?.tag, "甲题材");
  assert.equal(thin(3, 40).main, null, "3 只要占到一成才算");
  const nothing = { sentence: "", short: "", stats: [], main: null, rest: [], gone: [] };
  assert.deepEqual(landscapeReadout(null, null), nothing, "没取到就什么都不写，不写成 0 个");
  assert.deepEqual(landscapeReadout([], { date: "2026-12-24", available: false, unknown: 0, total: 0, stocks: [] }), nothing);
});

test("题材强度与章节读数：都按同一份天梯数；首封写成 hh:mm；没写预期明说", () => {
  const book = until("2026-12-24"), facts = book.facts("机器人", "2026-12-24")!;
  assert.deepEqual(strengthRows(book.rows, 2).map(s => `${s.tag} ${s.count} ${s.note}`), ["机器人 36 广东鸿图 3 板", "量子科技 3 东信和平 2 板"]);
  assert.ok(!strengthRows(book.rows, 99).some(s => s.tag === "央企"), "属性不进强度榜");
  assert.equal(sealClock("092500"), "09:25");
  assert.equal(sealClock(null), null);
  const prev = factsOf(book.tagsOf("机器人")!, book.days.at(-2))!;
  const follow = followOf(prev.codes, "2026-12-23", { available: true, levels: [{ boards: 2, stocks: [{ code: prev.codes[0] }], fell: [{ code: prev.codes[1], name: "某股", outcome: "炸板", ret: 4 }] }] } as never);
  const members = facts.codes.map((code, i) => ({ code, name: `股${i}`, boards: i ? 1 : 3, first_seal: "093100" }));
  const input = { facts, fresh: 33, follow, members, reasons: 30, expectation: null };
  assert.deepEqual(themeChapterReadout("trend", input), { sentence: "最高 3 板，2 板空着；今天新添 33 只。", short: "36 只" });
  assert.equal(themeChapterReadout("trend", { ...input, fresh: null }).sentence, "最高 3 板，2 板空着。", "前一天没有名单就不说新旧");
  assert.equal(themeChapterReadout("trend", { ...input, facts: { ...facts, count: 0 }, members: [], follow: { ...follow!, up: 0 } }).sentence, "当天没有涨停；昨天 4 只，一只都没接上。");
  assert.equal(themeChapterReadout("members", input).sentence, "3 板 1 只、首板 35 只；最早 09:31 封板。");
  assert.equal(themeChapterReadout("drivers", input).sentence, "36 只里 30 只写了涨停原因。");
  assert.equal(themeChapterReadout("outlook", input).short, "未写");
  assert.equal(themeChapterReadout("outlook", { ...input, expectation: "看分歧转一致" }).short, "已写");
  assert.deepEqual(themeChapterReadout("trend", { ...input, facts: null }), { sentence: "", short: "" }, "天梯没取到不编");
  assert.deepEqual(themeChapterReadout("members", { ...input, facts: { ...facts, count: 0 }, members: [] }), { sentence: "当天没有涨停。", short: "0 只" }, "这天没有涨停和没取到分开写");
  assert.deepEqual(themeChapterReadout("members", { ...input, facts: null, members: [] }), { sentence: "", short: "" });
});

test("梯队的形状：断在哪一层说清楚", () => {
  assert.equal(ladderShape([1, 1, 1]), "全是首板，没有连板");
  assert.equal(ladderShape([1]), "只有 1 只首板");
  assert.equal(ladderShape([2, 1, 1]), "最高 2 板");
  assert.equal(ladderShape([4, 3, 2, 1]), "最高 4 板，往下每一层都有");
  assert.equal(ladderShape([5, 3, 1]), "最高 5 板，2、4 板空着");
  assert.equal(ladderShape([6, 1, 1]), "最高 6 板，2 到 5 板空着");
  assert.equal(ladderShape([3, 2]), "最高 3 板，往下每一层都有，没有新首板");
  assert.equal(ladderShape([5]), "只有 5 板，下面没有跟上的");
  assert.equal(ladderShape([]), "");
});

test("题材看板的地址：带着题材进出，在看板里换了题材退出就回题材页的那个题材；场景数按 4 个算", () => {
  assert.equal(immersiveHref("?date=2026-10-09&theme=固态电池&x=1", 0, THEME_ROUTE), "/shortline/themes/immersive?date=2026-10-09&theme=%E5%9B%BA%E6%80%81%E7%94%B5%E6%B1%A0&scene=0");
  assert.equal(exitHref("?theme=AI漫剧&scene=2", THEME_ROUTE), "/shortline/themes?theme=AI%E6%BC%AB%E5%89%A7");
  assert.equal(canGoBack({ from: "/shortline/themes?theme=固态电池" }, "?theme=固态电池&scene=1", THEME_ROUTE), true);
  assert.equal(canGoBack({ from: "/shortline/themes?theme=固态电池" }, "?theme=AI漫剧&scene=1", THEME_ROUTE), false);
  assert.equal(canGoBack({ from: "/shortline" }, "?scene=1", THEME_ROUTE), false, "从别的页面进来的不后退");
  const reduce = sceneReducer(4);
  assert.equal(reduce(initialImmersive(0), { type: "prev" }).scene, 3);
  assert.equal(reduce(initialImmersive(3), { type: "next" }).scene, 0);
  assert.equal(reduce(initialImmersive(0), { type: "goto", scene: 5 }).scene, 0, "题材看板没有场景 5");
  assert.equal(sceneFromSearch("?scene=5", 4), 0);
  assert.deepEqual(mountedScenes(0, null, 4), [0, 1, 3]);
  assert.equal(sceneOffset(3, 0, 4), -1);
});

test("格局条先说主线和龙头，再列其次和退下的，名字都能点；没取到就说没取到", async () => {
  await withRenderer(async r => {
    const { LandscapeBand, StrengthBars } = await r.load("/src/verticals/finance/shortline/themeBoardPanels.tsx");
    const band = r.html(LandscapeBand, { readout: landscape("2026-12-24"), loading: false, day: "2026-12-24", selected: "机器人" });
    assert.match(textOf(band), /^12-24 主线 机器人 36 只 占当天涨停 58% · 昨天 4 只 · 连续 5 天以上 最高 3 板 广东鸿图 09:31 首封 /);
    assert.match(textOf(band), / 其次 8 条 量子科技 3 算力 3 网络安全 2 “羊”字辈 2 消费电子 2 AI金融 2 退下 1 条 半导体 3→1$/);
    assert.match(band, /aria-pressed="true"[^>]*title="看「机器人」的梯队"/);
    const ebb = textOf(r.html(LandscapeBand, { readout: landscape("2026-12-22"), loading: false, day: "2026-12-22" }));
    assert.match(ebb, /退下 \d+ 条 网络安全 20→1 量子科技 10→0/);
    const board = textOf(r.html(LandscapeBand, { readout: landscape("2026-12-24"), loading: false, variant: "board" }));
    assert.match(board, /当天涨停 62 只 主线 机器人 36 最高板 3 板 广东鸿图 2 只以上的线 9 条/, "看板里读数单列");
    assert.match(textOf(r.html(LandscapeBand, { readout: landscapeReadout(null, null), loading: false })), /题材格局没取到/);
    // 收盘到 17:00 涨停池还会变：写明，别让人把没定稿的只数当成最终的；定稿了就不提
    for (const variant of ["feed", "board"]) {
      assert.match(textOf(r.html(LandscapeBand, { readout: landscape("2026-12-24"), loading: false, variant, settled: false })), /未定稿，17:00 前只数还会变/);
      assert.doesNotMatch(textOf(r.html(LandscapeBand, { readout: landscape("2026-12-24"), loading: false, variant, settled: true })), /未定稿/);
    }
    const bars = r.html(StrengthBars, { rows: strengthRows(until("2026-12-24").rows), selected: "机器人", loading: false });
    assert.match(bars, /aria-pressed="true"[^>]*>.*?机器人/);
  });
});

test("梯队：高板在上，昨天的票去向写清楚，读数条的炸板和它是同一份名单；驱动线索先列 8 条再展开", async () => {
  await withRenderer(async r => {
    const { DriversList, ThemeReadingsBand, ThemeTiers } = await r.load("/src/verticals/finance/shortline/themeBoardPanels.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const routed = (Part: unknown, props: object) => textOf(r.html(() => createElement(MemoryRouter, null, createElement(Part as never, props)), {}));
    const members = Array.from({ length: 14 }, (_, i) => ({ code: `60000${i}`, name: `样本${i}`, boards: i === 0 ? 3 : 1, first_seal: `09${31 + i}00`, broken_times: i === 0 ? 1 : 0, label: i === 1 ? "4天2板" : undefined }));
    const desk = {
      detail: { members, reasons: new Map(members.map(m => [m.code, `原因${m.code}`])) },
      follow: { date: "2026-10-08", total: 4, up: 1, broken: [{ code: "000009", name: "昨日甲" }], down: [{ code: "000008", name: "昨日丙" }], rest: 1, unknown: 0, ret: 1.43 },
      branches: [{ tag: "人形机器人", count: 9 }, { tag: "减速器", count: 2 }, { tag: "丝杠", count: 1 }], name: "测试题材", date: data.date, ladder: done({}),
    };
    const t = routed(ThemeTiers, { desk });
    assert.match(t, /^3 板 1 只 样本0 09:31 开1次 首板 13 只 样本1 4天2板 09:32 /);
    assert.match(t, /样本10 09:41 全部 13 只/, "首板先列十只");
    assert.match(t, /昨天的票 4 只 接着涨停 1 只 炸板 昨日甲 跌停 昨日丙 没接上的 3 只平均 \+1\.43%/);
    assert.match(t, /分支 人形机器人 9 减速器 2 还有 1 个/);
    assert.match(routed(ThemeTiers, { desk, variant: "board" }), /样本13/, "看板格里全部摊开");
    assert.match(routed(ThemeTiers, { desk: { ...desk, detail: { ...desk.detail, members: [] }, follow: null, branches: [], ladder: { state: "done", result: null } } }), /这天没有涨停名单（连板天梯没取到）/);
    // 炸板和「昨天的票」那一行是同一份名单，两处的只数对得上；去向没取到留横杠
    const band = (extra: object) => routed(ThemeReadingsBand, { desk: { ...desk, facts: null, total: 62, ...extra } });
    assert.match(band({}), /昨日延续 1\/4 炸板 1 最早首封/);
    assert.match(r.html(ThemeReadingsBand, { desk: { ...desk, facts: null, total: 62 } }), /今天冲板没封住的：昨日甲/);
    assert.match(band({ follow: null }), /炸板 — 最早首封/);
    assert.match(band({ managed: { id: "own:1", name: "我的题材", members: [] } }), /炸板 1 最早首封/, "按固定名单看的题材也从天梯里数得出来");
    const list = routed(DriversList, { desk });
    assert.match(list, /样本0 3板 原因600000/);
    assert.doesNotMatch(list, /样本9/);
    assert.match(list, /展开全部 14 条/);
    assert.match(routed(DriversList, { desk, variant: "board" }), /样本9/, "看板格里全部摊开（格子自己滚）");
  });
});
