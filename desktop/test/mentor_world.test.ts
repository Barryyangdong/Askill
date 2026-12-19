// 游资新界面：大厅、房间、几位一起看、看票详情、聊两句、个股页的「游资怎么看」。都把组件渲染出来，断言用户看得到的内容。
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";
import { card, hall, journalEntry, mentor, room, stockTake, take, today } from "./helpers/mentorWorld.ts";

const M = "/src/verticals/finance/mentor";
type Client = ReturnType<Renderer["queryClient"]>;
// 放过数据的查询客户端会挂着回收计时器，测试结束清掉，免得进程退不出去
const clients: Client[] = [];
const fresh = (r: Renderer) => { const c = r.queryClient(); clients.push(c); return c; };
afterEach(() => { for (const c of clients.splice(0)) c.clear(); });
/** 用户读到的字：头像里那个字、背景大字是装饰（aria-hidden），不算 */
const seen = (html: string) => textOf(html.replace(/<(\w+)[^>]*aria-hidden="true"[^>]*>[^<]*<\/\1>/g, ""));
async function mount(r: Renderer, path: string, name: string, entry = "/distillation") {
  const ui = await r.load(path);
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (props: Record<string, unknown>, client?: Client) =>
    r.html(() => createElement(MemoryRouter, { initialEntries: [entry] }, createElement(ui[name], props)), {}, client ? { client } : undefined);
  return { html, text: (props: Record<string, unknown>, client?: Client) => seen(html(props, client)) };
}
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

test("ATTITUDE_WORD：页面只说打法和盘对不对得上，不说成买卖；态度标签照这个写、悬停说为什么", async () => {
  await withRenderer(async r => {
    const { ATTITUDE_WORD, attitudeOf } = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual(ATTITUDE_WORD, { 可出手: "打法对上了", 等信号: "还差一步", 不做: "对不上", 未看盘: "还没看盘" });
    for (const word of Object.values(ATTITUDE_WORD) as string[]) assert.doesNotMatch(word, /买|卖|出手|信号/);
    assert.equal(attitudeOf(undefined), "未看盘");
    assert.equal(attitudeOf({ modes: [{ fit: "差一步" }, { fit: "条件齐" }] }), "可出手");
    assert.equal(attitudeOf({ modes: [{ fit: "差一步" }] }), "等信号");
    assert.equal(attitudeOf({ modes: [{ fit: "不适用" }] }), "不做");
    const { AttitudeMark } = await r.load(`${M}/parts.tsx`);
    const mark = r.html(AttitudeMark, { value: "等信号" });
    assert.equal(textOf(mark), "还差一步");
    assert.match(mark, /data-v="等信号"[^>]*title="有打法只差一个条件"/);
  });
});

test("攻守轴：偏守在左、偏攻在右，挤在一处的往上叠；会诊一句话只数人数不下结论；大字先轮今天开过口的", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/mentorWorld.ts");
    const axis = lib.seatsOnAxis([{ id: "b", lean: 1 }, { id: "a", lean: 0 }, { id: "c", lean: 0.02 }, { id: "d", lean: 0.5 }]);
    assert.deepEqual(axis.get("a"), { x: 4, row: 0 });
    assert.deepEqual(axis.get("b"), { x: 96, row: 0 });
    assert.equal(axis.get("c").row, 1, "和 a 只差 1.84%，叠到第二层");
    assert.equal(axis.get("d").row, 0);
    assert.equal(lib.tableSummary([{ appetite: "不碰" }, { appetite: "对胃口" }, { appetite: "不碰" }]), "1 位对胃口，2 位不碰");
    assert.equal(lib.tableSummary([]), "还没人看过");
    const quiet = [mentor("c1", "丙", { card: card("丙", 1, { tier: "classic" }) }), mentor("h1", "丁")];
    assert.deepEqual(lib.utterances(quiet).map((u: { mentor: { id: string }; kind: string; note: string }) => [u.mentor.id, u.kind, u.note]),
      [["h1", "said", "公开语录"], ["c1", "said", "公开语录"]], "都没开口：当红在前，用公开语录");
    const spoke = [mentor("c1", "丙", { card: card("丙", 1, { tier: "classic" }), today: today() }), mentor("h1", "丁", { today: today({ date: "2026-12-15" }) })];
    assert.deepEqual(lib.utterances(spoke).map((u: { text: string; kind: string; note: string }) => [u.kind, u.note]), [["sim", "12-16 收盘"], ["sim", "12-15 收盘"]]);
    assert.equal(lib.roomHref("m-a"), "/distillation?mentor=m-a");
    assert.equal(lib.roomHref("m-a", "talk", { symbol: "600001" }), "/distillation?mentor=m-a&tab=talk&symbol=600001");
    assert.equal(lib.tableHref("600001"), "/distillation?stock=600001");
  });
});

test("大厅·有看法：大字是今天的模拟看盘并写明模拟；今天开过口的都摆在攻守轴上；当红、经典分开；页脚写明不是本人", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Hall.tsx`, "Hall");
    const mentors = [
      mentor("a", "甲先生", { today: today({ attitude: "可出手", lean: 0.9, line: "主线还在，跟最高标。" }) }),
      mentor("b", "乙先生", { today: today({ attitude: "不做", lean: 0.1, line: "亏钱效应太大，空仓。" }) }),
      mentor("c", "丙先生", { card: card("丙", 90, { tier: "classic" }), today: today({ date: "2026-12-15", line: "昨天的话。" }) }),
    ];
    const props = { hall: hall({ mentors }) };
    const view = text(props), markup = html(props);
    assert.match(view, /^游资 AI 模拟 · 非本人/);
    assert.match(view, /主线还在，跟最高标。.*甲先生 模拟 · 12-16 收盘 打法对上了 进他的房间/, "当红、日期最新的先说");
    assert.match(markup, /aria-label="各人偏守还是偏攻"/);
    const seats = [...markup.matchAll(/<button type="button"[^>]*style="left:([\d.]+)%[^"]*"[^>]*aria-label="([^"]+)"/g)].map(m => [Number(m[1]), m[2]]);
    assert.deepEqual(seats, [[4 + 0.1 * 92, "乙先生：对不上，亏钱效应太大，空仓。"], [4 + 0.9 * 92, "甲先生：打法对上了，主线还在，跟最高标。"]], "按偏守到偏攻排；只放当天开过口的");
    assert.match(view, /偏守 12-16 · 按各自打法对上几成来排 偏攻/);
    assert.match(view, /当红 2 位，这两年还在场上 .*甲先生.*乙先生.* 经典 1 位，留下了完整打法的老一辈 .*丙先生/);
    assert.match(view, /丙先生 .*模拟 · 12-15 收盘 昨天的话。/);
    assert.match(view, /名字对应市场上公开发过言的交易者。页面上的看盘、看票和聊天都是 AI 按公开资料模拟，不是本人发言/);
    assert.match(view, /都不构成投资建议。$/);
    assert.doesNotMatch(view, /大家都在盯/, "没有会诊票就不出这一块");
  });
});

test("大厅·没看法：大字换成公开语录、不写模拟；没有攻守轴，换成一排头像；人物卡没有今日态度", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Hall.tsx`, "Hall");
    const mentors = [mentor("a", "甲先生"), mentor("b", "乙先生", { said: [], recent: { date: "2026-11-02", view: "近期在做低吸。" } })];
    const props = { hall: hall({ date: null, mentors }) };
    const view = text(props), markup = html(props);
    assert.match(view, /甲先生公开说过的一句话.*甲先生 公开语录 进他的房间/);
    assert.doesNotMatch(view, /模拟 · \d|打法对上了|还差一步|对不上|偏守|偏攻/);
    assert.doesNotMatch(markup, /各人偏守还是偏攻/);
    assert.equal(count(markup, /<div class="mx-dots">/), 1);
    assert.match(markup, /<button type="button" aria-label="甲先生" data-on="true">/);
    assert.match(view, /乙先生 .*近期动向 · 11-02 近期在做低吸。/, "没有语录用近期动向");
    assert.match(view, /AI 模拟 · 非本人/);
  });
});

test("大厅会诊区：同一只票按对胃口 / 再看看 / 不碰分三栏，没人的写「没有」；最认它和最不认它的各说一句；点进去看几位", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Hall.tsx`, "Hall");
    const mentors = [mentor("a", "甲先生", { card: card("甲", 10, { tier: "classic" }) }), mentor("b", "乙先生"), mentor("c", "丙先生")];
    const table = [{ symbol: "600001", name: "样本甲", date: "2026-12-16", close: 12.3, change: 3.456, trend: [1, 2, 3],
      takes: [take("t1", "a", "对胃口", "甲觉得能做。"), take("t2", "b", "不碰", "乙不碰。"), take("t3", "c", "不碰", "丙也不碰。")] }];
    const props = { hall: hall({ mentors, table }) };
    const view = text(props), markup = html(props);
    assert.match(view, /大家都在盯 12-16 收盘 · 同一只票，各看各的/);
    assert.match(view, /样本甲 600001 \+3\.46% 对胃口 再看看 没有 不碰 甲先生 甲觉得能做。 乙先生 乙不碰。 看 3 位怎么说/, "最认它的和最不认它的各说一句；不碰的两位里当红的乙出来说");
    assert.doesNotMatch(view, /丙也不碰。/);
    const one = text({ hall: hall({ mentors, table: [{ ...table[0], takes: [take("t2", "b", "不碰", "乙不碰。"), take("t3", "c", "不碰", "丙也不碰。")] }] }) });
    assert.equal(count(one, /乙不碰。/g), 1, "只有一种态度时只说一句");
    assert.doesNotMatch(one, /丙也不碰。/);
    assert.match(markup, /<div data-v="对胃口"><dt>对胃口<\/dt><dd><span title="甲先生：甲觉得能做。">/);
    assert.equal(count(markup.slice(markup.indexOf('data-v="不碰"')), /<span title="/g), 2);
    assert.match(markup, /href="\/distillation\?stock=600001"/);
    assert.match(markup, /<svg class="mx-spark[^"]*"/);
  });
});

test("房间抬头和栏目：名字、今日态度、打法标签、常出手的位置；「AI 模拟 · 非本人」一定在；栏目按他有什么资料来列，当前那个标出来", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Room.tsx`, "Room");
    const mentors = [mentor("m-a", "甲先生"), mentor("m-b", "乙先生")];
    const props = { room: room(), mentors, tab: "stock", onTab() {}, children: createElement("p", {}, "栏目内容") };
    const view = text(props), markup = html(props);
    assert.match(view, /大厅 甲先生 乙先生 甲先生 打法对上了 甲的一句话打法 甲标签一 甲标签二 这两年还在场上/);
    assert.match(markup, /aria-label="常出手的位置：二板、三板接力往上加"/);
    assert.match(view, /AI 模拟 · 非本人/);
    assert.match(view, /看盘 看票 聊两句 他的打法 说过的对不对 跟他练 原帖 栏目内容$/, "没有实战记录的人物不出这一栏");
    assert.match(text({ ...props, room: room({ deeds: true }) }), /看盘 看票 聊两句 他的打法 实战记录 说过的对不对 跟他练 原帖 栏目内容$/);
    assert.deepEqual([...markup.matchAll(/<button type="button" title="[^"]*"( data-main="true")?( aria-current="page")?>([^<]+)<\/button>/g)].filter(m => m[2]).map(m => m[3]), ["看票"]);
    assert.equal(count(markup, /data-main="true"/g), 3, "看盘、看票、聊两句是主栏目");
    assert.match(markup, /<a[^>]*href="\/distillation\?mentor=m-b&amp;tab=stock"[^>]*>/, "换一位时留在同一个栏目");
    assert.match(markup, /<a aria-current="page"[^>]*href="\/distillation\?mentor=m-a&amp;tab=stock"/);
    const quiet = text({ ...props, room: room({ today: null }) });
    assert.doesNotMatch(quiet, /打法对上了|还差一步|对不上|还没看盘/, "没看盘就不挂态度");
    assert.match(quiet, /AI 模拟 · 非本人/);
  });
});

const people = [mentor("a", "甲先生"), mentor("b", "乙先生"), mentor("c", "丙先生"), mentor("d", "丁先生"), mentor("e", "戊先生"), mentor("f", "己先生", { card: card("己", 5, { tier: "classic" }) })];
async function table(r: Renderer, takes: unknown[] | null, entry = "/distillation?stock=600001") {
  const { html, text } = await mount(r, `${M}/Table.tsx`, "StockTable", entry);
  const { stockKey } = await r.load(`${M}/Table.tsx`);
  const client = fresh(r);
  if (takes) client.setQueryData(stockKey("600001"), { symbol: "600001", takes });
  const props = { symbol: "600001", hall: hall({ mentors: people }) };
  return { view: text(props, client), markup: html(props, client) };
}

test("一只票的看法页·空态：先选一位，默认谁都不勾；写明一次请一位、用接入的 AI 看一遍；没有一次请几位的入口；还没读到时是读取状态", async () => {
  await withRenderer(async r => {
    const { view, markup } = await table(r, []);
    assert.match(view, /^大厅 600001 600001 AI 模拟 · 非本人/, "还没人看过：没有名字时用代码，不写人数");
    assert.match(view, /请谁来看 一次请一位，用你接入的 AI 看一遍；刚看过的直接给你，不再调 AI/);
    assert.match(view, /甲先生 乙先生 丙先生 丁先生 戊先生 己先生 先选一位/);
    assert.equal(count(markup, /class="mx-chip[^"]*"[^>]*aria-pressed="false"/g), 6, "默认谁都不勾：每请一位都是用户自己点的");
    assert.doesNotMatch(markup, /class="mx-chip[^"]*"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(markup, /class="mx-chip[^"]*"[^>]*disabled=""/, "没人在看时每一位都能选");
    assert.match(markup, /<button type="button" class="mx-btn mx-btn-main" disabled="">先选一位<\/button>/);
    assert.doesNotMatch(view, /再请一位看看|追问他/);
    assert.doesNotMatch(view, /一次最多|请这 \d+ 位|几位看看/, "不再有一次请几位的说法");
    // 「绝不能出现」：这一页请人看票一次只发一条，不许并发
    const source = fs.readFileSync(new URL("../src/verticals/finance/mentor/Table.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(source, /Promise\.all/, "请游资看票不许一次发好几条");
    assert.equal(count(source, /worldApi\.look\(/g), 1);
    const loading = await table(r, null);
    assert.match(loading.markup, /aria-busy="true"/);
    assert.doesNotMatch(loading.view, /请谁来看/);
  });
});

test("一只票的看法页·写作中：按他看票的顺序一步步亮，照实写已等了多久、一般要多久", async () => {
  await withRenderer(async r => {
    const { Looking } = await r.load(`${M}/parts.tsx`);
    const markup = r.html(Looking, { name: "甲先生", steps: ["先看情绪", "再看位置", "最后看量"] });
    assert.match(markup, /role="status"/);
    assert.match(textOf(markup), /^甲先生 正在看 0 秒 先看情绪 再看位置 最后看量 一般要一两分钟。可以先去别处看，写好会留在这里。$/);
    assert.deepEqual([...markup.matchAll(/<li( data-on="(\w+)")?>/g)].map(m => m[2] ?? ""), ["now", "", ""]);
    assert.doesNotMatch(markup, /<progress|role="progressbar"/, "不画假的进度条");
  });
});

test("一只票的看法页·有结果：一句话数人数；按对胃口到不碰排；每位一张卡写他的顺序和等什么；点开一位看完整看法和「追问他」；看过的不再请；再请也是一次一位", async () => {
  await withRenderer(async r => {
    const takes = [stockTake("b", { appetite: "不碰" }, { line: "乙：不追。", want: "乙等回封。" }), stockTake("a", { appetite: "对胃口" }, { line: "甲：能做。" })];
    const { view, markup } = await table(r, takes);
    assert.match(view, /^大厅 样本甲 600001 1 位对胃口，1 位不碰 AI 模拟 · 非本人/);
    assert.ok(view.indexOf("甲：能做。") < view.indexOf("乙：不追。"), "对胃口排在不碰前面");
    assert.match(view, /乙先生 12-16 收盘 不碰 乙：不追。 先看情绪 再看位置 最后看量 等 乙等回封。/);
    assert.deepEqual([...markup.matchAll(/<li data-ok="([^"]+)" title="[^"]*"><i><\/i>([^<]+)<\/li>/g)].slice(0, 3).map(m => [m[1], m[2]]),
      [["过关", "先看情绪"], ["存疑", "再看位置"], ["不过", "最后看量"]]);
    assert.match(view, /再请一位看看 一次请一位/);
    const invite = view.slice(view.indexOf("再请一位看看"));
    assert.doesNotMatch(invite, /甲先生|乙先生/, "看过的不在邀请里");
    assert.match(invite, /丙先生 丁先生 戊先生 己先生 先选一位/, "剩下的人里默认谁都不勾");
    assert.doesNotMatch(view, /追问他/, "没点开时不出完整看法");

    const opened = await table(r, takes, "/distillation?stock=600001&open=b");
    assert.match(opened.markup, /<button type="button" class="mx-voice[^"]*"[^>]*aria-pressed="true"/);
    assert.match(opened.view, /乙先生 追问他 样本甲 600001/);
    assert.match(opened.view, /他要看到 乙等回封。 看到就划掉 开盘直接低开 5 个点。/);
  });
});

test("看票详情：一句话、圈出来的 K 线、他按顺序看的每一步写明过关 / 存疑 / 不过；要看到什么、看到就划掉；缺口照实写", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/StockTake.tsx`, "StockTakeView");
    const entry = stockTake("a", {
      question: "反包还有没有戏？", unverified: ["80", "5"], gaps: ["龙虎榜还没公布", "分时没取到"],
      ownSeats: [{ date: "2026-12-12", seat: "某营业部", net: 123456789 }, { date: "2026-12-11", seat: "某营业部", net: null }],
    }, { like: { date: "2021-03-02", stock: "旧样本", why: "也是高位分歧。" } });
    const modes = [{ id: "m1", title: "龙头接力（二板以上）" }];
    const view = text({ entry, modes }), markup = html({ entry, modes });
    assert.match(view, /^样本甲 600001 11\.30 \+1\.80% 12-16 收盘 再看看 你问：反包还有没有戏？/);
    assert.match(view, /位置太高，我不追。.*这票我看了，节奏走完了。/);
    assert.match(markup, /aria-label="近 6 个交易日日 K，圈出 1 处"/);
    assert.match(view, /1 12-12 首板放量/);
    assert.match(view, /过关 先看情绪 涨停 80 家 情绪还行。 存疑 再看位置 已经 5 板 高了。 不过 最后看量 缩量一字 买不进。/);
    assert.deepEqual([...markup.matchAll(/<li data-ok="([^"]+)"/g)].map(m => m[1]), ["过关", "存疑", "不过"]);
    assert.match(markup, /<span class="num mh-n" data-unverified="" title="这个数字没在当日数据里找到">80<\/span>/, "没对上的数字画虚线");
    assert.match(view, /他要看到 明天换手板回封。 看到就划掉 开盘直接低开 5 个点。/);
    assert.match(view, /龙头接力 差一步 缺换手。/, "打法用短名");
    assert.match(view, /想起以前一笔 2021-03-02 旧样本：也是高位分歧。/);
    assert.match(view, /市场公认的他的席位上过这只票 12-12 净额 \+1\.23 亿；12-11 净额没披露。席位归属是市场说法，交易所没有披露。/);
    assert.match(view, /画虚线的数字没在当天资料里对上：80、5。这次没取到：龙虎榜还没公布；分时没取到$/);
    const clean = text({ entry: stockTake("a"), modes });
    assert.doesNotMatch(clean, /画虚线|这次没取到|你问：|想起以前一笔|席位/, "没有的不留空壳");
    assert.doesNotMatch(html({ entry: stockTake("a", { bars: [] }), modes }), /<svg width=/, "K 线不够两天不画");
  });
});

test("聊两句：没聊过时给几句开场白；聊过的按人分左右，换了票写「说的是」；没对上的数字画虚线；有记录才能清空", async () => {
  await withRenderer(async r => {
    const { openers } = await r.load(`${M}/TalkDesk.tsx`);
    assert.deepEqual(openers(room({ today: today() })), ["今天这盘你怎么看？", "样本甲你还盯着吗？", "「甲标签一」具体怎么做？", "最近手感怎么样？", "连亏了几天，你会怎么办？"]);
    const classic = room({ today: null, persona: { ...room().persona, card: card("甲", 1, { tier: "classic" }) } });
    assert.deepEqual(openers(classic), ["今天这盘你怎么看？", "「甲标签一」具体怎么做？", "现在的行情，你那套还管用吗？", "连亏了几天，你会怎么办？"]);

    const { html, text } = await mount(r, `${M}/TalkDesk.tsx`, "TalkDesk");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const key = queryKeys.own.any("mentor-talk", "m-a");
    const empty = fresh(r);
    empty.setQueryData(key, { lines: [] });
    const hello = text({ room: room(), symbol: "600001" }, empty);
    assert.match(hello, /甲先生的模拟视角在这。说说 600001？ 今天这盘你怎么看？/);
    assert.doesNotMatch(hello, /清空聊天/);
    assert.match(html({ room: room(), symbol: "" }, empty), /placeholder="和甲先生说点什么，带上 6 位代码就聊那只票"/);

    const talked = fresh(r);
    talked.setQueryData(key, { lines: [
      { id: "1", from: "me", text: "600001 怎么看？", at: "t", stock: { symbol: "600001", name: "样本甲" } },
      { id: "2", from: "mentor", text: "涨停 80 家，高位别追。", at: "t", stock: { symbol: "600001", name: "样本甲" }, unverified: ["80"] },
      { id: "3", from: "me", text: "那换一只呢", at: "t", stock: { symbol: "600002", name: "样本乙" } },
    ] });
    const markup = html({ room: room(), symbol: "" }, talked), view = textOf(markup);
    assert.match(view, /说的是 样本甲 600001 怎么看？ 甲 涨停 80 家，高位别追。 说的是 样本乙 那换一只呢/, "同一只票只说一次");
    assert.deepEqual([...markup.matchAll(/<li data-from="(\w+)">/g)].map(m => m[1]), ["me", "mentor", "me"]);
    assert.match(markup, /data-unverified=""[^>]*>80<\/span>/);
    assert.match(view, /清空聊天/);
    assert.doesNotMatch(view, /今天这盘你怎么看/, "聊过了不再给开场白");
  });
});

test("个股页「游资怎么看」：每人一句、最多 4 位，点进去直接展开那一位；没人看过时请他们看；名单外的不显示；标识一直在", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/StockTakesCard.tsx`, "StockTakesCard");
    const { stockKey } = await r.load(`${M}/Table.tsx`);
    const { mentorHallQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const filled = fresh(r);
    filled.setQueryData(mentorHallQuery.queryKey, hall({ mentors: people }));
    filled.setQueryData(stockKey("600001"), { symbol: "600001", takes: [
      stockTake("ghost"), ...["a", "b", "c", "d", "e"].map((id, i) => stockTake(id, { id: "t" + id, appetite: ["对胃口", "再看看", "不碰"][i % 3] }, { line: id + " 的一句" })),
    ] });
    const view = text({ symbol: "600001" }, filled), markup = html({ symbol: "600001" }, filled);
    assert.match(view, /^甲先生 对胃口 a 的一句 乙先生 再看看 b 的一句 丙先生 不碰 c 的一句 丁先生 对胃口 d 的一句 都怎么看 → AI 模拟 · 非本人$/);
    assert.doesNotMatch(view, /戊先生|位置太高/, "最多 4 位；名单外的人不算");
    assert.match(markup, /href="\/distillation\?stock=600001&amp;open=a"/);

    const none = fresh(r);
    none.setQueryData(mentorHallQuery.queryKey, hall({ mentors: people }));
    none.setQueryData(stockKey("600001"), { symbol: "600001", takes: [] });
    assert.equal(text({ symbol: "600001" }, none), "还没人看过这只票。挑一位让他按自己的打法说说。 请一位看看 → AI 模拟 · 非本人");
    assert.equal(html({ symbol: "AAPL" }), "", "不是 A 股不出这一块");
  });
});

test("看盘结果搬进房间：今天看的盘、他的打法这两栏照常有 AI 标识的落点（Room 包着它们）", async () => {
  await withRenderer(async r => {
    const { text } = await mount(r, `${M}/Room.tsx`, "Room");
    const { TodayView } = await r.load(`${M}/TodayDesk.tsx`);
    const view = text({ room: room(), mentors: [], tab: "today", onTab() {}, children: createElement(TodayView, { room: room(), entry: journalEntry() }) });
    assert.match(view, /AI 模拟 · 非本人.*看盘 看票.*今天这盘，高标还在。/);
  });
});
