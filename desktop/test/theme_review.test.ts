import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { buildLineBook, type LineDay } from "../../orchestrator/src/finance/shortline/theme_lines.ts";
import { lineMatrix } from "../src/verticals/finance/shortline/themeMatrix.ts";

const data = JSON.parse(readFileSync(new URL("./fixtures/shortline-2026-10-09.json", import.meta.url), "utf8"));
const done = (result: unknown) => ({state: "done", result, status: "ok", why: ""});
/** 2026-12-18 至 12-24 五个交易日收盘后的真实涨停名单 */
const real = JSON.parse(readFileSync(new URL("./fixtures/theme-lines-2026-12.json", import.meta.url), "utf8")) as {
  days: { date: string; total: number; unknown: number; stocks: [string, string, number, string | null, string][] }[];
};
const realDays = (): LineDay[] => real.days.map(d => ({ date: d.date, available: true, total: d.total, unknown: d.unknown,
  stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first, tags: tags ? tags.split("+") : [] })) }));
const matrixOf = (days: LineDay[], why = "这天的涨停原因没取到") => done(lineMatrix(buildLineBook(days), true, () => why));

test("题材复盘自定义：格局条可隐藏，目录与章节同序，首个可见章节高亮，未选章节不渲染", async () => {
  await withRenderer(async r => {
    const { ThemeWorkspace } = await r.load("/src/verticals/finance/shortline/ThemeWorkspace.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const render = (order?: string[]) => r.html(() => createElement(MemoryRouter, { initialEntries: ["/shortline/themes?theme=固态电池"] },
      createElement(AiPageProvider, {}, createElement(ThemeWorkspace, { day: data.date, panelLayout: order && { order, overview: false, wide: [] } }))), {});
    const chapters = (html: string) => [...html.matchAll(/data-chapter="([^"]+)"/g)].map(m => m[1]);
    const normal = render();
    assert.match(normal, /aria-label="题材格局"/);
    assert.deepEqual(chapters(normal), ["trend", "members", "drivers", "news", "outlook"]);
    const custom = render(["drivers", "members", "drivers", "removed"]);
    assert.doesNotMatch(custom, /aria-label="题材格局"|梯队与走势|题材消息|预期与实测/);
    assert.match(custom, /data-nav="drivers" aria-current="location"/);
    assert.deepEqual([...custom.matchAll(/data-nav="([^"]+)"/g)].map(m => m[1]), ["drivers", "members"]);
    assert.deepEqual(chapters(custom), ["drivers", "members"]);
    assert.match(textOf(custom), /驱动线索.*成分股.*驱动线索.*成分股.*当日涨停.*历史活跃股/);
    assert.match(custom, /aria-label="题材导航"/);
    assert.doesNotMatch(render(["news"]), /股票样本范围/);
  });
});

test("成分股从高板往下分层排，看封得早不早、牢不牢；点股票打开个股抽屉", async () => {
  await withRenderer(async r => {
    const { ThemeMembers } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const html = r.html(ThemeMembers, {
      cell: {date: data.date, tag: "固态电池"}, reviewDay: data.date,
      themes: done(data.themes), ladder: done(data.ladder),
    });
    // 三只都是真实样本：4 板一只在最上面，2 板两只按首封先后
    assert.match(textOf(html), /4 板 1 只 紫竹高科 002058 · 最早封板 4板 09:25 .*2 板 2 只 雄韬股份 002733 2板 09:31 .*丰元股份 002805 · 成交最大 2板 09:36 1 0.88亿 6.1亿/);
    assert.match(html, /aria-label="打开紫竹高科的个股抽屉"/);
    assert.doesNotMatch(html, /aria-expanded|href="\/workbench/);
    for (const title of ["板位", "首封", "开板", "封单", "成交额", "流通值", "10日", "20日"]) assert.ok(html.includes(`aria-label="按${title}排序"`), title);
    // 都涨停了，收盘价和涨跌幅不占地方
    assert.doesNotMatch(html, /按收盘排序|按涨跌幅排序/);
    assert.match(html, /aria-sort="descending"[^>]*><button[^>]*aria-label="按板位排序"/);
  });
});

test("管理目录按复盘日、题材来源和股票代码归并", async () => {
  await withRenderer(async r => {
    const { reviewSources } = await r.load("/src/verticals/finance/shortline/ThemeWorkspace.tsx");
    const sample = {date: "2026-11-20", groups: [{industry: "半导体", stocks: [
      {symbol: "SH600001", name: "样本甲", tags: ["半导体", "芯片"]},
      {symbol: "600001.SH", name: "样本甲", tags: ["芯片"]},
    ]}]};
    const catalog = reviewSources(sample, sample.date) as {name: string; parent:string; stocks: {code:string}[]}[];
    assert.equal(catalog.length, 3);
    assert.equal(new Set(catalog.filter(t => t.name === "半导体").map(t => t.parent)).size, 2);
    assert.deepEqual(catalog.find(t => t.name === "芯片")?.stocks.map(s => s.code), ["600001"]);
    assert.deepEqual(reviewSources(sample, "2026-11-19"), []);
    // 几种写法并成的线也能整条拿来管理；和线同名的单个写法让位
    const { withLines, historyStep } = await r.load("/src/verticals/finance/shortline/ThemeWorkspace.tsx");
    // 手机上点进详情多记一条，系统返回就回到列表；在详情里换天、换题材不再多记；换到题材管理时这个记号不带过去
    assert.deepEqual(historyStep(null, true, true), { replace: false, state: { themeDetail: true } });
    assert.deepEqual(historyStep({ journey: 1, themeDetail: true }, true, false), { replace: true, state: { journey: 1, themeDetail: true } });
    assert.deepEqual(historyStep({ journey: 1, themeDetail: true }, false, false), { replace: false, state: { journey: 1 } });
    assert.deepEqual(historyStep(null, true, false), { replace: true, state: {} });
    const topics = "同花顺涨停题材";
    const merged = withLines([{ parent: topics, name: "机器人", stocks: [{ code: "1", name: "甲" }] }, { parent: "东财涨停行业", name: "机器人", stocks: [] }], buildLineBook(realDays())) as { parent: string; name: string; stocks: unknown[] }[];
    assert.deepEqual(merged.filter(t => t.name === "机器人").map(t => [t.parent, t.stocks.length]), [[topics, 36], ["东财涨停行业", 0]]);
  });
});

test("历史活跃股与当日样本各看各的，写明最近哪天涨停、哪几天不全", async () => {
  await withRenderer(async r => {
    const { ThemeMembers } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const html = r.html(ThemeMembers, {
      cell:{date:data.date,tag:"固态电池"}, reviewDay:data.date,
      themes:done(data.themes), ladder:done(data.ladder),
      history:{members:[{code:"600000",name:"往期成员",lastHit:"2026-10-08",hitDays:2,maxBoards:3}],
        loading:false,availableDays:["2026-10-08"],missingDays:[data.date]},
    });
    assert.match(textOf(html), /看了 1 个交易日 · 涨停过的 1 只 1 天的涨停名单或原因不全，可能少列/);
    assert.match(textOf(html), /往期成员 600000 · 10-08 涨停，共 2 天/);
    assert.match(html, /按涨跌幅排序/);
    assert.doesNotMatch(textOf(html), /紫竹高科/);
  });
});

test("复盘股票区只用自管角色分核心股，匿名成员留在其他组", async () => {
  await withRenderer(async r => {
    const { ThemeMembers } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const html = r.html(ThemeMembers, {
      cell:{date:data.date,tag:"自管题材"}, reviewDay:data.date,
      themes:done(data.themes), ladder:done(data.ladder),
      managed:{id:"local:1",name:"自管题材",members:[
        {code:"000001",name:"普通成员"}, {code:"600000",name:"用户标记",role:"领涨"},
      ]},
    });
    assert.match(textOf(html), /自管成分名单 · 2 只，当天涨停 0 只.*核心股票 用户标记 领涨 600000.*其他成分股 普通成员 000001/);
  });
});

test("矩阵一行一条线：几只、龙头几板、状态；零星一只的收起来，公司自己的事另放", async () => {
  await withRenderer(async r => {
    const { ThemeRotationSection } = await r.load("/src/verticals/finance/shortline/ThemeRotationPanel.tsx");
    const book = buildLineBook(realDays());
    const props = { p: matrixOf(realDays()), onSelect: () => {}, search: book.search, scores: {"2026-12-23": 38}, expectation: () => undefined };
    const html = r.html(ThemeRotationSection, {...props, selected: {date: "2026-12-24", tag: "机器人"}}), t = textOf(html);
    assert.match(html, /aria-label="题材轮动矩阵"/);
    assert.match(t, /机器人 广东鸿图 3 板 · 连续 5 天以上 7 21 10 4 36 量子科技 东信和平 2 板 · 连续 2 天 3 10 · 2 3 算力 德豪润达 2 板 · 连续 5 天以上 4 6 1 3 3/);
    assert.match(t, /公司自己的事和属性，不算方向 央企/);
    assert.match(t, /只有 1 只的 16 条/);
    assert.match(html, /aria-expanded="false"[^>]*>(?:(?!<\/button>).)*只有 1 只的/);
    // 选中的题材和交易日两个方向都标出来，日期列标当天
    assert.match(html, /aria-pressed="true" aria-label="查看题材 机器人（2026-12-24）"/);
    assert.match(html, /aria-pressed="true" aria-label="2026-12-24 机器人，36 只涨停，查看样本"/);
    assert.match(html, /aria-current="date"[^>]*>12-24/);
    assert.match(html, /<thead[\s\S]+市场阶段[\s\S]+退潮[\s\S]+<\/thead>/);
    // 0 只的格子不能点
    assert.doesNotMatch(html, /aria-label="2026-12-22 量子科技/);
    assert.match(html, /aria-label="搜索题材或股票"/);
    assert.match(html, /aria-label="矩阵读数"/);
    assert.doesNotMatch(html, />有涨停天数<|>今天板数最高的</, "统计列默认收着");
    // 选中的正好是收着的那一条：展开给人看
    const minor = book.rows.find(x => x.minor && x.today === 1)!.tag;
    assert.match(r.html(ThemeRotationSection, {...props, selected: {date: "2026-12-24", tag: minor}}), /aria-expanded="true"[^>]*>(?:(?!<\/button>).)*只有 1 只的/);
  });
});

test("退潮那天看得出哪几条线退下了；换样本日后题材名仍带着那天", async () => {
  await withRenderer(async r => {
    const { ThemeRotationSection } = await r.load("/src/verticals/finance/shortline/ThemeRotationPanel.tsx");
    const p = matrixOf(realDays().slice(0, 3)); // 12-21 涨停 86 只，12-22 只剩 31 只
    const html = r.html(ThemeRotationSection, { p, onSelect: () => {}, selected: {date: "2026-12-21", tag: "网络安全"} }), t = textOf(html);
    assert.match(t, /昨天有 2 只以上，今天没了或只剩 1 只 网络安全 昨天 20 只 ，今天只剩 1 只 2 20 1 量子科技 昨天 10 只 ，今天没有/);
    // 窄的地方只留「昨天 20 只」：后半句收起来（heat-run），格子里已经有今天的数
    assert.match(html, /昨天 20 只<span class="heat-run">，今天只剩 1 只<\/span>/);
    assert.match(html, /昨天 10 只<span class="text-down heat-run">，今天没有<\/span>/);
    assert.match(html, /aria-label="查看题材 网络安全（2026-12-21）"/);
    assert.match(html, /aria-label="查看题材 机器人（2026-12-21）"/);
    assert.match(html, /aria-pressed="true" aria-label="2026-12-21 网络安全，20 只涨停，查看样本"/);
  });
});

test("某天没取到画「—」并写明，不画成 0；还在取、整块没取到各有各的说法", async () => {
  await withRenderer(async r => {
    const { ThemeRotationSection } = await r.load("/src/verticals/finance/shortline/ThemeRotationPanel.tsx");
    const show = (props: object) => textOf(r.html(ThemeRotationSection, props));
    const gap = realDays().map(d => d.date === "2026-12-22" ? { ...d, available: false, stocks: [] } : d);
    const t = show({ p: matrixOf(gap) });
    assert.match(t, /12-22 没取到/);
    assert.match(t, /12-22 没取到，那几列画「—」，不是 0。/);
    assert.match(t, /机器人 广东鸿图 3 板 · 连续 2 天以上 7 21 — 4 36/);
    assert.match(show({ p: matrixOf(gap, "还在取") }), /12-22 还在取/);
    // 有涨停股缺原因的那天：没出现的题材画「—」（可能有），出现的只数是下限
    const part = realDays().map(d => d.date === "2026-12-24" ? { ...d, unknown: 2 } : d);
    const t2 = show({ p: matrixOf(part) });
    assert.match(t2, /12-24 62 缺原因 2/);
    assert.match(t2, /12-24 有涨停股缺原因，只数是下限。/);
    assert.doesNotMatch(show({ p: matrixOf(realDays()) }), /缺原因|没取到/);
    assert.match(show({ p: { state: "loading" } }), /加载中/);
    assert.match(show({ p: { state: "done", status: "failed", result: null, why: "同花顺超时" } }), /题材轮动没取到 数据源响应超时 (重试 )?不代表没有。 详情 同花顺超时/);
    const none = realDays().map(d => d.date === "2026-12-24" ? { ...d, available: false, stocks: [] } : d);
    assert.match(show({ p: matrixOf(none) }), /题材轮动没算出来：这天的涨停原因没取到/);
  });
});

test("题材目录：当天每条线带只数和龙头；搜股票能找到它在哪条线里", async () => {
  await withRenderer(async r => {
    const { ThemeDirectory } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const book = buildLineBook(realDays());
    const t = textOf(r.html(ThemeDirectory, { library: [{ id: "local:1", name: "自管一组", members: [] }], book, name: "机器人", busy: false, onPick: () => {} }));
    assert.match(t, /题材库 自管一组 当天的题材 · \d+ 条 机器人 广东鸿图 3 板 · 连续 5 天以上 36 量子科技/);
    assert.doesNotMatch(t, /AI应用/, "当天没有的不列，搜得到");
    assert.match(textOf(r.html(ThemeDirectory, { library: [], book: null, name: "", busy: true, onPick: () => {} })), /正在读取目录/);
  });
});

test("自管题材与同名市场标签使用各自成员名单", async () => {
  await withRenderer(async r => {
    const { ThemeMembers } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => createElement(MemoryRouter, {}, createElement(ThemeMembers, {
      cell: {date: data.date, tag: "固态电池"}, reviewDay: data.date,
      themes: done(data.themes), ladder: done(data.ladder),
      managed: { id: "local:1", name: "固态电池", members: [{code:"000001", name:"样本股票"}] },
    })), {});
    assert.match(textOf(html), /样本股票 000001/);
    assert.doesNotMatch(textOf(html), /紫竹高科/);
  });
});

test("成分按同一天的天梯认：并进来的标签都算，名字像的不算；天梯不是那天的不用", async () => {
  await withRenderer(async r => {
    const { ThemeMembers } = await r.load("/src/verticals/finance/shortline/ThemeReview.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const date = data.date;
    const themes = {...data.themes, tree: {...data.themes.tree, themes: []}};
    const render = (tag: string, tree: unknown, ladder: unknown, tags?: string[]) => r.html(() => createElement(MemoryRouter, {},
      createElement(ThemeMembers, {cell:{date,tag}, tags, reviewDay:date, themes:done(tree),ladder:done(ladder)})), {});
    const count = (html: string) => (html.match(/data-member="002058"/g) || []).length;
    assert.equal(count(render("固态电池", themes, data.ladder)), 1, "事件树只列前十，十名以外照样有成分");
    assert.equal(count(render("固态电池", data.themes, data.ladder)), 1, "两边都有只列一次");
    assert.equal(count(render("固态", themes, data.ladder)), 0);
    assert.equal(count(render("电池", themes, data.ladder, ["固态电池", "锂电池"])), 1, "一条线认它并进来的每个标签");
    assert.match(textOf(render("固态电池", themes, {...data.ladder, date:"2026-10-08"})), /10-09 没有归到「固态电池」的涨停股。点「历史活跃股」看这几天涨停过的。/);
    assert.match(textOf(r.html(() => createElement(MemoryRouter, {}, createElement(ThemeMembers,
      {cell:{date,tag:"固态电池"}, reviewDay:date, themes:done(themes), ladder:{state:"loading"}})), {})), /正在读取这天的涨停股/);
  });
});
