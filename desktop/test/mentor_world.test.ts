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
    assert.deepEqual(ATTITUDE_WORD, { 可出手: "打法对上了", 等信号: "还差一步", 在防守: "在防守", 不做: "对不上", 未看盘: "还没看盘" });
    for (const word of Object.values(ATTITUDE_WORD) as string[]) assert.doesNotMatch(word, /买|卖|出手|信号/);
    assert.equal(attitudeOf(undefined), "未看盘");
    assert.equal(attitudeOf({ modes: [{ fit: "差一步" }, { fit: "条件齐" }] }), "可出手");
    assert.equal(attitudeOf({ modes: [{ fit: "差一步" }] }), "等信号");
    assert.equal(attitudeOf({ modes: [{ fit: "不适用" }] }), "不做");
    // 止损、减仓、空仓等待这类防守的打法条件齐了不算「打法对上了」，和服务端同一条规则
    const defend = new Set(["stop"]), fits = (stop: string, attack: string) => ({ modes: [{ modeId: "stop", fit: stop }, { modeId: "a", fit: attack }] });
    assert.equal(attitudeOf(fits("条件齐", "不适用"), defend), "在防守");
    assert.equal(attitudeOf(fits("条件齐", "差一步"), defend), "等信号");
    assert.equal(attitudeOf(fits("不适用", "条件齐"), defend), "可出手");
    assert.equal(attitudeOf(fits("不适用", "不适用"), defend), "不做");
    assert.equal(attitudeOf(fits("差一步", "不适用"), defend), "不做", "防守的打法还没到条件齐，不算在防守");
    // 「差一步」要名副其实：只差一样才算；标了差一步、实际差两样以上的算还对不上，页面照实写「差 N 样」
    const far = { modeId: "a", fit: "差一步", lack: ["竞价要有量", "主线要扩散", "高标要回封"] }, one = { modeId: "b", fit: "差一步", lack: ["竞价要有量"] };
    const { oneStepAway, fitLabel } = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual([oneStepAway(far), oneStepAway(one), oneStepAway({ fit: "差一步" }), oneStepAway({ fit: "条件齐" })], [false, true, true, false]);
    assert.deepEqual([fitLabel(far), fitLabel(one), fitLabel({ fit: "条件齐", lack: [] }), fitLabel({ fit: "不适用", lack: ["a", "b"] })], ["差 3 样", "差一步", "条件齐", "不适用"]);
    assert.equal(attitudeOf({ modes: [far] }), "不做");
    assert.equal(attitudeOf({ modes: [far, one] }), "等信号");
    assert.equal(attitudeOf({ modes: [far, { modeId: "stop", fit: "条件齐", lack: [] }] }, defend), "在防守");
    const { AttitudeMark, AppetiteMark } = await r.load(`${M}/parts.tsx`);
    const mark = r.html(AttitudeMark, { value: "等信号" });
    assert.equal(textOf(mark), "还差一步");
    assert.match(mark, /data-v="等信号"[^>]*title="他出手的打法里有只差一样的"/);
    assert.match(r.html(AttitudeMark, { value: "在防守" }), /data-v="在防守"[^>]*title="出手的打法今天都还对不上，止损、减仓、空仓等待这类防守的打法条件齐了"[^>]*>在防守</);
    assert.match(r.html(AttitudeMark, { value: "不做" }), /title="出手的打法今天都还对不上：不是他做的环境，或还差两样以上"[^>]*>对不上</);
    // 一只票对不对他的路：只说票，不说买卖
    const world = await r.load("/src/verticals/finance/lib/mentorWorld.ts");
    assert.deepEqual(world.APPETITES, ["对路", "再看看", "不对路"]);
    for (const word of world.APPETITES as string[]) assert.doesNotMatch(word, /买|卖|碰|胃口/);
    assert.match(r.html(AppetiteMark, { value: "不对路" }), /data-v="不对路" title="不是他做的那一类">不对路</);
  });
});

test("攻守轴：按态度分成几档从守到攻排开，同一档里离出手越近越靠右；会诊一句话只数人数不下结论；大字先轮今天开过口的", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/mentorWorld.ts");
    const seat = (id: string, attitude: string, lean: number) => ({ id, today: { attitude, lean } });
    const groups = lib.axisGroups([seat("b", "可出手", .9), seat("a", "不做", .3), seat("c", "不做", .12), seat("e", "不做", .3), seat("d", "在防守", .1), { id: "x", today: null }, seat("y", "未看盘", 0)]);
    assert.deepEqual(groups.map((g: { attitude: string; people: { id: string }[] }) => [g.attitude, g.people.map(p => p.id).join("")]), [["在防守", "d"], ["不做", "cae"], ["可出手", "b"]],
      "从守到攻；没有人的档不摆；同一档里按离出手多近排，一样近的按编号，不叠成一摞");
    assert.deepEqual(lib.AXIS_ORDER, ["在防守", "不做", "等信号", "可出手"]);
    assert.equal(lib.tableSummary([{ appetite: "不对路" }, { appetite: "对路" }, { appetite: "不对路" }]), "1 位对路，2 位不对路");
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

test("大厅汇总和态度后面的半句：数出几位对上了、几位在防守，谁比上一篇更敢出手、谁收了手；对上哪张、在等什么、在用哪张防守的", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/mentorWorld.ts");
    const moved = (id: string, dir: string) => ({ id, name: id + "先生", from: "等信号", to: dir === "攻" ? "可出手" : "在防守", dir });
    const mood = { date: "2026-12-16", seen: 9, counts: { 可出手: 2, 等信号: 4, 在防守: 3, 不做: 0 }, prevDate: "2026-12-15", moved: [moved("甲", "攻"), moved("乙", "守"), moved("丙", "守")] };
    assert.deepEqual(lib.movedText(mood), ["甲先生比上一篇更敢出手", "乙先生、丙先生比上一篇收了手"]);
    assert.deepEqual(lib.movedText({ ...mood, moved: ["甲", "乙", "丙", "丁", "戊"].map(id => moved(id, "守")) }, 2), ["甲先生、乙先生 等 5 位比上一篇收了手"], "名字太多只列前几位");
    assert.deepEqual(lib.movedText({ ...mood, moved: [] }), []);
    assert.deepEqual(lib.fitText(today({ attitude: "可出手", ready: ["龙头接力（二板以上）", "冰点低吸"], waiting: null, using: [] })), { label: "对上", text: "龙头接力、冰点低吸" }, "打法用短名");
    assert.deepEqual(lib.fitText(today({ attitude: "等信号", ready: [], waiting: { mode: "龙头接力", lack: "明天要换手，" }, using: [] })), { label: "在等", text: "明天要换手" }, "句尾的标点去掉");
    assert.deepEqual(lib.fitText(today({ attitude: "在防守", ready: [], waiting: null, using: ["空仓等待（退潮期）"] })), { label: "在用", text: "空仓等待" });
    assert.equal(lib.fitText(today()), null, "早先的读数没有这几项，就不显示");
    assert.equal(lib.fitText(today({ attitude: "不做", ready: [], waiting: null, using: [] })), null);
    assert.deepEqual(lib.fitText(today({ attitude: "不做", ready: [], waiting: null, using: [], closest: { mode: "龙头接力（二板以上）", lacks: 3 } })), { label: "最近的", text: "龙头接力还差 3 样" }, "都还对不上时说离得最近的那张差几样");
    assert.deepEqual(lib.fitText(today({ attitude: "在防守", ready: [], waiting: null, using: ["空仓等待"], closest: { mode: "龙头接力", lacks: 2 } })), { label: "在用", text: "空仓等待" });
  });
});

test("看票之后、谁盯着这只票、他看过的票：都是程序拼的话", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/mentorWorld.ts");
    const after = { nextDate: "2026-12-17", open: 1.2, close: 10.01, limit: "up", days: 3, lastDate: "2026-12-21", total: 6.5 };
    assert.equal(lib.afterText(after), "12-17 涨停 +10.01%，到 12-21 累计 +6.50%");
    assert.equal(lib.afterText({ ...after, limit: null, close: -3.2, days: 1, total: -3.2 }), "12-17 收 -3.20%", "只过了一天就不说累计");
    assert.equal(lib.afterText({ ...after, limit: "down", close: -9.98, days: 2, total: -12 }), "12-17 跌停 -9.98%，到 12-21 累计 -12.00%");
    const mentors = [mentor("a", "甲先生", { today: today() }), mentor("b", "乙先生", { today: today({ watch: [{ stock: "别的" }] }) }), mentor("c", "丙先生", { today: today({ date: "2026-12-15" }) }), mentor("d", "丁先生")];
    assert.deepEqual(lib.namedBy(mentors, "600001").map((m: { id: string }) => m.id), ["a", "c"]);
    assert.deepEqual(lib.namedBy(mentors, "600001", "2026-12-16").map((m: { id: string }) => m.id), ["a"], "只数那一天点名的");
    const brief = (symbol: string, generatedAt: string) => ({ ...take("t" + symbol + generatedAt, "a", "再看看", "一句"), symbol, generatedAt });
    const list = lib.lookedList([brief("600001", "2026-12-16T02:00:00Z"), brief("600003", "2026-12-14T02:00:00Z")], [brief("600001", "2026-12-16T09:00:00Z"), brief("600002", "2026-12-15T09:00:00Z")]);
    assert.deepEqual(list.map((t: { symbol: string; own: boolean }) => [t.symbol, t.own]), [["600001", false], ["600002", false], ["600003", true]], "一只票只留最新的一份，新的在前；你请的标出来");
    assert.deepEqual(lib.stockSteps([{ step: "大盘", scope: "market" }, { step: "地位" }, { step: "仓位", scope: "self" }, { step: "量", scope: "stock" }]).map((o: { step: string }) => o.step), ["地位", "量"]);
  });
});

test("大厅·有看法：大字是今天的模拟看盘并写明模拟；今天开过口的都摆在攻守轴上；当红、经典分开；页脚写明不是本人", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Hall.tsx`, "Hall");
    const mentors = [
      mentor("a", "甲先生", { today: today({ attitude: "可出手", lean: 0.9, line: "主线还在，跟最高标。", ready: ["龙头接力（二板以上）"], waiting: null, using: [] }) }),
      mentor("b", "乙先生", { today: today({ attitude: "在防守", lean: 0.1, line: "亏钱效应太大，空仓。", ready: [], waiting: null, using: ["空仓等待"] }) }),
      mentor("c", "丙先生", { card: card("丙", 90, { tier: "classic" }), today: today({ date: "2026-12-15", line: "昨天的话。" }) }),
    ];
    const mood = { date: "2026-12-16", seen: 2, counts: { 可出手: 1, 等信号: 0, 在防守: 1, 不做: 0 }, prevDate: "2026-12-15",
      moved: [{ id: "a", name: "甲先生", from: "等信号", to: "可出手", dir: "攻" }, { id: "b", name: "乙先生", from: "等信号", to: "在防守", dir: "守" }] };
    const props = { hall: hall({ mentors, mood }) };
    const view = text(props), markup = html(props);
    assert.match(view, /^游资 AI 模拟 · 非本人/);
    assert.match(view, /主线还在，跟最高标。.*甲先生 模拟 · 12-16 收盘 打法对上了 对上：龙头接力 进他的房间/, "当红、日期最新的先说；态度后面带上对上了哪张");
    assert.match(view, /乙先生 在防守 1 甲先生 打法对上了 1 偏守 12-16 收盘 · 2 位看过盘 · 同一档里越靠右，离出手越近 偏攻 甲先生比上一篇更敢出手；乙先生比上一篇收了手。/, "从守到攻一档一段，每档写着几位；下面一句谁变了");
    assert.match(markup, /<div class="mx-axis-group" data-v="在防守" style="--n:1">.*?<p title="出手的打法今天都还对不上，止损、减仓、空仓等待这类防守的打法条件齐了"><span>在防守<\/span><b class="num">1<\/b><\/p>/, "人多的档占得宽；档名悬停说明这一档是怎么算的");
    assert.doesNotMatch(markup, /--rows|bottom:\d+px/, "不再把头像往上叠");
    assert.match(view, /乙先生 这两年还在场上 在防守 .*模拟 · 12-16 收盘 亏钱效应太大，空仓。 在用 空仓等待/, "名片上也带：在用哪张防守的打法");
    assert.doesNotMatch(text({ hall: hall({ mentors }) }), /位打法对上了|比上一篇/, "没有汇总就不出这一句");
    assert.match(markup, /aria-label="各人今天偏守还是偏攻"/);
    const seats = [...markup.slice(markup.indexOf("mx-axis-groups")).matchAll(/<button type="button"(?: data-on="true")? aria-label="([^"]+：[^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(seats, ["乙先生：在防守，亏钱效应太大，空仓。", "甲先生：打法对上了，主线还在，跟最高标。"], "按偏守到偏攻排；只放当天开过口的");
    assert.match(view, /当红 2 位，这两年还在场上 .*甲先生.*乙先生.* 经典 1 位，留下了完整打法的老一辈 .*丙先生/);
    assert.match(view, /丙先生 .*模拟 · 12-15 收盘 昨天的话。/);
    assert.match(view, /名字对应市场上公开发过言的交易者。页面上的看盘、看票和聊天都是 AI 按公开资料模拟，不是本人发言/);
    assert.match(view, /「之后」的涨跌是行情事实，不代表谁说得对。都不构成投资建议。$/);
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
    assert.doesNotMatch(markup, /各人今天偏守还是偏攻|mx-axis/);
    assert.equal(count(markup, /<div class="mx-dots">/), 1);
    assert.match(markup, /<button type="button" aria-label="甲先生" data-on="true">/);
    assert.match(view, /乙先生 .*近期动向 · 11-02 近期在做低吸。/, "没有语录用近期动向");
    assert.match(view, /AI 模拟 · 非本人/);
  });
});

test("大厅会诊区：同一只票按对路 / 再看看 / 不对路分三栏，没人的写「没有」；最认它和最不认它的各说一句并带它在他眼里是什么票；会诊之后怎么走的、几位盯着它；点进去看几位", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/Hall.tsx`, "Hall");
    const mentors = [mentor("a", "甲先生", { card: card("甲", 10, { tier: "classic" }) }), mentor("b", "乙先生"), mentor("c", "丙先生", { today: today() })];
    const after = { nextDate: "2026-12-17", open: 1.2, close: 10.01, limit: "up", days: 3, lastDate: "2026-12-21", total: 6.5 };
    const table = [{ symbol: "600001", name: "样本甲", date: "2026-12-16", close: 12.3, change: 3.456, trend: [1, 2, 3], after,
      takes: [take("t1", "a", "对路", "甲觉得能做。", { role: "板块龙头" }), take("t2", "b", "不对路", "乙不做这种。"), take("t3", "c", "不对路", "丙也不做。")] }];
    const props = { hall: hall({ mentors, table }) };
    const view = text(props), markup = html(props);
    assert.match(view, /大家都在盯 12-16 收盘会诊 · 同一只票，各看各的/);
    assert.match(view, /样本甲 600001 \+3\.46% 会诊之后 12-17 涨停 \+10\.01%，到 12-21 累计 \+6\.50% 对路 再看看 没有 不对路 甲先生 板块龙头 甲觉得能做。 乙先生 乙不做这种。 1 位把它列进了盯着的票 看 3 位怎么说/,
      "最认它的和最不认它的各说一句；不对路的两位里当红的乙出来说");
    assert.doesNotMatch(view, /丙也不做。/);
    const one = text({ hall: hall({ mentors, table: [{ ...table[0], after: null, takes: [take("t2", "b", "不对路", "乙不做这种。"), take("t3", "c", "不对路", "丙也不做。")] }] }) });
    assert.equal(count(one, /乙不做这种。/g), 1, "只有一种态度时只说一句");
    assert.doesNotMatch(one, /丙也不做。|会诊之后/, "会诊当天还没有之后");
    assert.match(markup, /<div data-v="对路"><dt>对路<\/dt><dd><span title="甲先生（板块龙头）：甲觉得能做。">/);
    assert.equal(count(markup.slice(markup.indexOf('data-v="不对路"')), /<span title="/g), 2);
    assert.match(markup, /href="\/distillation\?stock=600001"/);
    assert.match(markup, /<svg class="mx-spark[^"]*"/);
    assert.match(markup, /<div class="mx-consults" data-n="1">/, "只有一只时铺满，不在右边留一大块空");
    assert.match(html({ hall: hall({ mentors, table: [table[0], { ...table[0], symbol: "600002" }, { ...table[0], symbol: "600003" }, { ...table[0], symbol: "600004" }] }) }), /<div class="mx-consults" data-n="3">/);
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
async function table(r: Renderer, takes: unknown[] | null, entry = "/distillation?stock=600001", mentors: unknown[] = people) {
  const { html, text } = await mount(r, `${M}/Table.tsx`, "StockTable", entry);
  const { stockKey } = await r.load(`${M}/Table.tsx`);
  const client = fresh(r);
  if (takes) client.setQueryData(stockKey("600001"), { symbol: "600001", takes });
  const props = { symbol: "600001", hall: hall({ mentors }) };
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

test("一只票的看法页·有结果：一句话数人数；按对路到不对路排；每位一张卡写它在他眼里是什么票、他对大盘的态度、他的顺序和等什么；看过之后怎么走的；点开一位看完整看法和「追问他」；看过的不再请；再请也是一次一位，盯着它的人排前面", async () => {
  await withRenderer(async r => {
    const after = { nextDate: "2026-12-17", open: 0.5, close: 2, limit: null, days: 1, lastDate: "2026-12-17", total: 2 };
    const stance = { date: "2026-12-16", slot: "收盘", attitude: "在防守", line: "今天不是我的盘。" };
    const takes = [stockTake("b", { appetite: "不对路", stance, after }, { line: "乙：不追。", want: "乙等回封。", role: "后排跟风" }), stockTake("a", { appetite: "对路" }, { line: "甲：能做。" })];
    const { view, markup } = await table(r, takes);
    assert.match(view, /^大厅 样本甲 600001 1 位对路，1 位不对路 AI 模拟 · 非本人/);
    assert.match(view, /12-16 看过之后 12-17 收 \+2\.00%/, "看过之后这只票怎么走的：行情事实，摆在看法旁边");
    assert.ok(view.indexOf("甲：能做。") < view.indexOf("乙：不追。"), "对路排在不对路前面");
    assert.match(view, /乙先生 12-16 收盘 不对路 后排跟风 乙：不追。 他这会儿对大盘 在防守 先看情绪 再看位置 最后看量 等 乙等回封。/, "票对不对路和他对大盘的态度分开摆");
    assert.match(view, /甲先生 12-16 收盘 对路 高位的跟风 甲：能做。 先看情绪/, "没带大盘态度的那份不摆这一行");
    assert.deepEqual([...markup.matchAll(/<li data-ok="([^"]+)" title="[^"]*"><i><\/i>([^<]+)<\/li>/g)].slice(0, 3).map(m => [m[1], m[2]]),
      [["过关", "先看情绪"], ["存疑", "再看位置"], ["不过", "最后看量"]]);
    assert.match(view, /再请一位看看 一次请一位/);
    const invite = view.slice(view.indexOf("再请一位看看"));
    assert.doesNotMatch(invite, /甲先生|乙先生/, "看过的不在邀请里");
    assert.match(invite, /丙先生 丁先生 戊先生 己先生 先选一位/, "剩下的人里默认谁都不勾");
    assert.doesNotMatch(view, /追问他/, "没点开时不出完整看法");
    // 最近一次看盘把这只票列进盯着的票的人排在前面，并标出来：他们本来就在看它
    const watching = people.map(m => m.id === "e" ? mentor("e", "戊先生", { today: today() }) : m);
    const named = (await table(r, takes, undefined, watching)).view;
    assert.match(named.slice(named.indexOf("再请一位看看")), /^再请一位看看 前 1 位 12-16 看盘时把它列进了盯着的票。一次请一位，用你接入的 AI 看一遍；刚看过的直接给你，不再调 AI 戊先生 盯着它 丙先生 丁先生 己先生 先选一位/);

    const opened = await table(r, takes, "/distillation?stock=600001&open=b");
    assert.match(opened.markup, /<button type="button" class="mx-voice[^"]*"[^>]*aria-pressed="true"/);
    assert.match(opened.view, /乙先生 追问他 样本甲 600001/);
    assert.match(opened.view, /乙先生这会儿对大盘 在防守 今天不是我的盘。 12-16 收盘的看盘 看完之后 12-17 收 \+2\.00%/);
    assert.match(opened.view, /他要看到 乙等回封。 看到就划掉 开盘直接低开 5 个点。/);
  });
});

test("看票详情：它在他眼里是什么票和对不对路、一句话、他对大盘的态度和看完之后的走势、圈出来的 K 线、他按顺序看的每一步写明过关 / 存疑 / 不过；要看到什么、看到就划掉；没取到的资料收起来", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, `${M}/StockTake.tsx`, "StockTakeView");
    const entry = stockTake("a", {
      question: "反包还有没有戏？", unverified: ["80", "5"], gaps: ["龙虎榜还没公布", "分时没取到"],
      ownSeats: [{ date: "2026-12-12", seat: "某营业部", net: 123456789 }, { date: "2026-12-11", seat: "某营业部", net: null }],
    }, { like: { date: "2021-03-02", stock: "旧样本", why: "也是高位分歧。" } });
    const modes = [{ id: "m1", title: "龙头接力（二板以上）" }];
    const view = text({ entry, modes }), markup = html({ entry, modes });
    assert.match(view, /^样本甲 600001 11\.30 \+1\.80% 12-16 收盘 高位的跟风 再看看 你问：反包还有没有戏？/);
    assert.match(view, /位置太高，我不追。.*这票我看了，节奏走完了。/);
    // 他对大盘的态度、看完之后怎么走的：和「对不对路」分开摆
    const stance = { date: "2026-12-16", slot: "收盘", attitude: "在防守", line: "今天不是我的盘。" }, after = { nextDate: "2026-12-17", open: -1, close: -3.2, limit: null, days: 1, lastDate: "2026-12-17", total: -3.2 };
    const sided = html({ entry: stockTake("a", { stance, after }), modes: [{ id: "m1", title: "断板就走（防守）", side: "defend" }], name: "甲先生" });
    assert.match(seen(sided), /位置太高，我不追。 位置太高，我不追。 甲先生这会儿对大盘 在防守 今天不是我的盘。 12-16 收盘的看盘 看完之后 12-17 收 -3\.20% 这票我看了/);
    assert.match(sided, /<p class="mx-after"><b>看完之后<\/b><span class="num [^"]*">12-17 收 -3\.20%<\/span><\/p>/);
    assert.match(seen(sided), /断板就走 防守 差一步 缺换手。/, "防守的打法标出来");
    assert.match(markup, /aria-label="近 6 个交易日日 K，圈出 1 处"/);
    assert.match(view, /1 12-12 首板放量/);
    assert.match(view, /过关 先看情绪 涨停 80 家 情绪还行。 存疑 再看位置 已经 5 板 高了。 不过 最后看量 缩量一字 买不进。/);
    assert.deepEqual([...markup.matchAll(/<li data-ok="([^"]+)"/g)].map(m => m[1]), ["过关", "存疑", "不过"]);
    assert.match(markup, /<span class="num mh-n" data-unverified="" title="这个数字没在当日数据里找到">80<\/span>/, "没对上的数字画虚线");
    assert.match(view, /他要看到 明天换手板回封。 看到就划掉 开盘直接低开 5 个点。/);
    assert.match(view, /龙头接力 差一步 缺换手。/, "打法用短名");
    assert.match(view, /想起以前一笔 2021-03-02 旧样本：也是高位分歧。/);
    assert.match(view, /市场公认的他的席位上过这只票 12-12 净额 \+1\.23 亿；12-11 净额没披露。席位归属是市场说法，交易所没有披露。/);
    assert.match(view, /画虚线的数字没在当天资料里对上：80、5。 有 2 项资料这次没取到，他是在没有它们的情况下说的 龙虎榜还没公布 分时没取到$/);
    assert.match(markup, /<details><summary>有 2 项资料这次没取到/, "取数的技术说明收起来，点开才列");
    const clean = text({ entry: stockTake("a"), modes });
    assert.doesNotMatch(clean, /画虚线|这次没取到|你问：|想起以前一笔|席位|这会儿对大盘|看完之后/, "没有的不留空壳");
    assert.doesNotMatch(html({ entry: stockTake("a", { bars: [] }), modes }), /<svg width=/, "K 线不够两天不画");
  });
});

test("聊两句：没聊过时给几句开场白，跟着他今天的态度和盯着的票走；带着一只票来就先给针对那只票的几句；聊过的按人分左右，换了票写「说的是」；没对上的数字画虚线；有记录才能清空", async () => {
  await withRenderer(async r => {
    const { openers, stockOpeners } = await r.load(`${M}/TalkDesk.tsx`);
    assert.deepEqual(openers(room({ today: today() })), ["你现在在等什么？", "样本甲要看到什么你才认？", "「甲标签一」具体怎么做？", "最近手感怎么样？", "连亏了几天，你会怎么办？"]);
    assert.deepEqual([today({ attitude: "可出手" }), today({ attitude: "在防守" }), today({ attitude: "不做" })].map(t => openers(room({ today: t }))[0]), ["今天哪张打法对上了？", "今天为什么收着手？", "今天为什么不做？"]);
    const classic = room({ today: null, persona: { ...room().persona, card: card("甲", 1, { tier: "classic" }) } });
    assert.deepEqual(openers(classic), ["今天这盘你怎么看？", "「甲标签一」具体怎么做？", "现在的行情，你那套还管用吗？", "连亏了几天，你会怎么办？"]);
    assert.deepEqual(stockOpeners("样本甲"), ["样本甲你怎么看？", "样本甲要看到什么你才认？", "样本甲出现什么你就划掉？", "样本甲像你以前做过的哪一笔？"]);
    for (const line of [...openers(room({ today: today() })), ...stockOpeners("样本甲")]) assert.doesNotMatch(line, /买|卖|目标价|能不能涨/, "开场白不往买卖建议上引");

    const { html, text } = await mount(r, `${M}/TalkDesk.tsx`, "TalkDesk");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const key = queryKeys.own.any("mentor-talk", "m-a");
    const empty = fresh(r);
    empty.setQueryData(key, { lines: [] });
    const hello = text({ room: room(), symbol: "600001" }, empty);
    assert.match(hello, /甲先生的模拟视角在这。说说样本甲？ 样本甲你怎么看？ 样本甲要看到什么你才认？ 样本甲出现什么你就划掉？ 样本甲像你以前做过的哪一笔？/, "带着票来：名字从他盯着的、看过的里找");
    assert.match(text({ room: room(), symbol: "600009" }, empty), /说说600009？ 600009你怎么看？/, "找不到名字就用代码");
    assert.match(text({ room: room(), symbol: "" }, empty), /甲先生的模拟视角在这。想问什么直接问。 今天哪张打法对上了？ 样本甲要看到什么你才认？/);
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
    assert.doesNotMatch(view, /今天哪张打法对上了|接着聊/, "聊过了不再给开场白；没带票来也没有针对票的快捷问题");
    assert.match(text({ room: room(), symbol: "600001" }, talked), /接着聊样本甲 样本甲你怎么看？ 样本甲要看到什么你才认？ 样本甲出现什么你就划掉？/, "带着票接着聊：一点就问，不用自己打字");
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
      stockTake("ghost"), ...["a", "b", "c", "d", "e"].map((id, i) => stockTake(id, { id: "t" + id, appetite: ["对路", "再看看", "不对路"][i % 3] }, { line: id + " 的一句" })),
    ] });
    const view = text({ symbol: "600001" }, filled), markup = html({ symbol: "600001" }, filled);
    assert.match(view, /^甲先生 对路 a 的一句 乙先生 再看看 b 的一句 丙先生 不对路 c 的一句 丁先生 对路 d 的一句 都怎么看 → AI 模拟 · 非本人$/);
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
