// 盯盘 · 盘中四个面板（涨跌分布与量能、题材涨停、综合排名、昨日风向标）：排版纯函数、面板画出来的内容、注册表登记。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { boardFoot, boardReadout, breadthBars, breadthShares, clockText, parseThemeCols, rankValue, reasonRows, restStocks, sealText, themeView, vaneRoleText, volumeCells, yiText } from "../src/verticals/finance/shortline/watchBoard.ts";
import { TODAY_PANELS, todayBoardIssues } from "../src/verticals/finance/shortline/todayBoard.ts";
import type { BoardBlock, BreadthData, Distribution, RankBoard, RankLists, RankRow, RanksData, ThemeColumn, ThemeLimitsData, ThemeStock, VaneData, VolumeRead, WatchBoardView } from "../src/verticals/finance/shortline/watchTypes.ts";

const DAY = "2026-12-03", PREV = "2026-12-02";
const block = <T,>(data: T | null, extra: Partial<BoardBlock<T>> = {}): BoardBlock<T> => ({ data, reason: null, as_of: "2026-12-03T02:32:05.000Z", stale: false, ...extra });

const BIN_LABELS: [string, string, "up" | "flat" | "down", boolean][] = [
  ["limit_up", "涨停", "up", true], ["up7", "7%以上", "up", false], ["up5", "5~7%", "up", false], ["up2", "2~5%", "up", false], ["up0", "0~2%", "up", false],
  ["flat", "平", "flat", false], ["down0", "-2~0%", "down", false], ["down2", "-5~-2%", "down", false], ["down5", "-7~-5%", "down", false], ["down7", "-7%以下", "down", false], ["limit_down", "跌停", "down", true],
];
const COUNTS = [62, 48, 97, 613, 2204, 171, 1622, 402, 61, 33, 7];
const DIST: Distribution = {
  bins: BIN_LABELS.map(([key, label, side, limit], i) => ({ key, label, side, limit, count: COUNTS[i]! })),
  up: 3024, flat: 171, down: 2125, total: 5320,
};
const VOLUME: VolumeRead = {
  amount_yuan: 6.482e11, bj_amount_yuan: 8.3e9, prev_date: PREV, prev_full_yuan: 1.8183e12,
  progress: 0.372, progress_clock: "10:32", prev_same_time_yuan: 6.764e11, projected_yuan: 1.7425e12, change_pct: -4.2, closed: false, reason: null,
};
const BREADTH: BreadthData = { date: DAY, dist: DIST, dist_reason: null, volume: VOLUME, notes: [] };
const idle = <T,>(reason: string): BoardBlock<T> => ({ data: null, reason, as_of: null, stale: false });

export function boardView(over: Partial<WatchBoardView> = {}): WatchBoardView {
  return {
    date: DAY, clock: "10:32:07", phase: "morning", trading_day: true, quote_day: DAY, session: true, poll_ms: 15000, updating: false,
    breadth: block(BREADTH), themes: idle("还没取"), ranks: idle("还没取"), vane: idle("还没取"), source: "合成", ...over,
  };
}

test("金额、时间的写法：万亿 / 亿分档；首封时间只留时分；缺的写「—」", () => {
  assert.equal(yiText(1.62827031e12), "1.63 万亿");
  assert.equal(yiText(8.432e11), "8,432 亿");
  assert.equal(yiText(1.6732e10), "167.3 亿");
  assert.equal(yiText(5.187e8), "5.19 亿");
  assert.equal(yiText(null), "—");
  assert.equal(yiText(Number.NaN), "—");
  assert.equal(sealText("093050"), "09:30");
  assert.equal(sealText(null), "—");
  assert.equal(clockText("2026-12-03T02:32:05.000Z"), "10:32:05", "按北京时间写");
});

test("涨跌分布：柱高按最多的一档归一，有家数的至少露一点；比例条三段合计 100%", () => {
  const bars = breadthBars(DIST);
  assert.equal(bars.length, 11);
  assert.equal(bars[4]!.height, 1, "家数最多的一档顶到头");
  assert.equal(bars[10]!.height, 0.02, "7 家也要看得见");
  assert.deepEqual(bars.map(b => b.short), ["涨停", ">7", "5~7", "2~5", "0~2", "平", "0~2", "2~5", "5~7", ">7", "跌停"], "窄面板用的短标签");
  assert.equal(breadthBars({ ...DIST, bins: DIST.bins.map(b => ({ ...b, count: b.key === "flat" ? 0 : b.count })) })[5]!.height, 0, "0 家不画");
  const s = breadthShares(DIST)!;
  assert.ok(Math.abs(s.up + s.flat + s.down - 100) < 0.11);
  assert.ok(s.up > s.down && s.flat > 0);
  assert.equal(breadthShares({ up: 0, flat: 0, down: 0 }), null, "一家都没有就不画比例条");
});

test("量能：盘中四格（此刻、昨日同刻估算、推算全天、昨日全天）；不推算时写原因；收盘后改成全天比全天", () => {
  const live = volumeCells(VOLUME);
  assert.deepEqual(live.map(c => c.label), ["此刻成交额", "昨日同刻（估）", "推算全天", "昨日全天"]);
  assert.deepEqual(live.map(c => c.value), ["6,482 亿", "6,764 亿", "1.74 万亿", "1.82 万亿"]);
  assert.equal(live[1]!.sub, "昨日 10:32 成交了全天的 37.2%");
  assert.equal(live[2]!.sub, "较昨日 -4.2%");
  assert.equal(live[2]!.tone, "down");
  const early = volumeCells({ ...VOLUME, progress: null, progress_clock: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: null, reason: "开盘不到 5% 的进度，推算偏差太大，先不推算" });
  assert.equal(early[2]!.value, "—", "不推算就不给数");
  assert.equal(early[2]!.sub, "开盘不到 5% 的进度，推算偏差太大，先不推算");
  assert.equal(early[2]!.tone, undefined);
  const noPrev = { ...VOLUME, prev_date: null, prev_full_yuan: null };
  assert.equal(volumeCells(noPrev).find((c) => c.key === "prev")!.sub, "没取到");
  assert.equal(volumeCells({ ...noPrev, prev_pending: true }).find((c) => c.key === "prev")!.sub, "正在取", "头一次还在取");
  const closed = volumeCells({ ...VOLUME, amount_yuan: 1.6283e12, closed: true, progress: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: -10.4 });
  assert.deepEqual(closed.map(c => c.label), ["全天成交额", "昨日全天", "较昨日"]);
  assert.equal(closed[2]!.value, "-10.4%");
});

test("脚注：交易时段写取到的时间和刷新间隔；收盘、休市、午休写明下面是什么时候的读数；最近一次没取到要说", () => {
  const v = boardView();
  assert.equal(boardFoot(v, v.breadth, 30), "10:32:05 取到 · 交易时段约每 30 秒刷新");
  assert.match(boardFoot({ ...v, session: false, phase: "closed" }, v.breadth, 30), /已收盘：下面是今天收盘时的读数，只在交易时段刷新/);
  assert.match(boardFoot({ ...v, session: false, phase: "weekend", trading_day: false, quote_day: PREV }, v.breadth, 30), /今天休市：下面是 2026-12-02 收盘时的读数/);
  assert.match(boardFoot({ ...v, session: false, phase: "lunch" }, v.breadth, 30), /午间休市/);
  assert.match(boardFoot(v, { ...v.breadth, stale: true, reason: "东财超时" }, 30), /最近一次没取到（东财超时），下面是 10:32:05 取到的/);
  assert.equal(boardFoot(v, idle("x"), 30), "", "没有数据就没有脚注");
});

async function panels<T>(fn: (h: { text: (node: ReactNode) => string; html: (node: ReactNode) => string; load: (p: string) => Promise<Record<string, any>> }) => Promise<T>): Promise<T> {
  return withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (node: ReactNode) => r.html(() => createElement(MemoryRouter, {}, node), {});
    return fn({ html, text: node => textOf(html(node)), load: r.load });
  });
}

test("涨跌分布与量能面板：11 档家数、三段比例、量能四格和口径都画出来；没取到的写原因，不写成 0", async () => {
  await panels(async ({ text, html, load }) => {
    const { BreadthPanel } = await load("/src/verticals/finance/shortline/BreadthPanel.tsx");
    const view = boardView();
    const out = text(createElement(BreadthPanel, { board: { view, error: null } }));
    assert.match(out, /涨跌分布与量能/);
    assert.match(out, /分档统计 5320 家/);
    assert.match(out, /上涨 3024（[\d.]+%）\s*平 171\s*下跌 2125（[\d.]+%）/);
    for (const [, label] of BIN_LABELS) assert.ok(out.includes(label), `缺少档位 ${label}`);
    assert.match(out, /2204/);
    assert.match(out, /此刻成交额\s*6,482 亿/);
    assert.match(out, /昨日同刻（估）\s*6,764 亿/);
    assert.match(out, /推算全天\s*1\.74 万亿\s*较昨日 -4\.2%/);
    assert.match(out, /北交所另有 83\.00 亿/);
    assert.match(out, /昨日同刻是估算/, "口径在 ⓘ 里");
    assert.match(out, /10:32:05 取到 · 交易时段约每 30 秒刷新/);
    assert.equal((html(createElement(BreadthPanel, { board: { view, error: null } })).match(/data-side="(up|down)" data-limit="true"/g) ?? []).length, 2, "涨停、跌停两档单独标出");

    const noDist = text(createElement(BreadthPanel, { board: { view: boardView({ breadth: block({ ...BREADTH, dist: null, dist_reason: "涨跌分布档位不全，这次不画" }) }), error: null } }));
    assert.match(noDist, /涨跌分布档位不全，这次不画/);
    assert.match(noDist, /此刻成交额/, "分布没有，量能照画");

    const pre = text(createElement(BreadthPanel, { board: { view: boardView({ session: false, phase: "pre_open", breadth: idle("09:25 集合竞价撮合后才有今天的涨跌分布") }), error: null } }));
    assert.match(pre, /09:25 集合竞价撮合后才有今天的涨跌分布/);
    assert.doesNotMatch(pre, /上涨 0|0 家/);

    const closed = text(createElement(BreadthPanel, { board: { view: boardView({ session: false, phase: "closed",
      breadth: block({ ...BREADTH, volume: { ...VOLUME, closed: true, progress: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: -10.4 } }) }), error: null } }));
    assert.match(closed, /全天成交额/);
    assert.match(closed, /已收盘：下面是今天收盘时的读数，只在交易时段刷新/);
    assert.doesNotMatch(closed, /推算全天\s*[\d—]/, "收盘后没有推算那一格");

    assert.match(text(createElement(BreadthPanel, { board: { view: null, error: "本机服务没连上" } })), /涨跌分布没取到/);
  });
});

test("注册表：涨跌分布在全屏看板的盘中读数场景；自检通过", () => {
  assert.deepEqual(todayBoardIssues(), []);
  const meta = TODAY_PANELS.find(p => p.id === "breadth")!;
  assert.equal(meta.scene, 2);
  assert.equal(meta.live, true);
});

// ---------------------------------------------------------------- 题材涨停

const stock = (code: string, name: string, boards: number, seal: string | null, pct: number | null = 10.01): ThemeStock =>
  ({ code, name, boards, label: boards > 1 ? `${boards}连板` : "首板", first_seal: seal, broken_times: 0, pct, board: "10cm" });
const col = (tag: string, n: number, down: number | null, highest = 1): ThemeColumn => ({
  tag, limit_up: n, limit_down: down, highest,
  stocks: Array.from({ length: n }, (_, i) => stock(String(600100 + tag.charCodeAt(0) % 50 * 20 + i), `${tag}${i + 1}号`, i === 0 ? highest : 1, `09${String(30 + i).padStart(2, "0")}00`)),
});
const THEME_TAGS: [string, number, number | null, number][] = [["机器人", 12, 1, 4], ["算力", 9, 0, 3], ["固态电池", 7, 0, 2], ["创新药", 5, 2, 1], ["低空经济", 4, 0, 1], ["消费电子", 3, 0, 1], ["军工", 3, null, 2], ["稀土", 2, 0, 1], ["短剧", 2, 0, 1]];
const THEMES: ThemeLimitsData = {
  date: DAY, prev_date: PREV, settled: false, total_limit_up: 41, reason_covered: 39, reason_note: "来源：同花顺涨停揭秘",
  themes: THEME_TAGS.map(([tag, n, down, highest]) => col(tag, n, down, highest)), priced: 41,
};

test("题材涨停的分栏：取前几栏，每栏先列几只、多的收成「另有 N 只」（只多 1 只就不收）；栏数只认 3 / 5 / 8", () => {
  const view = themeView(THEMES.themes, 5, 8);
  assert.deepEqual(view.map(t => t.tag), ["机器人", "算力", "固态电池", "创新药", "低空经济"]);
  assert.deepEqual(view.map(t => [t.shown.length, t.rest]), [[8, 4], [9, 0], [7, 0], [5, 0], [4, 0]], "9 只的那栏只多 1 只，全列出来");
  assert.equal(themeView(THEMES.themes, 3, 8, ["机器人"])[0]!.rest, 0, "点开的栏全列");
  assert.equal(themeView(THEMES.themes, 8, 8).length, 8);
  assert.deepEqual(["3", 5, "8", "10", null, "abc"].map(parseThemeCols), [3, 5, 8, 5, 5, 5]);
});

test("「题材与排名」一章开头的一句话：涨停家数最多的三个题材；没取到时不写", () => {
  const ro = boardReadout(boardView({ themes: block(THEMES) }));
  assert.equal(ro.sentence, "2026-12-03 涨停 41 只，按题材归组，最多的是机器人 12 只、算力 9 只、固态电池 7 只。");
  assert.equal(ro.short, "机器人 12");
  assert.deepEqual(boardReadout(boardView()), { sentence: "", short: "", stats: [] });
  assert.deepEqual(boardReadout(null), { sentence: "", short: "", stats: [] });
});

test("题材涨停：弱市里凑不成两只的票都在「其余」，写着各自的原因；写着涨停几只，就列得到几只", async () => {
  const own = (code: string, name: string, boards: number, seal: string, reason: string) => ({ ...stock(code, name, boards, seal, 10.01), reason });
  const solo = [own("002101", "广东鸿图", 4, "092500", "低空经济、创新基金、机器人关节模组壳体"), own("002104", "恒宝股份", 3, "092500", "eSIM"), own("600868", "梅雁吉祥", 1, "093002", "")];
  const weak: ThemeLimitsData = { ...THEMES, total_limit_up: 5, reason_covered: 4, groups: 1, solo,
    themes: [{ tag: "AI安全", limit_up: 2, limit_down: 0, highest: 2, stocks: [stock("002212", "天融信", 2, "093000", 10), stock("002439", "启明星辰", 1, "095100", 9.98)] },
      { tag: "低空经济", limit_up: 1, limit_down: 0, highest: 4, stocks: [stock("002101", "广东鸿图", 4, "092500", 10.01)] }, { tag: "eSIM", limit_up: 1, limit_down: 0, highest: 3, stocks: [stock("002104", "恒宝股份", 3, "092500", 9.99)] }] };
  assert.deepEqual(restStocks(weak, weak.themes.slice(0, 1)).map(s => [s.name, s.reason]), [["广东鸿图", "低空经济、创新基金、机器人关节模组壳体"], ["恒宝股份", "eSIM"], ["梅雁吉祥", ""]], "一只写一次，原因写全");
  assert.deepEqual(reasonRows(weak, 6).map(t => [t.tag, t.limit_up, t.highest]), [["AI安全", 2, 2], ["低空经济", 1, 4], ["eSIM", 1, 3]], "「涨停归因」一只票只占一行，没写原因的不占");
  assert.deepEqual(reasonRows({ themes: weak.themes }, 2).map(t => t.tag), ["AI安全", "低空经济"], "回放的老时刻没有这一份：按题材排");
  const events = { ...weak, groups: 2, solo: [], themes: [weak.themes[0]!, { ...col("回购", 4, 0) }] };
  assert.deepEqual(reasonRows(events, 6).map(t => [t.tag, t.limit_up]), [["AI安全", 2], ["回购", 4]], "先后照后端排好的：公司自己的事家数再多也在题材后面");
  assert.deepEqual(reasonRows(null, 6), []);
  assert.deepEqual(restStocks(weak, weak.themes.slice(0, 1), new Set(["600868"])).map(s => s.name), ["梅雁吉祥", "广东鸿图", "恒宝股份"], "联动选中的排最前");
  await panels(async ({ text, html, load }) => {
    const { ThemeLimitsPanel } = await load("/src/verticals/finance/shortline/ThemeLimitsPanel.tsx");
    const board = { view: boardView({ themes: block(weak) }), error: null };
    const t = text(createElement(ThemeLimitsPanel, { board, initialCols: 5 }));
    assert.match(t, /AI安全\s*涨停 2/);
    assert.match(t, /其余 3 只\s*其中 1 只还没写涨停原因\s*广东鸿图\s*4板\s*低空经济、创新基金、机器人关节模组壳体\s*\+10\.01%\s*09:25/);
    assert.match(t, /梅雁吉祥\s*没写原因/);
    for (const name of ["天融信", "启明星辰", "广东鸿图", "恒宝股份", "梅雁吉祥"]) assert.ok(t.includes(name), name);
    assert.doesNotMatch(t, /没列出|没单独成栏/);
    const cols = (p: object) => (html(createElement(ThemeLimitsPanel, { board, initialCols: 5, ...p })).match(/class="watch-theme-col"/g) ?? []).length;
    assert.deepEqual([cols({}), cols({ picked: "eSIM" })], [1, 2], "只有一只票的原因不占一栏；在别的面板点了它才给");
    // 一个凑成两只的都没有：只列「其余」
    const lone = text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...weak, groups: 0, total_limit_up: 3, themes: weak.themes.slice(1) }) }), error: null } }));
    assert.match(lone, /其余 3 只/);
    assert.doesNotMatch(lone, /分不了题材/);
  });
});

test("题材涨停面板：每栏题材名、涨停家数、跌停家数，栏内个股带连板标记、涨幅、首封时间；跌停没法算时写「—」", async () => {
  await panels(async ({ text, html, load }) => {
    const { ThemeLimitsPanel } = await load("/src/verticals/finance/shortline/ThemeLimitsPanel.tsx");
    const board = { view: boardView({ themes: block(THEMES) }), error: null };
    const five = text(createElement(ThemeLimitsPanel, { board, initialCols: 5 }));
    assert.match(five, /2026-12-03 涨停 41 只 · 有涨停原因 39 只 · 盘中未定稿/);
    assert.match(five, /机器人\s*涨停 12\s*·\s*跌停 1\s*·\s*最高 4 板/);
    assert.match(five, /创新药\s*涨停 5\s*·\s*跌停 2/);
    assert.match(five, /机器人1号\s*4板\s*\+10\.01%\s*09:30/, "名称、连板标记、涨幅、首封时间");
    assert.match(five, /另有 4 只/);
    assert.doesNotMatch(five, /机器人9号/, "收起来的不画");
    assert.match(five, /其余 10 只\s*还有 4 个题材没单独成栏：消费电子 3、军工 3、稀土 2、短剧 2/);
    assert.match(five, /军工1号\s*2板\s*军工/, "没单独成栏的题材，票也列得到，写着原因");
    assert.match(five, /和题材页同一套分法：同一条线的几种写法并在一起/, "口径在 ⓘ 里");
    assert.match(five, /原因写了几个题材的票，在几个题材里各算一次/);
    const parts = [{ tag: "机器人", count: 9 }, { tag: "人形机器人", count: 3 }];
    const merged = html(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...THEMES, themes: [{ ...THEMES.themes[0]!, parts }, THEMES.themes[1]!] }) }), error: null }, initialCols: 5 }));
    assert.match(merged, /title="机器人 9、人形机器人 3"[^>]*>\s*涨停/, "并了几种写法的，停在家数上看得到各几只");
    assert.equal((merged.match(/class="num text-caption text-3" title=/g) ?? []).length, 1, "只有一种写法的不带");
    // 2026-12-28 光纤 5 家：长进光子写了「特种光纤」和「光纤概念」两种，六种写法加起来是 6
    const { partsText } = await load("/src/verticals/finance/shortline/watchBoard.ts");
    assert.equal(partsText({ limit_up: 2, parts: [{ tag: "光纤", count: 2 }, { tag: "光纤油膏", count: 1 }] }), "光纤 2、光纤油膏 1（有的票写了两种，各算一次）");
    assert.equal(partsText({ limit_up: 3, parts: [{ tag: "光纤", count: 2 }, { tag: "光纤油膏", count: 1 }] }), "光纤 2、光纤油膏 1");
    assert.match(five, /约每 20 秒刷新/);
    assert.equal((html(createElement(ThemeLimitsPanel, { board, initialCols: 5 })).match(/class="watch-theme-col"/g) ?? []).length, 5);
    for (const n of [3, 8] as const) assert.equal((html(createElement(ThemeLimitsPanel, { board, initialCols: n })).match(/class="watch-theme-col"/g) ?? []).length, n);
    const eight = text(createElement(ThemeLimitsPanel, { board, initialCols: 8 }));
    assert.match(eight, /军工\s*涨停 3\s*·\s*跌停 —/, "昨日原因没取到：跌停写「—」，不写 0");
    assert.match(eight, /3 栏\s*5 栏\s*8 栏/);

    const none = text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...THEMES, themes: [], total_limit_up: 0, reason_covered: 0 }) }), error: null } }));
    assert.match(none, /这一刻还没有涨停的票/);
    // 开盘头十分钟同花顺还没写原因：涨停家数照写，说清为什么还分不了题材、什么时候有
    const waiting = text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...THEMES, themes: [], total_limit_up: 14, reason_covered: 0, reason_note: "", no_reason: "同花顺还没写今天的涨停原因，一般 9:40 前后有第一批，写出来自动补上。",
      by_boards: [{ tag: "4 板", limit_up: 1, limit_down: null, highest: 4, stocks: [stock("002101", "广东鸿图", 4, "092500", 10.01)] }, { tag: "首板", limit_up: 1, limit_down: null, highest: 1, stocks: [stock("600868", "梅雁吉祥", 1, "093002", 10.04)] }] }) }), error: null } }));
    assert.match(waiting, /涨停 14 只/);
    assert.match(waiting, /还没写今天的涨停原因，一般 9:40 前后有第一批，写出来自动补上。先按板数排。/);
    assert.match(waiting, /4 板\s*涨停 1\s*广东鸿图\s*\+10\.01%\s*09:25/, "按板数分栏：不写跌停、不重复写板数");
    assert.match(waiting, /首板\s*涨停 1\s*梅雁吉祥/);
    const solo = (code: string, name: string, reason: string) => ({ ...stock(code, name, 1, "093002", 10.02), reason });
    const partly = (over: object = {}) => text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...THEMES, themes: [], solo: [solo("600101", "甲", "算力"), solo("600102", "乙", ""), solo("600103", "丙", "")], ...over }) }), error: null } }));
    assert.match(partly(), /其余 3 只\s*其中 2 只还没写涨停原因/, "没写的不说成「各不相同」");
    assert.match(partly({ solo: [solo("600101", "甲", "算力"), solo("600102", "乙", "军工")] }), /其余 2 只\s*涨停原因各不相同/);
    assert.match(partly({ settled: true }), /其中 2 只没写涨停原因/);
    const early = text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: idle("09:25 集合竞价撮合后才有今天的涨停池") }), error: null } }));
    assert.match(early, /09:25 集合竞价撮合后才有今天的涨停池/);
    const noPct = text(createElement(ThemeLimitsPanel, { board: { view: boardView({ themes: block({ ...THEMES, themes: [{ ...col("机器人", 2, 0), stocks: [stock("600101", "缺价股份", 1, "093100", null)] }] }) }), error: null } }));
    assert.match(noPct, /缺价股份\s*—\s*09:31/, "没扫到涨幅写「—」");
  });
});

test("注册表：题材涨停在全屏看板的「题材与排名」场景", () => {
  assert.deepEqual(todayBoardIssues(), []);
  assert.equal(TODAY_PANELS.find(p => p.id === "themes")!.scene, 4);
});

// ---------------------------------------------------------------- 综合排名

const rrow = (code: string, name: string, pct: number, amountYi: number | null, speed: number | null = null): RankRow =>
  ({ code, name, price: 12.34, pct, amount_yuan: amountYi == null ? null : amountYi * 1e8, speed_pct: speed });
const lists = (prefix: string, base: string, speed: boolean): RankLists => ({
  gainers: Array.from({ length: 20 }, (_, i) => rrow(`${base}${String(i).padStart(3, "0")}`, `${prefix}涨${i + 1}`, 20 - i * 0.5, 5 + i)),
  losers: Array.from({ length: 20 }, (_, i) => rrow(`${base}${String(100 + i)}`, `${prefix}跌${i + 1}`, -10 + i * 0.3, 3 + i)),
  amount: Array.from({ length: 20 }, (_, i) => rrow(`${base}${String(200 + i)}`, `${prefix}额${i + 1}`, i % 2 ? -1.25 : 2.5, 167.3 - i * 5)),
  speed: speed ? Array.from({ length: 20 }, (_, i) => rrow(`${base}${String(300 + i)}`, `${prefix}速${i + 1}`, 4.2, 9, 3.6 - i * 0.1)) : null,
});
const ranks = (speed: boolean, over: Partial<RanksData> = {}): RanksData => ({
  date: DAY, scanned_at: "2026-12-03T02:31:40.000Z", sample: 5380, expected: 5380,
  boards: { all: lists("全", "600", speed), main: lists("主", "601", speed), chinext: lists("创", "300", speed), star: lists("科", "688", speed), bse: { gainers: [], losers: [], amount: [], speed: speed ? [] : null } },
  counts: { all: 5380, main: 3150, chinext: 1380, star: 590, bse: 260 }, speed_window_sec: speed ? 180 : null,
  speed_reason: speed ? null : "扫描还没攒够轮次（要有约 3 分钟前的一轮），涨速榜稍后出", ...over,
});

test("排名里右边那个数：涨跌幅榜写带符号的涨跌幅，涨速榜写涨速，成交额榜写金额", () => {
  const row = rrow("600000", "某某", -3.5, 167.3, 2.4);
  assert.deepEqual(rankValue("gainers", row), { text: "-3.50%", tone: "down" });
  assert.deepEqual(rankValue("speed", row), { text: "+2.40%", tone: "up" });
  assert.deepEqual(rankValue("amount", row), { text: "167.3 亿" });
  assert.deepEqual(rankValue("speed", { ...row, speed_pct: null }), { text: "—" });
});

test("综合排名面板：四张榜各 20 行，可按板块看；涨速榜还没有时写原因；没扫全时写出来", async () => {
  await panels(async ({ text, html, load }) => {
    const { RanksPanel } = await load("/src/verticals/finance/shortline/RanksPanel.tsx");
    const board = { view: boardView({ ranks: block(ranks(true)) }), error: null };
    const all = text(createElement(RanksPanel, { board }));
    assert.match(all, /2026-12-03 · 全部 5380 只 · 10:31:40 扫描/);
    assert.match(all, /全部\s*主板\s*创业板\s*科创板\s*北交所/, "板块过滤");
    for (const title of ["涨幅榜", "跌幅榜", "涨速榜", "成交额榜"]) assert.ok(all.includes(title), `缺少 ${title}`);
    assert.match(all, /1\s*全涨1\s*\+20\.00%\s*12\.34/);
    assert.match(all, /20\s*全涨20\s*\+10\.50%/);
    assert.match(all, /1\s*全跌1\s*-10\.00%/);
    assert.match(all, /1\s*全速1\s*\+3\.60%\s*\+4\.20%/, "涨速榜：涨速 + 今日涨跌幅");
    assert.match(all, /1\s*全额1\s*167\.3 亿\s*\+2\.50%/);
    assert.match(all, /涨速是和 180 秒前那一轮扫描比/);
    assert.match(all, /约每 30 秒刷新/);
    assert.equal((html(createElement(RanksPanel, { board })).match(/class="watch-rank-no num"/g) ?? []).length, 80);

    const chinext = text(createElement(RanksPanel, { board, initialBoard: "chinext" as RankBoard }));
    assert.match(chinext, /创业板 1380 只/);
    assert.match(chinext, /创涨1/);
    assert.doesNotMatch(chinext, /全涨1|主涨1/, "只列这个板块的");
    const bse = text(createElement(RanksPanel, { board, initialBoard: "bse" as RankBoard }));
    assert.match(bse, /北交所这一轮没有可排的票/);

    const fresh = text(createElement(RanksPanel, { board: { view: boardView({ ranks: block(ranks(false, { sample: 4100 })) }), error: null } }));
    assert.match(fresh, /扫描还没攒够轮次（要有约 3 分钟前的一轮），涨速榜稍后出/);
    assert.match(fresh, /只扫到 4100\/5380/);
    assert.doesNotMatch(fresh, /全速1/);

    const early = ranks(false, { scanned_at: "2026-12-03T01:20:05.000Z" }); early.boards.all.amount = [];
    assert.match(text(createElement(RanksPanel, { board: { view: boardView({ ranks: block(early) }), error: null } })), /成交额榜[^榜]*09:25 集合竞价撮合后才有成交额。/);

    const off = text(createElement(RanksPanel, { board: { view: boardView({ ranks: idle("全市场扫描还没跑过：开着盯盘页，交易时段会自动扫") }), error: null } }));
    assert.match(off, /全市场扫描还没跑过/);
  });
});

test("注册表：综合排名和题材涨停同在「题材与排名」场景；看板里行情池、异动、排名同一行不重叠", () => {
  assert.deepEqual(todayBoardIssues(), []);
  assert.equal(TODAY_PANELS.find(p => p.id === "ranks")!.scene, 4);
});

// ---------------------------------------------------------------- 昨日风向标

const VANE: VaneData = {
  sample_date: PREV, quote_date: DAY, notes: [],
  themes: [
    { tag: "机器人", limit_up: 11, avg_pct: 3.42, priced: 10, stocks: [
      { code: "600111", name: "龙一股份", roles: ["昨日最高板", "昨日首封最早"], boards: 4, label: "4连板", first_seal: "092500", prev_pct: 10.02, d3_pct: 26.4, pct: 6.18 },
      { code: "002222", name: "早封科技", roles: ["昨日首封最早"], boards: 1, label: "首板", first_seal: "093112", prev_pct: 9.98, d3_pct: null, pct: -2.35 },
    ] },
    { tag: "算力", limit_up: 8, avg_pct: null, priced: 0, stocks: [
      { code: "300333", name: "缺价算力", roles: ["昨日最高板"], boards: 3, label: "5天3板", first_seal: null, prev_pct: null, d3_pct: null, pct: null },
    ] },
  ],
};

test("风向标的角色写成昨日的事实：最高板带板数标记，首封最早带时间", () => {
  assert.equal(vaneRoleText(VANE.themes[0]!.stocks[0]!), "最高板 4连板 · 首封最早 09:25");
  assert.equal(vaneRoleText(VANE.themes[0]!.stocks[1]!), "首封最早 09:31");
});

test("昨日风向标面板：每个题材一行汇总此刻平均，下面是昨日最高板、首封最早的票的昨日涨幅、近 3 日、此刻；缺的写「—」", async () => {
  await panels(async ({ text, load }) => {
    const { VanePanel } = await load("/src/verticals/finance/shortline/VanePanel.tsx");
    const out = text(createElement(VanePanel, { board: { view: boardView({ vane: block(VANE) }), error: null } }));
    assert.match(out, /2026-12-02 涨停最多的 2 个题材 · 2026-12-03 的表现/);
    assert.match(out, /个股\s*昨日角色\s*昨日涨幅\s*近 3 日\s*此刻/);
    assert.match(out, /机器人\s*昨日涨停 11 只 · 取到 10 只\s*此刻平均\s*\+3\.42%/);
    assert.match(out, /龙一股份\s*最高板 4连板 · 首封最早 09:25\s*\+10\.02%\s*\+26\.40%\s*\+6\.18%/);
    assert.match(out, /早封科技\s*首封最早 09:31\s*\+9\.98%\s*—\s*-2\.35%/, "近 3 日没算出来写「—」");
    assert.match(out, /算力\s*昨日涨停 8 只 · 取到 0 只\s*此刻平均\s*—/, "一只都没取到：平均写「—」，不写 0");
    assert.match(out, /缺价算力\s*最高板 5天3板\s*—\s*—\s*—/);
    assert.match(out, /不是地位评级/, "口径在 ⓘ 里");
    assert.match(out, /约每 15 秒刷新/);
    assert.doesNotMatch(out, /龙头|龙二|领涨|关注|买入|卖出|推荐/, "只写事实，不写评价和买卖措辞");

    const idleText = text(createElement(VanePanel, { board: { view: boardView({ vane: idle("还不知道上一个交易日是哪天（等题材涨停那一块取到）") }), error: null } }));
    assert.match(idleText, /还不知道上一个交易日是哪天/);
    const stale = text(createElement(VanePanel, { board: { view: boardView({ vane: block(VANE, { stale: true, reason: "腾讯报价超时" }) }), error: null } }));
    assert.match(stale, /最近一次没取到（腾讯报价超时），下面是 10:32:05 取到的/);
  });
});

test("注册表：四个面板都登记了；看板每个场景格子不重叠", async () => {
  assert.deepEqual(todayBoardIssues(), []);
  for (const id of ["breadth", "themes", "ranks", "vane"]) assert.equal(TODAY_PANELS.find(p => p.id === id)!.live, true, `${id} 只在看今天时刷新`);
  await panels(async ({ text, load }) => {
    const { TODAY_SCENE_DEFS } = await load("/src/verticals/finance/immersive/TodayImmersive.tsx");
    const tiles = TODAY_SCENE_DEFS.flatMap((s: { tiles: { key: string; render: (c: unknown) => ReactNode }[] }) => s.tiles) as { key: string; render: (c: unknown) => ReactNode }[];
    const poll = { data: null, live: true, error: null, refresh() {} };
    const ctx = { mode: "live", poll, r: null, intraday: { state: "loading" }, frame: null, replay: null, stage: "live", themes: { view: null, error: null }, positions: { view: null, error: null }, board: { view: boardView({ themes: block(THEMES), ranks: block(ranks(true)), vane: block(VANE) }), error: null } };
    const seen = Object.fromEntries(["breadth", "themes", "ranks", "vane"].map(id => [id, text(tiles.find(t => t.key === id)!.render(ctx))]));
    assert.match(seen.breadth!, /此刻成交额/);
    assert.match(seen.themes!, /机器人/);
    assert.match(seen.ranks!, /涨幅榜/);
    assert.match(seen.vane!, /龙一股份/);
    // 回放（时点快照那一路没有这四块的逐分钟记录）：原地写「这块不支持回放」和原因，不拿实时读数冒充
    const replay = { date: "2026-11-28", minute: 630, clock: "10:30", source: null, channels: ["intraday"], pinned: true };
    for (const id of ["breadth", "themes", "ranks", "vane"]) {
      const off = text(tiles.find(t => t.key === id)!.render({ ...ctx, mode: "replay", replay }));
      assert.match(off, /这块不支持回放 回放的记录里没有涨跌分布、题材和排名。/);
      assert.doesNotMatch(off, /机器人|龙一股份|此刻成交额/);
    }
  });
});
