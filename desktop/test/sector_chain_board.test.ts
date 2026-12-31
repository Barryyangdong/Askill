// 产业链「盘面」：把后端数好的读数摆出来。渲染出来断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

const stat = (o: Record<string, unknown> = {}) => ({ stocks: 0, priced: 0, up: 0, down: 0, limit_up: 0, limit_down: 0, broke: 0, halted: 0, avg_pct: null, highest: 0, ...o });
const stock = (code: string, name: string, o: Record<string, unknown> = {}) => ({
  code, name, pct: 0, limit: null, boards: 0, first_seal: null, broke: false, halted: false, cap_yi: null, recent: null,
  reasons: [], roles: [], facts: [], segments: [], ...o,
});
const DAYS = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"];
const trend = (...n: (number | null)[]) => DAYS.map((date, i) => ({ date, limit_up: n[i] ?? null }));

const QIN = stock("000837", "秦川机床", { pct: 10.02, limit: "up", boards: 3, first_seal: "09:34", recent: 3, reasons: ["人形机器人", "精密减速器"], roles: ["龙一"], facts: ["链上最高 3 板", "首封最早 09:34"], segments: ["减速器", "执行器与丝杠"] });
const FEI = stock("000026", "飞亚达", { pct: 10.0, limit: "up", boards: 2, first_seal: "09:41", reasons: ["人形机器人"], roles: ["龙二"], segments: ["减速器"] });
const SI = stock("301550", "斯菱智驱", { pct: 14.3, roles: ["领涨"], facts: ["未涨停里涨幅第一"], segments: ["减速器"] });
const ZHA = stock("002001", "某某股份", { pct: 4.2, broke: true });
const TING = stock("600001", "停牌股份", { pct: null, halted: true });

const BODY = {
  available: true, reason: null, date: "2026-12-24", live: false, as_of: null,
  universe: { date: "2026-12-24", source: "东财概念板块、申万行业" }, source: "收盘读数来自回测面板", days: DAYS,
  chains: [
    { key: "humanoid", stocks: 481, limit_up: 22, limit_down: 0, up: 418, down: 57, priced: 480, highest: 3, avg_pct: 3.24, top_segment: { name: "减速器", limit_up: 10 } },
    { key: "ai-computing", stocks: 300, limit_up: 3, limit_down: 1, up: 120, down: 170, priced: 300, highest: 1, avg_pct: -0.4, top_segment: { name: "服务器", limit_up: 2 } },
    { key: "hbm", stocks: 60, limit_up: 0, limit_down: 0, up: 20, down: 38, priced: 60, highest: 0, avg_pct: -0.8, top_segment: null },
  ],
  chain: {
    key: "humanoid", umbrella: [{ name: "人形机器人", code: "BK1184", members: 481 }], missing: [],
    totals: stat({ stocks: 481, priced: 480, up: 418, down: 57, limit_up: 22, limit_down: 3, broke: 6, halted: 1, avg_pct: 3.24, highest: 3 }),
    trend: trend(4, 8, 2, 1, 22),
    lead: [QIN, FEI, SI],
    follow: { date: "2026-12-23", count: 9, limit_up: 1, limit_down: 1, broke: 2, up: 5, down: 3, halted: 1, avg_pct: 1.27, more: 5, stocks: [
      { code: "000837", name: "秦川机床", prev_boards: 2, pct: 10.02, limit: "up", boards: 3, broke: false, halted: false },
      { code: "002002", name: "昨日首板", prev_boards: 1, pct: 3.1, limit: null, boards: 0, broke: true, halted: false },
      { code: "002003", name: "昨日核按钮", prev_boards: 1, pct: -10, limit: "down", boards: 0, broke: false, halted: false },
      { code: "600001", name: "停牌股份", prev_boards: 1, pct: null, limit: null, boards: 0, broke: false, halted: true },
    ] },
    fallen: [{ code: "002003", name: "昨日核按钮", segments: ["减速器"], prev_boards: 1 }, { code: "002004", name: "大块头", segments: [], prev_boards: 0 }],
    reasons: [{ tag: "人形机器人", count: 14 }, { tag: "精密减速器", count: 6 }],
    stages: [
      { name: "核心零部件", segments: [
        { name: "减速器", whole: false, boards: [{ name: "减速器", code: "BK1", members: 96 }], stat: stat({ stocks: 70, priced: 70, up: 60, down: 9, limit_up: 10, broke: 2, avg_pct: 4.1, highest: 3 }), trend: trend(1, 3, 0, 0, 10), stocks: [QIN, FEI, SI, ZHA], more: 66 },
        { name: "执行器与丝杠", whole: false, boards: [{ name: "丝杠", code: "BK2", members: 51 }], stat: stat({ stocks: 38, priced: 37, up: 30, down: 7, limit_up: 6, halted: 1, avg_pct: 3.9, highest: 3 }), trend: trend(0, 2, 1, 0, 6), stocks: [QIN, TING], more: 0 },
      ] },
      { name: "本体与生态", segments: [
        { name: "宇树链", whole: true, boards: [{ name: "宇树机器人概念", code: "BK3", members: 40 }], stat: stat({ stocks: 40, priced: 40, up: 12, down: 27, avg_pct: -0.62 }), trend: trend(0, 0, 0, 0, 0), stocks: [SI], more: 39 },
        { name: "空环节", whole: true, boards: [{ name: "还没成分", code: "BK4", members: 0 }], stat: stat(), trend: trend(0, 0, 0, 0, 0), stocks: [], more: 0 },
      ] },
    ],
    rest: { stat: stat({ stocks: 120, priced: 120, up: 90, down: 28, limit_up: 2, avg_pct: 1.2, highest: 1 }), stocks: [ZHA], more: 119, industries: [{ name: "通用设备", stocks: 30, limit_up: 1 }, { name: "汽车零部件", stocks: 22, limit_up: 0 }] },
  },
  expanded: null,
  coverage: { market_limit_up: 66, on_chains: 43, uncovered: [{ name: "国产操作系统", code: "BK9", members: 80, limit_up: 3, stocks: [{ code: "600100", name: "甲软件" }, { code: "600101", name: "乙软件" }] }] },
  notes: ["这几个板块在 2026-12-24 的名单里没找到，没算进来：数据采集"],
};

test("盘面读数的说法：哪天的、涨停集中在哪、一句话概括、交给 AI 的摘要", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/lib/sectorChain.ts");
    assert.equal(m.readingLabel(BODY), "12-24 收盘");
    const live = (iso: string) => m.readingLabel({ date: "2026-12-25", live: true, as_of: iso });
    assert.equal(live("2026-12-25T02:31:00.000Z"), "盘中 10:31");
    assert.equal(live("2026-12-25T01:20:00.000Z"), "竞价 09:20");
    assert.equal(live("2026-12-25T07:01:00.000Z"), "12-25 15:01 报价");
    assert.equal(live("2027-01-01T05:30:00.000Z"), "12-25 收盘报价", "休市日扫到的是那天收盘时的价，不写成「盘中 13:30」");
    const over = (iso: string | null) => m.quotesAfterClose({ date: "2026-12-25", live: true, as_of: iso });
    assert.deepEqual(["2026-12-25T06:59:00.000Z", "2026-12-25T07:00:00.000Z", "2026-12-28T00:50:00.000Z", null].map(over), [false, true, true, false]);
    assert.equal(m.quotesAfterClose(BODY), false, "收盘定稿的不是报价");
    assert.equal(m.readingLabel({ date: null, live: false, as_of: null }), "");

    assert.deepEqual(m.shownReasons([{ tag: "甲", count: 16 }, { tag: "乙", count: 2 }, { tag: "丙", count: 1 }]).map((r: any) => r.tag), ["甲", "乙"], "只出现一次的不列");
    assert.deepEqual(m.shownReasons(["甲", "乙", "丙", "丁"].map((tag) => ({ tag, count: 1 }))).map((r: any) => r.tag), ["甲", "乙", "丙"]);
    // 环节卡平时列 4 只；涨停、炸板、有位置的再多也列出来
    const plain = (n: number) => Array.from({ length: n }, (_, i) => stock(`30000${i}`, `普通${i}`, { pct: -i }));
    const rows = (stocks: unknown[]) => m.briefRows({ stocks }).length;
    assert.deepEqual([rows(plain(8)), rows(plain(3)), rows([...plain(5), ZHA, ...plain(2)]), rows([QIN, FEI, ...plain(6)])], [4, 3, 6, 4]);
    assert.deepEqual(m.hotSegments(BODY.chain), [{ name: "减速器", limit_up: 10 }, { name: "执行器与丝杠", limit_up: 6 }], "没涨停的环节不列");
    assert.equal(m.chainHeadline(BODY.chain), "481 只成分股，涨停 22 只（最高 3 板），炸板 6，跌停 3，上涨 418、下跌 57，平均 +3.24%");
    assert.equal(m.followLine(BODY.chain.follow), "12-23 涨停 9 只，再涨停 1，炸板 2，跌停 1，上涨 5、下跌 3，停牌 1，平均 +1.27%");
    assert.equal(m.followLine({ ...BODY.chain.follow, limit_up: 0, broke: 0, limit_down: 0, halted: 0, avg_pct: null }), "12-23 涨停 9 只，没有再涨停的，上涨 5、下跌 3");
    assert.equal(m.chainHeadline({ ...BODY.chain, totals: stat({ stocks: 12, priced: 12, up: 3, down: 9, avg_pct: -1.5 }) }), "12 只成分股，没有涨停，上涨 3、下跌 9，平均 -1.50%");
    assert.equal(m.chainHeadline({ ...BODY.chain, totals: stat({ stocks: 12 }) }), "12 只成分股，这一天没有行情");

    assert.deepEqual(m.stockMarks(QIN), ["3 板", "09:34"]);
    assert.deepEqual(m.stockMarks(stock("1", "a", { limit: "up", boards: 1 })), ["涨停"]);
    assert.deepEqual(m.stockMarks(ZHA), ["炸板"]);
    assert.deepEqual(m.stockMarks(TING), [], "停牌写在涨跌幅那一格");
    assert.deepEqual(m.stockMarks(stock("1", "a", { limit: "down" })), ["跌停"]);
    assert.deepEqual(m.stockMarks(stock("1", "*ST某", { st_up: true })), ["ST 涨停"], "ST 涨停不计入只数，但要标出来");

    const ai = m.chainAiContext("人形机器人", BODY);
    assert.match(ai, /12-24 收盘的盘面读数（程序统计，成分股来自题材名单）：人形机器人链481 只成分股，涨停 22 只/);
    assert.match(ai, /涨停集中的环节：减速器 10、执行器与丝杠 6。/);
    assert.match(ai, /链上前排：秦川机床（龙一，3 板）、飞亚达（龙二，2 板）、斯菱智驱（领涨）。/);
    assert.match(ai, /上个交易日涨停的在这一天：12-23 涨停 9 只，再涨停 1，/);
    assert.match(ai, /环节划分：核心零部件：减速器、执行器与丝杠；本体与生态：宇树链、空环节。/);
    assert.equal(m.chainAiContext("人形机器人", { ...BODY, available: false, chain: null }), "", "没有读数就不往上下文里写");

    // 取数地址：展开环节带 seg；不带日期（看哪天由后台定）
    assert.equal(m.sectorChainPath("humanoid"), "/view/sector_chain?key=humanoid");
    assert.equal(m.sectorChainPath("humanoid", "减速器"), "/view/sector_chain?key=humanoid&seg=%E5%87%8F%E9%80%9F%E5%99%A8");
    const q = m.sectorChainQuery("humanoid");
    assert.equal(q.refetchInterval({ state: { data: { ...BODY, live: true } } }), 60_000, "盘中一分钟取一次");
    assert.equal(q.refetchInterval({ state: { data: BODY } }), false, "收盘读数不轮询");
    assert.equal(q.refetchInterval({ state: {} }), false);
  });
});

test("盘面：一句话概括、链上前排、各环节的涨停和成分股、链外的涨停都摆出来；取不到写原因", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { SectorChainBoard } = await r.load("/src/verticals/finance/components/SectorChainBoard.tsx");
    const draw = (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, { initialEntries: ["/sectors/humanoid"] },
      createElement(SectorChainBoard, { sectorKey: "humanoid", label: "人形机器人", ...props })), {});
    const html = draw({ body: BODY });
    const text = textOf(html);

    assert.match(text, /481 只成分股，涨停 22 只（最高 3 板），炸板 6，跌停 3，上涨 418、下跌 57，平均 \+3\.24%。/);
    assert.match(text, /跌停 3 ： 昨日核按钮 （上个交易日涨停） 、 大块头 等/, "跌停的点名，说清哪只上个交易日还是涨停");
    // 接力：上个交易日涨停的，这一天怎么走
    assert.match(text, /上个交易日涨停的，12-24 怎么样.*12-23 涨停 9 只，再涨停 1，炸板 2，跌停 1，上涨 5、下跌 3，停牌 1，平均 \+1\.27%。/);
    assert.match(text, /秦川机床 12-23 2 板 再涨停 3 板 \+10\.02% 昨日首板 12-23 首板 炸板 \+3\.10% 昨日核按钮 12-23 首板 跌停 -10\.00% 停牌股份 12-23 首板 停牌/);
    assert.match(text, /另有 5 只没列出，已算进上面的数里。/);
    assert.match(text, /近 5 日涨停 4 · 8 · 2 · 1 · 22/);
    // 环节一览：每个环节一格，涨停几只、平均涨跌；没有涨停的写跌停或「—」，不摆 0
    assert.match(text, /核心零部件 减速器 涨停 10 \+4\.10% 执行器与丝杠 涨停 6 \+3\.90% 本体与生态 宇树链 — -0\.62% 空环节 没有成分股 链上前排/);
    assert.match(html, /<a href="#seg-减速器" style="background-color:hsl\(var\(--up\) \/ 0\.194\)"/, "点一格跳到那张环节卡，底色按平均涨跌深浅");
    assert.match(html, /<a href="#seg-宇树链" style="background-color:hsl\(var\(--down\)/);
    assert.match(html, /id="seg-减速器"/);
    // 从别处带着环节锚点进来：那张卡描一圈边
    const at = (hash: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [`/sectors/humanoid${hash}`] },
      createElement(SectorChainBoard, { sectorKey: "humanoid", label: "人形机器人", body: BODY })), {});
    assert.match(at("#seg-%E5%AE%87%E6%A0%91%E9%93%BE"), /id="seg-宇树链" aria-label="宇树链" class="[^"]*outline-accent/);
    assert.equal((at("#seg-%E5%AE%87%E6%A0%91%E9%93%BE").match(/outline-accent/g) ?? []).length, 1);
    assert.doesNotMatch(at("#seg-%E5%AE"), /outline-accent/, "地址坏了当没有，不报错");
    // 涨停原因链到题材页那一天（题材页认的就是涨停原因）
    assert.match(text, /涨停原因 人形机器人 14 精密减速器 6/);
    assert.match(html, /href="\/shortline\/themes\?theme=%E4%BA%BA%E5%BD%A2%E6%9C%BA%E5%99%A8%E4%BA%BA&amp;date=2026-12-24"/);

    // 链上前排：位置、几板、首封、在哪个环节
    assert.match(text, /链上前排.*秦川机床 龙一 3 板 09:34 在 减速器、执行器与丝杠 · 链上最高 3 板 · 首封最早 09:34 \+10\.02%/);
    assert.match(text, /飞亚达 龙二 2 板 09:41 在 减速器 \+10\.00%/);
    assert.match(text, /斯菱智驱 领涨 在 减速器 · 未涨停里涨幅第一 \+14\.30%/);

    // 环节卡：涨停 / 炸板、只数、涨跌家数、平均涨跌、近 5 日、取自哪个板块
    assert.match(text, /减速器 核心零部件 涨停 10 · 炸板 2 70 只 · 涨 60 跌 9 · 平均 \+4\.10%/);
    assert.match(text, /1 · 3 · 0 · 0 · 10/);
    assert.match(text, /某某股份 炸板 \+4\.20%/);
    assert.match(text, /取自 减速器（96 只） · 只算链内的 全部 70 只/);
    assert.match(text, /执行器与丝杠 核心零部件 涨停 6 38 只 · 涨 30 跌 7 · 平均 \+3\.90% · 停牌 1/);
    assert.match(text, /停牌股份 停牌 取自/, "停牌的写停牌，不写 0%，也不重复写");
    assert.doesNotMatch(text, /全部 38 只/, "已经列全的环节不给展开");
    assert.match(text, /宇树链 本体与生态 没有涨停 40 只 · 涨 12 跌 27 · 平均 -0\.62%/);
    assert.match(text, /取自 宇树机器人概念（40 只） 全部 40 只/, "整个板块都算的环节不写「只算链内的」");
    assert.match(text, /空环节 本体与生态 名单里这个环节现在没有成分股。 取自 还没成分（0 只）/, "没有成分的环节不摆 0");
    assert.doesNotMatch(text, /0 · 0 · 0 · 0 · 0/, "近几日都没有涨停就不画那一排 0");

    // 没归进环节的、链外的涨停、说明
    assert.match(text, /还没归进环节的 120 只 · 涨 90 跌 28 · 平均 \+1\.20% 涨停 2/);
    assert.match(text, /按申万二级行业看：通用设备 30 只（涨停 1）、汽车零部件 22 只。/);
    assert.match(text, /全市场涨停 66 只，其中 43 只在这里的产业链上。 不在链上的集中在 国产操作系统 3 只（甲软件、乙软件 等） 。 去题材页看全貌/);
    assert.match(html, /href="\/shortline\/themes\?date=2026-12-24"/);
    assert.match(text, /这几个板块在 2026-12-24 的名单里没找到，没算进来：数据采集/);

    // 只摆已经发生的事实：不出现买卖用语
    assert.doesNotMatch(text, /目标价|买入|卖出|加仓|减仓|止损|建议关注|值得关注/);

    // 盘中：链外的去盯盘看
    const live = textOf(draw({ body: { ...BODY, date: "2026-12-25", live: true, as_of: "2026-12-25T02:31:00.000Z" } }));
    assert.match(live, /去盯盘看全部题材/);
    assert.match(live, /上个交易日涨停的，今天怎么样/);
    // 上个交易日这条链没有涨停、当天没有跌停：这两块都不出现
    const calm = textOf(draw({ body: { ...BODY, chain: { ...BODY.chain, follow: null, fallen: [], totals: stat({ ...BODY.chain.totals, limit_down: 0 }) } } }));
    assert.doesNotMatch(calm, /上个交易日涨停的|跌停/);

    // 今天开着市却只有昨天的读数：放在最上面说清楚
    const old = textOf(draw({ body: { ...BODY, behind: "今天的读数暂时没取到，先显示 2026-12-24 的收盘读数" } }));
    assert.match(old, /^\s*今天的读数暂时没取到，先显示 2026-12-24 的收盘读数 481 只成分股/);

    // 取不到：写原因，不摆 0
    const none = textOf(draw({ body: { ...BODY, available: false, chain: null, coverage: null, reason: "2026-12-25 的收盘读数还没出来（交易日 17:30 之后更新），现在最新到 2026-12-24" } }));
    assert.match(none, /2026-12-25 的收盘读数还没出来（交易日 17:30 之后更新），现在最新到 2026-12-24。可以先看「海外产业线索」和「研究提示词」。/);
    assert.doesNotMatch(none, /涨停 0|0 只/);
    assert.match(textOf(draw({ body: undefined })), /正在读取人形机器人的盘面…/);
    const failed = textOf(draw({ body: undefined, failed: "网络断了", onRetry: () => {} }));
    assert.match(failed, /盘面这次没取到：网络断了 再试一次/);
  });
});

async function sectorPage(r: any, path: string, client?: any) {
  const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const { SectorDetail } = await r.load("/src/verticals/finance/pages/SectorDetail.tsx");
  const el = createElement(Routes, null, createElement(Route, { path: "/sectors/:key", element: createElement(SectorDetail) }));
  return r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(AiPageProvider, null, el)), {}, client ? { client } : undefined);
}

test("产业链页：读数到了以后，页头写是哪天的，左侧每条链带当天涨停只数，窄屏下拉也带", async () => {
  await withRenderer(async (r) => {
    const { sectorChainQuery } = await r.load("/src/verticals/finance/lib/sectorChain.ts");
    const { busiestChains } = await r.load("/src/verticals/finance/pages/SectorDetail.tsx");
    assert.deepEqual(busiestChains(BODY.chains).map((c: any) => c.key), ["humanoid", "ai-computing"], "没涨停的链不进「涨停最多」");

    const client = r.queryClient();
    client.setQueryData(sectorChainQuery("humanoid").queryKey, BODY);
    const html = await sectorPage(r, "/sectors/humanoid", client);
    const text = textOf(html);
    assert.match(text, /产业链.*12-24 收盘/);
    assert.match(text, /涨停最多 人形机器人 22 AI 算力 3/);
    assert.match(text, /人形机器人 · 涨停 22.*AI 算力 · 涨停 3.*HBM · 涨停 0/, "窄屏下拉带涨停数");
    assert.match(text, /右边的数：各链涨停只数（12-24 收盘）/);
    assert.match(text, /盘面 海外产业线索 研究提示词/);
    assert.match(text, /481 只成分股，涨停 22 只（最高 3 板）/);
    assert.match(text, /查这条链的资讯/);
    assert.doesNotMatch(text, /正在读取人形机器人的盘面/);

    // 别的页签不摆盘面，但页头和左侧的数还在
    const stepsHtml = await sectorPage(r, "/sectors/humanoid?view=steps", client), steps = textOf(stepsHtml);
    assert.match(html, /href="\/sectors\/hbm"/);
    assert.match(stepsHtml, /href="\/sectors\/hbm\?view=steps"/, "换一条链留在当前页签");
    assert.match(steps, /12-24 收盘/);
    assert.match(steps, /查看完整提示词/);
    assert.doesNotMatch(steps, /链上前排/);
  });
});
