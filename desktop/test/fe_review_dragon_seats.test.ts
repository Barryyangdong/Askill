// 龙虎榜席位：游资只算对照表里的知名游资营业部，量化、拉萨天团另计；每只股票能看全部买卖席位；读数写明哪些没算。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const DAY = "2026-12-16";
const flow = (net: number | null, seats: object[] = []) => ({ buy: net === null ? null : Math.max(net, 0), sell: net === null ? null : Math.max(-net, 0), net, seats });
const seat = (name: string, full: string, side: string, buy: number, sell: number) => ({ name, seat: full, code: "1", side, buy, sell, net: buy - sell });
const zhang = seat("章盟主", "国泰海通证券股份有限公司上海长宁区江苏路证券营业部", "buy", 9e7, 1e7);
const lhasa = seat("拉萨天团", "东方财富证券股份有限公司拉萨团结路第一证券营业部", "both", 5e7, 4e7);
const quant = seat("量化", "中国国际金融股份有限公司上海分公司", "sell", 1e7, 6e7);
const inst = seat("机构专用", "机构专用", "buy", 7e7, 0);
const north = seat("深股通专用", "深股通专用", "sell", 2e7, 5e7);
const plain = seat("高盛(中国)证券有限责任公司上海浦东新区世纪大道证券营业部", "高盛(中国)证券有限责任公司上海浦东新区世纪大道证券营业部", "buy", 3e7, 0);
const base = { board: "SH", pct: 10, span: 1, reason: "日涨幅偏离值达到7%的前5只证券", amount: 2e9, seat_complete: true, seat_state: "ok" };
const full = { ...base, symbol: "600001", name: "全类股", total: flow(6e7),
  hot: flow(8e7, [zhang]), institution: flow(7e7, [inst]), northbound: flow(-3e7, [north]), quant: flow(-5e7, [quant]), retail: flow(1e7, [lhasa]), other: flow(3e7, [plain]) };
const retailOnly = { ...base, symbol: "600002", name: "散户股", total: flow(1e7),
  hot: flow(0), institution: flow(0), northbound: flow(0), quant: flow(0), retail: flow(1e7, [lhasa]), other: flow(0) };
const loose = { ...base, symbol: "600003", name: "对不上股", total: flow(2e7), seat_complete: false, seat_state: "incomplete",
  hot: flow(null, [zhang]), institution: flow(null), northbound: flow(null), quant: flow(null), retail: flow(null), other: flow(null) };
const byInvestor = { ...base, symbol: "600004", name: "类别股", span: null, reason: "严重异常波动", total: flow(5e7), seat_complete: false, seat_state: "by_investor",
  hot: flow(null), institution: flow(null), northbound: flow(null), quant: flow(null), retail: flow(null), other: flow(null) };
const catalog = [
  { kind: "hot", label: "作手新一", seats: ["国泰海通证券股份有限公司南京太平南路证券营业部", "国泰海通证券股份有限公司武汉紫阳东路证券营业部"], basis: ["每日经济新闻 2026-01-23", "财联社 2026-02-05"] },
  { kind: "quant", label: "量化", seats: ["华泰证券股份有限公司总部"], basis: ["每日经济新闻 2025-01-08"] },
  { kind: "retail", label: "拉萨天团", seats: [], rule: "东方财富证券在西藏的各营业部" },
  { kind: "institution", label: "机构专用", seats: [], rule: "交易所披露为「机构专用」的席位" },
];

async function load(r: Renderer) {
  const mod = await r.load(`${F}/components/ReviewDragon.tsx`);
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (component: unknown, props: object, client = r.queryClient()) =>
    r.html(() => createElement(MemoryRouter, null, createElement(component as ComponentType<any>, props)), {}, { client });
  return { mod, html };
}

test("游资榜只列榜上有知名游资席位的股票；量化、拉萨天团、北向各自成榜，不混进游资", async () => {
  await withRenderer(async r => {
    const { mod } = await load(r);
    const rows = [full, retailOnly, loose, byInvestor];
    const names = (tab: string) => mod.tabRows(rows, tab).map((row: { name: string }) => row.name);
    assert.deepEqual(names("hot"), ["全类股", "对不上股"], "只有拉萨席位的股票不进游资榜");
    assert.deepEqual(names("retail"), ["全类股", "散户股"]);
    assert.deepEqual(names("quant"), ["全类股"]);
    assert.deepEqual(names("northbound"), ["全类股"]);
    assert.deepEqual(names("institution"), ["全类股"]);
    assert.deepEqual(names("joint"), ["全类股"], "游资、机构同向才进合力榜；对不上账的没有净额，不进");
    assert.deepEqual(names("total"), ["全类股", "散户股", "对不上股", "类别股"]);
    assert.equal(mod.shortSeat("国泰海通证券股份有限公司上海长宁区江苏路证券营业部"), "国泰海通 上海长宁区江苏路");
    assert.equal(mod.shortSeat("中国国际金融股份有限公司上海分公司"), "中国国际金融 上海分公司");
    assert.equal(mod.shortSeat("机构专用"), "机构专用");
  });
});

test("明细卡：写明几只有认得出的游资席位、几只对不上账；合力榜的游资席位写俗称，每行能点开全部席位", async () => {
  await withRenderer(async r => {
    const { mod, html } = await load(r);
    const client = r.queryClient();
    client.setQueryData(mod.dragonQuery.key(DAY), { date: DAY, rows: [full, retailOnly, loose, byInvestor], estimates: [], gaps: [], catalog,
      source: "东方财富龙虎榜公开披露 · 游资、量化、拉萨天团按营业部席位对照表认，是市场俗称，不是交易所披露的身份" });
    const out = html(mod.ReviewDragon, { day: DAY, only: "seats" }, client), text = textOf(out);
    assert.match(text, /2 \/ 4 只 ?有认得出的游资席位/);
    assert.match(text, /席位对照表/);
    assert.match(text, /1 只单日榜的席位明细缺或和汇总对不上，各项合计没算它们/, "按投资者类别披露的多日榜不算在内");
    for (const tab of ["游机合力榜", "游资榜", "机构榜", "北向榜", "量化榜", "拉萨天团", "席位路径", "总榜"]) assert.ok(text.includes(tab), tab);
    assert.match(text, /全类股 600001/);
    assert.match(text, /章盟主 \+8,000 万/, "游资席位标的是市场俗称和它的净额");
    // 席位单列一行：游资写是谁，机构写几家（不把「机构专用」逐个重复）；不再占两列把表撑宽
    assert.match(text, /游资 章盟主 \+8,000 万/);
    assert.match(text, /机构 1 家 \+7,000 万/);
    assert.doesNotMatch(text, /机构专用/);
    assert.match(text, /涨跌幅 游资净买 机构净买 合计净买 席位/);
    assert.match(out, /aria-label="全类股的全部席位"[^>]*|aria-expanded="false"[^>]*aria-label="全类股的全部席位"/);
    assert.match(text, /是市场俗称，不是交易所披露的身份/);
    assert.doesNotMatch(text, /公开名录匹配|T王/);
  });
});

test("点开一只股票：买方、卖方席位照披露全部列出，认得出的标上类别，没标签的营业部照原名", async () => {
  await withRenderer(async r => {
    const { mod, html } = await load(r);
    const text = textOf(html(mod.SeatDetail, { row: full }));
    assert.match(text, /买方席位 · 4 家/);
    assert.match(text, /卖方席位 · 3 家/);
    const buy = text.slice(text.indexOf("买方席位"), text.indexOf("卖方席位")), sell = text.slice(text.indexOf("卖方席位"));
    for (const part of ["章盟主 国泰海通 上海长宁区江苏路", "机构专用", "拉萨天团 东方财富 拉萨团结路第一", "高盛(中国) 上海浦东新区世纪大道"]) assert.ok(buy.includes(part), `买方：${part}`);
    for (const part of ["量化 中国国际金融 上海分公司", "深股通专用", "拉萨天团 东方财富 拉萨团结路第一"]) assert.ok(sell.includes(part), `卖方：${part}`);
    assert.ok(!sell.includes("章盟主"), "只在买方前五的不列进卖方");
    assert.ok(buy.indexOf("章盟主") < buy.indexOf("机构专用") && buy.indexOf("机构专用") < buy.indexOf("拉萨天团"), "按买入额从大到小");
    assert.match(textOf(html(mod.SeatDetail, { row: loose })), /席位明细加起来和这条榜的买卖额对不上，游资、机构等各项合计没有算它/);
    assert.match(textOf(html(mod.SeatDetail, { row: byInvestor })), /按投资者类别披露的（自然人、机构、沪深股通各自的合计），没有营业部席位/);
    assert.match(textOf(html(mod.SeatDetail, { row: { ...byInvestor, seat_state: "none" } })), /没有取到这只股票的席位明细/);
  });
});

test("对照表：每个营业部带自己的出处；按规则认的写规则；哪些算进游资写明", async () => {
  await withRenderer(async r => {
    const { mod } = await load(r);
    const groups = mod.catalogGroups(catalog) as { kind: string; title: string; lines: { label: string; text: string }[] }[];
    assert.deepEqual(groups.map(group => group.title), ["游资（只有这些算进游资）", "量化（另计，不算进游资）", "拉萨天团（另计，不算进游资）", "机构"]);
    assert.deepEqual(groups.map(group => group.kind), ["hot", "quant", "retail", "institution"]);
    assert.equal(groups[0]!.lines[0]!.text, "国泰海通 南京太平南路（每日经济新闻 2026-01-23）、国泰海通 武汉紫阳东路（财联社 2026-02-05）");
    assert.equal(groups[1]!.lines[0]!.text, "华泰 总部（每日经济新闻 2025-01-08）");
    assert.equal(groups[2]!.lines[0]!.text, "东方财富证券在西藏的各营业部");
  });
});

test("趋势卡：四格读数有北向；量化、拉萨天团单列一行写明不算进游资；有没算进去的股票写明几只", async () => {
  await withRenderer(async r => {
    const { mod, html } = await load(r);
    const cell = { turnover: { diff_yi: 1, pct: 5 }, net: { diff_yi: 0.5, pct: null } };
    const g = (net: number | null) => ({ turnover: net === null ? null : 9e9, net });
    const render = (today: object, change: object | null = { prev_date: "2026-12-15", total: cell, hot: cell, institution: cell, northbound: cell }) => {
      const client = r.queryClient();
      client.setQueryData(mod.dragonQuery.key(DAY), { date: DAY, rows: [], estimates: [], gaps: [], source: "东方财富" });
      client.setQueryData(mod.trendQuery.key(DAY), { date: DAY, gaps: [], source: "东方财富", estimates: [], notes: [], change,
        series: [{ date: "2026-12-15", uncounted: 0, total: g(1e8), hot: g(1e8), institution: g(1e8), northbound: g(1e8), quant: g(1e8), retail: g(1e8) }, { date: DAY, ...today }] });
      return textOf(html(mod.ReviewDragon, { day: DAY, only: "trend" }, client));
    };
    const text = render({ uncounted: 0, total: g(5e8), hot: g(-2.2e8), institution: g(2.05e8), northbound: g(-1.3e7), quant: g(-1.2e7), retail: g(-4.8e7) });
    for (const label of ["总榜净额", "游资净额", "机构净额", "北向净额"]) assert.ok(text.includes(label), label);
    assert.match(text, /游资净额 净卖 −2\.2 亿/);
    assert.match(text, /不算进游资： ?量化席位 −1,200 万 · 拉萨天团 −4,800 万/);
    assert.doesNotMatch(text, /对不上/);
    assert.match(render({ uncounted: 2, total: g(5e8), hot: g(1e8), institution: g(1e8), northbound: g(1e8), quant: g(1e7), retail: g(1e7) }),
      /2 只单日榜的席位明细缺或和汇总对不上，游资、机构、北向这几项没算它们/);
    // 一只对得上的都没有（东财没取到、用的交易所原文）：这几项没有数，不写成「漏了几只」，也不写成 0
    const none = render({ uncounted: 48, total: g(null), hot: g(null), institution: g(null), northbound: g(null), quant: g(null), retail: g(null) }, null);
    assert.match(none, /这一天没有取到可用的席位明细，游资、机构、北向这几项没有数/);
    assert.match(none, /游资净额 —/);
    assert.doesNotMatch(none, /不算进游资/);
  });
});

test("上榜原因写短：交易所各种写法归到同一句，几天累计的写明几天；认不出来的照原文", async () => {
  await withRenderer(async r => {
    const { mod } = await load(r);
    for (const [raw, short] of [
      ["日涨幅偏离值达到7%的前5只证券", "涨幅偏离 7%"],
      ["有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券", "涨幅偏离 7%"],
      ["有价格涨跌幅限制的日收盘价格跌幅偏离值达到7%的前五只证券", "跌幅偏离 7%"],
      ["有价格涨跌幅限制的日收盘价格涨幅达到15%的前五只证券", "涨幅 15%"],
      ["日换手率达到20%的前5只证券", "换手 20%"],
      ["当日换手率达到20%的前5只股票", "换手 20%"],
      ["日振幅值达到15%的前5只证券", "振幅 15%"],
      ["有价格涨跌幅限制的日价格振幅达到15%的前五只证券", "振幅 15%"],
      ["当日收盘价跌幅达到-20%的前5只股票", "跌幅 20%"],
      ["连续三个交易日内，涨幅偏离值累计达到20%的证券", "3 日涨幅偏离 20%"],
      ["非S证券连续三个交易日内收盘价格跌幅偏离值累计达到20%的证券", "3 日跌幅偏离 20%"],
      ["有价格涨跌幅限制的连续10个交易日内收盘价格跌幅偏离值累计达到-50%的证券", "10 日跌幅偏离 50%"],
      ["严重异常期间日收盘价格涨幅偏离值累计达到100%的证券", "异常期间涨幅偏离 100%"],
      ["北交所股票连续3个交易日内日收盘价涨跌幅偏离值累计达到+40%(-40%)", "北交所股票连续3个交易日内日收盘价涨跌幅偏离值累计达到+40%(-40%)"],
      ["连续10个交易日内3次出现同负向异常波动的证券", "连续10个交易日内3次出现同负向异常波动的证券"],
      ["无价格涨跌幅限制的证券", "无价格涨跌幅限制的证券"],
      ["退市整理期", "退市整理期"], ["", ""],
    ]) assert.equal(mod.shortReason(raw), short, raw);
    assert.equal(mod.shortReason(undefined), "");
  });
});

test("席位还没按现在的对照表重新取到的那天：只列总榜并写明，不出按席位分的榜，也不说「没有游资席位」", async () => {
  await withRenderer(async r => {
    const { mod, html } = await load(r);
    const client = r.queryClient();
    const bare = { ...full, seat_complete: false, seat_state: "none", hot: flow(null), institution: flow(null), northbound: flow(null), quant: flow(null), retail: flow(null), other: flow(null) };
    const old = { date: DAY, rows: [bare], estimates: [], stale_labels: true, source: "东方财富", catalog,
      gaps: [`${DAY} 的席位还没按现在的对照表重新取到，这一天只有总榜。`] };
    // 后台正在换(stale):说正在取、会自己补上,不用警告色;没换成的才说没取到
    client.setQueryData(mod.dragonQuery.key(DAY), { ...old, stale: true });
    const busy = html(mod.ReviewDragon, { day: DAY, only: "seats" }, client);
    assert.match(textOf(busy), /席位正在重新取，取到自动补上，先看总榜。/);
    assert.doesNotMatch(textOf(busy), /各榜先不列/);
    client.setQueryData(mod.dragonQuery.key(DAY), old);
    const text = textOf(html(mod.ReviewDragon, { day: DAY, only: "seats" }, client));
    assert.doesNotMatch(text, /席位正在重新取/);
    // 席位表没取全的那天一样只列总榜，不说「几只有认得出的游资席位」
    client.setQueryData(mod.dragonQuery.key(DAY), { ...old, stale_labels: undefined, seats_missing: true, gaps: ["买入席位表暂未取得"] });
    const half = textOf(html(mod.ReviewDragon, { day: DAY, only: "seats" }, client));
    assert.match(half, /这一天的席位表没取全，游资、机构、北向等各榜先不列，只有总榜。/);
    assert.doesNotMatch(half, /游机合力榜|有认得出的游资席位|没有游资|对不上/);
    assert.match(text, /这一天的席位还没按现在的对照表重新取到，游资、机构、北向等各榜先不列，只有总榜。/);
    assert.match(text, /席位路径 总榜/);
    assert.doesNotMatch(text, /游机合力榜|游资榜|机构榜|北向榜|量化榜|有认得出的游资席位|没有游资|对不上/);
    assert.match(text, /全类股 600001/, "总榜照列");
    assert.match(text, /\+6,000 万/, "总榜的净额照写");
  });
});

test("趋势和席位在同一个面板里：说明只有一处（两段口径都在里面），来源只写一次", async () => {
  await withRenderer(async r => {
    const { mod, html } = await load(r);
    const g = (net: number) => ({ turnover: 9e9, net });
    const client = r.queryClient();
    client.setQueryData(mod.dragonQuery.key(DAY), { date: DAY, rows: [full], estimates: [], gaps: [], catalog, source: "东方财富龙虎榜公开披露" });
    client.setQueryData(mod.trendQuery.key(DAY), { date: DAY, gaps: [], source: "东方财富龙虎榜公开披露", estimates: [], notes: [], change: null,
      series: [{ date: DAY, uncounted: 0, total: g(5e8), hot: g(1e8), institution: g(1e8), northbound: g(1e8), quant: g(1e7), retail: g(1e7) }] });
    const out = html(mod.ReviewDragon, { day: DAY }, client), text = textOf(out);
    assert.equal(out.match(/<summary>说明<\/summary>/g)?.length, 1);
    assert.match(out, /缺值处断线。合力榜列出游资和机构同向净买入或同向净卖出的股票。.*游资只算席位对照表里的知名游资营业部/);
    assert.equal(text.match(/来源 东方财富龙虎榜公开披露/g)?.length, 1);
    assert.ok(text.indexOf("成交额", text.indexOf("龙虎榜成交趋势")) < text.indexOf("总榜净额"), "净额 / 成交额的切换在它管的读数上面");
  });
});
