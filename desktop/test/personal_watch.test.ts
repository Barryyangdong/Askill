// 专属盯盘的界面：规则现在摆哪份读数、一天的经过、盯盘视图、三步新建、没规则时的说明、全站提醒。
// 组件一律渲染出来看用户看得到的字；判定本身在 orchestrator/test/personal_watch.test.ts。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";
import {
  type Day, type Plan, type Snapshot, type Stock, type Summary, type View,
  alertPath, auctionStage, briefKey, byPct, claimOnce, dayStory, defaultMinUp, draftOpens, freshAlerts, headline, loadAlertPrefs, loadSeen, markSeen, observedPlans, pctText, railStatus, ruleText, saveAlertPrefs, saveSeen, takeAlerts,
  sinceFirst, spanText, statusText, stockState, stockStateText,
} from "../src/verticals/finance/shortline/personal/model.ts";
import { queryKeys } from "../src/verticals/finance/lib/query/keys.ts";

const date = "2026-12-18";
const plan: Plan = { name: "机器人 · 我的票", id: "id-1", theme: "t", theme_name: "示例题材", created_at: "2026-12-17T14:10:00Z",
  version: 1, previous: null, min_sealed: 5, min_up: 2, codes: ["600001", "600002", "600003"], stopped_at: null };
const stock = (code: string, name: string, price: number | null, last: number | null, up: boolean | null, more: Partial<Stock> = {}): Stock =>
  ({ code, name, price, last_close: last, up, time: "10:00:00", source: null, reason: null, ...more });
const list = [stock("600003", "示例丙", 9.8, 10, false), stock("600001", "示例甲", 11, 10, true, { sealed: true }), stock("600002", "示例乙", 10.4, 10, true)];
function point(hm: string, met: boolean | null, more: Partial<Snapshot> = {}): Snapshot {
  const at = `${date}T${hm}:00+08:00`;
  return { at, scanned_at: at, universe_date: "2026-12-17", met, sealed: met === null ? null : met ? 6 : 4, sealed_codes: met ? ["600009", "600010"] : [],
    theme_total: 9, theme_valid: met === null ? 0 : 9, up: met === null ? null : met ? 2 : 1, stocks: list, reason: met === null ? "题材行情没取到" : null, ...more };
}
const first = point("09:54", true), lost = point("10:40", false), again = point("11:08", true);
const day: Day = { plan, date, latest: point("14:23", true), first, lost, transitions: [lost, again], close: null, gaps: [], samples: 120, changes: 2 };
const view: View = { date, today: date, dates: [date], plans: [plan], records: [day], live: { "id-1": point("14:24", true) }, live_fresh: true,
  names: { "600009": "示例涨停一", "600010": "示例涨停二" }, universe_date: "2026-12-17", notice: null, max_plans: 10, max_codes: 50 };
const root = "/src/verticals/finance/shortline/personal/";
/** 组件里有站内链接：包在路由里渲染 */
async function drawer(r: Renderer) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return (component: unknown, props: object, client?: unknown) =>
    textOf(r.html(() => createElement(MemoryRouter, null, createElement(component as never, props)), {}, client ? { client: client as never } : undefined));
}

test("每条规则摆哪份读数：今天开着的用现算的，收盘核对过的用收盘的，往日和停掉的用留存的", () => {
  const renewed = { ...plan, id: "new", version: 2 };
  // 今天：先列开着的规则，再列今天有记录但已经换版或停掉的
  assert.deepEqual(observedPlans({ ...view, plans: [renewed] }).map(r => r.plan.id), ["new", "id-1"]);
  // 往日只列那天留下记录的，不混入之后才建的
  assert.deepEqual(observedPlans({ ...view, plans: [renewed], today: "2026-12-19" }).map(r => r.plan.id), ["id-1"]);
  assert.equal(headline(view, plan, day).kind, "live");
  assert.equal(headline(view, plan, day).snap, view.live["id-1"]);
  assert.equal(headline(view, plan, { ...day, close: point("15:01", false) }).kind, "close");
  assert.equal(headline(view, { ...plan, stopped_at: "2026-12-18T05:00:00Z" }, day).kind, "last");
  assert.equal(headline({ ...view, today: "2026-12-19" }, plan, day).snap, day.latest);
  // 刚保存、后台还没核对过：页面现算的读数照样有
  assert.equal(headline(view, plan).kind, "live");
  assert.deepEqual(headline({ ...view, live: {} }, plan), { snap: null, kind: "none" });
  assert.deepEqual([statusText(first), statusText(lost), statusText(point("10:00", null)), statusText(null)], ["已满足", "未满足", "读数不全", "等行情"]);
  assert.deepEqual([statusText(first, true), statusText(lost, true), statusText(point("15:01", null), true)], ["收盘满足", "收盘未满足", "收盘读数不全"]);
  // 规则列表：在盯的写现在的结论；今天已经停掉的不摆停之前的结论（看着像还在盯），收盘核对过的结论照写、另注已停止；回看往日照那天的写
  const stopped = { ...plan, stopped_at: "2026-12-18T05:00:00Z" };
  assert.deepEqual(railStatus(view, plan, day), { text: "已满足", tone: "met", note: null });
  assert.deepEqual(railStatus({ ...view, plans: [renewed] }, stopped, { ...day, plan: stopped }), { text: "已停止", tone: "off", note: null });
  assert.deepEqual(railStatus({ ...view, plans: [] }, stopped, { ...day, plan: stopped, close: point("15:01", false) }), { text: "收盘未满足", tone: "unmet", note: "已停止" });
  assert.deepEqual(railStatus({ ...view, plans: [], today: "2026-12-19" }, stopped, { ...day, plan: stopped }), { text: "已满足", tone: "met", note: null });
});

test("一天的经过按时间排；名单按涨幅排，每只的状态跟着规则要的那一档", () => {
  assert.deepEqual(dayStory({ ...day, close: point("15:01", true) }).map(p => [p.at.slice(11, 16), p.label]),
    [["09:54", "首次满足"], ["10:40", "不再满足"], ["11:08", "再次满足"], ["15:01", "收盘满足"]]);
  assert.deepEqual(dayStory({ ...day, first: null, lost: null, transitions: [], close: point("15:01", null) }).map(p => p.label), ["收盘读数不全"]);
  assert.deepEqual(byPct([...list, stock("600004", "示例丁", null, null, null)]).map(s => s.code), ["600001", "600002", "600003", "600004"]);
  assert.deepEqual([pctText(10), pctText(-2), pctText(0), pctText(null)], ["+10.00%", "-2.00%", "0.00%", "—"]);
  const [c, a, b] = list as [Stock, Stock, Stock];
  assert.deepEqual([stockStateText(a), stockStateText(b), stockStateText(c)], ["涨停", "高于昨收", "低于昨收"]);
  // 选了涨 5% 以上：达到的写这一档，没达到的照实写高于昨收
  assert.equal(stockStateText(stock("600005", "示例戊", 10.6, 10, true), "pct5"), "涨 5% 以上");
  assert.equal(stockStateText(stock("600005", "示例戊", 10.4, 10, false), "pct5"), "高于昨收");
  assert.equal(stockState(stock("600006", "示例己", 10.4, 10, true), "sealed"), "sealed");
  // 没取到的不当成没涨
  assert.equal(stockStateText(stock("600007", "示例庚", null, null, null, { reason: "今日无报价" })), "今日无报价");
  assert.equal(stockStateText(stock("600008", "示例辛", null, 10, null, { reason: "没取到报价" })), "没取到报价");
  assert.equal(stockStateText(stock("600008", "示例辛", null, 10, null)), "没取到");
  assert.deepEqual([defaultMinUp("up", 10), defaultMinUp("pct3", 10), defaultMinUp("pct5", 10), defaultMinUp("sealed", 10), defaultMinUp("up", 1)], [5, 4, 1, 1, 1]);
  assert.equal(ruleText(plan), "示例题材涨停达到 5 家，同时名单里至少 2 / 3 只高于昨收");
  assert.equal(ruleText({ ...plan, bar: "sealed" }), "示例题材涨停达到 5 家，同时名单里至少 2 / 3 只涨停");
});

test("不满足时说清和首次满足那一刻差在哪：两个数各从几到几、哪几只掉了队；读数不齐的不比", () => {
  const then = point("09:54", true), later = point("10:40", false, { stocks: [list[0]!, list[1]!, { ...list[2]!, price: 9.9, up: false }] });
  assert.equal(sinceFirst(then, later, plan), "题材涨停 6 → 4 家，名单里高于昨收的 2 → 1 只。示例乙不再高于昨收。");
  const more = point("11:20", true, { sealed: 6, up: 3, stocks: list.map(s => ({ ...s, up: true })) });
  assert.equal(sinceFirst(then, more, { ...plan, bar: "pct3" }), "题材涨停仍是 6 家，名单里涨 3% 以上的 2 → 3 只。示例丙也涨 3% 以上了。");
  // 同一时刻、没有首次满足、成分换了、有没取到的：都不比
  assert.equal(sinceFirst(then, then, plan), null);
  assert.equal(sinceFirst(null, later, plan), null);
  assert.equal(sinceFirst(then, { ...later, universe_date: "2026-12-18" }, plan), null);
  assert.equal(sinceFirst(then, { ...later, theme_valid: 7 }, plan), null);
  assert.equal(sinceFirst(then, { ...later, stocks: [list[0]!, list[1]!, { ...list[2]!, up: null }] }, plan), null);
  assert.deepEqual([spanText(20), spanText(19 * 60), spanText(60 * 60), spanText(81 * 60), spanText(null), spanText(undefined)], ["不到 1 分钟", "19 分钟", "1 小时", "1 小时 21 分", "", ""]);
});

test("盯盘视图：结论、两个数、今天的经过和名单一眼看到；没取到的不写成零；从提醒点进来看那一刻", async () => {
  await withRenderer(async r => {
    const draw = await drawer(r);
    const { Board } = await r.load(root + "Board.tsx");
    const now = draw(Board, { view, plan, record: day });
    assert.match(now, /已满足 此刻 · 14:24:00/);
    assert.match(now, /示例题材涨停达到 5 家，同时名单里至少 2 \/ 3 只高于昨收时提醒/);
    assert.match(now, /09:54 首次满足 10:40 不再满足 11:08 再次满足/);
    assert.match(now, /示例题材里涨停 6 家 · 要 5 家/);
    assert.match(now, /名单 3 只里高于昨收 2 只 · 要 2 只/);
    assert.match(now, /示例题材里涨停的 2 只 示例涨停一 示例涨停二/);
    // 名单按涨幅从高到低
    assert.match(now, /示例甲 600001 11\.00 \+10\.00% 涨停 示例乙 600002 10\.40 \+4\.00% 高于昨收 示例丙 600003 9\.80 -2\.00% 低于昨收/);
    assert.match(now, /今天核对了 120 轮，满足和不满足之间变了 2 次/);
    assert.doesNotMatch(now, /回到现在|还没有读数/);

    const moment = draw(Board, { view, plan, record: day, event: "lost" });
    assert.match(moment, /不再满足 10:40:00 那一刻/);
    assert.match(moment, /示例题材里涨停 4 家 · 要 5 家/);
    assert.match(moment, /和首次满足时（09:54）比：题材涨停 6 → 4 家，名单里高于昨收的 2 → 1 只。/);
    assert.match(moment, /回到现在/);
    assert.match(draw(Board, { view, plan, record: { ...day, first_span_seconds: 46 * 60 } }), /今天核对了 120 轮，首次满足维持了 46 分钟，满足和不满足之间变了 2 次/);
    assert.doesNotMatch(now, /和首次满足时/);
    // 只有首次满足这一次变化时，经过里已经说清了，不再重复数一遍
    assert.match(draw(Board, { view, plan, record: { ...day, lost: null, transitions: [], changes: 1 } }), /今天核对了 120 轮。/);

    // 行情断了：说读数不全、写原因，不出现 0 家 0 只
    const broken = { ...view, live: { "id-1": point("14:24", null, { stocks: [stock("600001", "示例甲", null, null, null, { reason: "没取到报价" })] }) } };
    const unknown = draw(Board, { view: broken, plan, record: day });
    assert.match(unknown, /读数不全/);
    assert.match(unknown, /题材行情没取到。没取到的不当成没涨/);
    assert.match(unknown, /示例题材里涨停 — 家 · 要 5 家/);
    assert.match(unknown, /1 只没取到，按取到的算/);
    assert.doesNotMatch(unknown, / 0 家 · 要| 0 只 · 要/);

    // 收盘核对过：说收盘结果；有没读全的时段要标出来；反复太多说明只留了哪些
    const closed = draw(Board, { view: { ...view, live_fresh: false }, plan, record: { ...day, close: point("15:01", false), changes: 16,
      gaps: [{ from: `${date}T13:05:00+08:00`, to: `${date}T13:09:00+08:00`, reason: "行情没更新" }] } });
    assert.match(closed, /收盘未满足 12-18 收盘/);
    assert.match(closed, /变了 16 次。经过里只留首次满足、首次不再满足和最近 10 次变化/);
    assert.match(closed, /有 1 段时间没读全行情，这些时候的状态不确定 13:05:00 — 13:09:00 行情没更新/);

    // 往日停掉的规则：留存的最后一份
    const past = draw(Board, { view: { ...view, today: "2026-12-19", live: {} }, plan: { ...plan, stopped_at: "2026-12-18T06:30:00Z" }, record: day });
    assert.match(past, /已满足 12-18 14:23 最后一次读到/);
    assert.match(past, /12-18核对了 120 轮/);

    // 刚保存：盘中说半分钟内开始，收盘后说下个交易时段；什么都没有时不摆空表
    assert.match(draw(Board, { view, plan }), /这条规则刚开始盯：后台下一轮核对起算/);
    assert.match(draw(Board, { view: { ...view, live_fresh: false }, plan }), /已满足 12-18 14:24 的读数 · 交易时段约每半分钟更新/);
    assert.match(draw(Board, { view: { ...view, live_fresh: false }, plan }), /后台从下一个交易时段起盯/);
    const empty = draw(Board, { view: { ...view, live: {} }, plan });
    assert.match(empty, /等行情/);
    assert.match(empty, /还没有读数 规则已保存。交易时段由后台持续核对，关掉页面也照常核对，提醒放进站内消息。/);
    assert.doesNotMatch(empty, /我的名单/);
  });
});

test("新建规则分三步，一屏一件事：先选题材（按涨停家数排），再定名单，最后设两个数和名单怎样算跟上", async () => {
  await withRenderer(async r => {
    const draw = await drawer(r);
    const { RuleEditor } = await r.load(root + "RuleEditor.tsx");
    const noop = () => {};
    const props = { view, busy: false, cancel: noop, submit: noop, error: "" };
    const catalog = { date: "2026-12-17", as_of: `${date}T10:00:00+08:00`, themes: [
      { code: "u", name: "另一个题材", members: 30, sealed: 2 }, { code: "t", name: "示例题材", members: 9, sealed: 6 }, { code: "v", name: "没读数的题材", members: 80, sealed: null }] };
    const stocks = [{ code: "600001", name: "示例甲" }, { code: "600002", name: "示例乙" }, { code: "600003", name: "示例丙" }];
    const seeded = () => { const c = r.queryClient(); c.setQueryData(queryKeys.market.view("personal_watch_catalog", "live"), catalog); return c; };

    assert.match(draw(RuleEditor, { ...props, draft: { stocks: [] } }), /新建规则 1 选题材 2 定名单 3 设条件 取消 盯哪个题材？ 正在读取题材…/);

    const step1 = draw(RuleEditor, { ...props, draft: { stocks: [] } }, seeded());
    assert.match(step1, /示例题材 成分 9 只 涨停 6 家 另一个题材 成分 30 只 涨停 2 家 没读数的题材 成分 80 只 涨停 —/);
    assert.match(step1, /涨停家数是 12-18 10:00 的读数。/);
    assert.match(step1, /先选一个题材 下一步$/);
    assert.doesNotMatch(step1, /开始盯盘|上一步|涨停达到几家/);

    // 调整：直接到第三步，条件照原来的摆好；只有一个主按钮
    const client = seeded();
    client.setQueryData(queryKeys.own.any("personal-watch-probe", "600001,600002,600003", "t", "up"), { snapshot: lost, overlap: [], names: {} });
    const edit = draw(RuleEditor, { ...props, draft: { from: plan, replace: true, stocks } }, client);
    assert.match(edit, /调整规则/);
    assert.match(edit, /两个数同时达到就提醒 示例题材里涨停达到几家/);
    assert.match(edit, /12-18 10:40 涨停 4 家，成分共 9 只。/);
    assert.match(edit, /名单 3 只里几只高于昨收 高于昨收 涨 3% 以上 涨 5% 以上 涨停/);
    assert.match(edit, /12-18 10:40 有 1 只高于昨收。名单里：示例甲 \+10\.00%、示例乙 \+4\.00%、示例丙 -2\.00%/);
    assert.match(edit, /按这两个数，12-18 10:40 时还没满足：涨停还差 1 家，名单还差 1 只。/);
    assert.match(edit, /示例题材涨停达到 5 家，同时名单里至少 2 \/ 3 只高于昨收时提醒 保存后按新的条件盯，之前的记录还在。每天最多提醒三次：首次满足、之后不再满足、收盘结果。 上一步 保存$/);
    assert.doesNotMatch(edit, /开始盯盘/);

    // 复制：另起一条，名字带「副本」，沿用原来那一档
    const copyClient = seeded();
    copyClient.setQueryData(queryKeys.own.any("personal-watch-probe", "600001,600002,600003", "t", "sealed"), { snapshot: { ...first, scanned_at: new Date().toISOString(), up: 2 }, overlap: [], names: {} });
    const copied = r.html(() => createElement(RuleEditor, { ...props, draft: { from: { ...plan, bar: "sealed" }, stocks } }), {}, { client: copyClient as never });
    assert.match(copied, /value="机器人 · 我的票 · 副本"/);
    const copy = textOf(copied);
    assert.match(copy, /复制规则/);
    assert.match(copy, /名单 3 只里几只涨停/);
    assert.match(copy, /按这两个数，此刻已经满足：保存后第一轮核对就会提醒你。/);
    assert.match(copy, /只涨停时提醒 保存后每个交易日都盯，直到你停掉。.* 上一步 开始盯盘$/);
  });
});

test("盯盘、今日速览上的那一条：写首次满足和最近一次变化，后来又满足了的不会还停在「不再满足」", async () => {
  await withRenderer(async r => {
    const draw = await drawer(r);
    const { PersonalStrip } = await r.load(root + "PersonalStrip.tsx");
    const row = { name: plan.name, id: plan.id, at: point("11:20", true).at, closed: false, met: true, total: 3, min_sealed: 5, min_up: 2, sealed: 6, up: 2, first: first.at, lost: lost.at };
    const strip = (more: object) => {
      const client = r.queryClient();
      client.setQueryData(briefKey(), { today: date, date, rows: [{ ...row, ...more }] });
      return draw(PersonalStrip, {}, client);
    };
    assert.match(strip({ changed: { at: again.at, met: true } }), /已满足 涨停 6 家 · 名单 2 \/ 3 09:54 首次满足 11:08 再次满足 1 条规则/);
    assert.match(strip({ met: false, changed: { at: lost.at, met: false } }), /09:54 首次满足 10:40 不再满足 1 条规则/);
    assert.match(strip({ met: false, changed: { at: point("11:15", false).at, met: false } }), /09:54 首次满足 11:15 又不满足 1 条规则/);
    assert.match(strip({ lost: null, changed: null }), /09:54 首次满足 1 条规则/);
  });
});

test("没有规则时讲清楚这是干什么的、给一个可以点的示例和一个新建按钮", async () => {
  await withRenderer(async r => {
    const draw = await drawer(r);
    const { Preview } = await r.load(root + "Preview.tsx");
    const text = draw(Preview, { create() {} });
    assert.match(text, /题材起来了，我的票跟上没有？/);
    assert.match(text, /示例 · 数字是编的/);
    assert.match(text, /09:40 还差一点 10:12 条件满足 10:31 不再满足 15:00 收盘结果/);
    assert.match(text, /题材里涨停 5 家 · 要 5 家 名单 6 只里高于昨收 4 只 · 要 4 只/);
    assert.match(text, /09:25 竞价结果出来先核对一次，交易时段约每半分钟核对一次/);
    assert.match(text, /接到微信、飞书群、企业微信群或钉钉群，短线王开着就能收到/);
    assert.match(text, /名单最多 50 只。每条规则每天最多提醒三次（首次满足、之后不再满足、收盘结果），几条一起变时合成一条，不会刷屏/);
    assert.match(text, /不读你的持仓和成交，不给买卖建议/);
    assert.match(text, /新建规则$/);
    // 正在保存、停止时点不了
    assert.match(r.html(Preview, { create() {}, disabled: true }), /<button[^>]*disabled=""[^>]*>新建规则<\/button>/);
  });
});

test("全站提醒：刚发生、没看过的才弹，几个标签页都弹、看过一处其余收起、只一个出声；出声和系统通知默认关；没规则和非交易时段少取", async () => {
  const at = Date.parse(`${date}T10:12:05+08:00`);
  const iso = (ms: number) => new Date(ms).toISOString();
  const summary: Summary = { today: date, date, rows: [
    { id: "a", name: "规则甲", at: iso(at), met: true, closed: false, theme_name: "示例题材", total: 3, bar: "pct5",
      events: [{ kind: "first", at: iso(at - 20_000), met: true, sealed: 6, up: 2 }] },
    { id: "b", name: "规则乙", at: iso(at), met: false, closed: false, theme_name: "另一个题材", total: 8,
      events: [{ kind: "first", at: iso(at - 50 * 60_000), met: true, sealed: 5, up: 4 }, { kind: "lost", at: iso(at - 5_000), met: false, sealed: null, up: null }] },
  ] };
  const fresh = freshAlerts(summary, new Set(), at);
  assert.deepEqual(fresh.map(a => [a.key, a.title, a.detail]), [
    ["pw-a-2026-12-18-first", "规则甲 · 条件满足", "示例题材涨停 6 家，名单 2 / 3 只涨 5% 以上"],
    ["pw-b-2026-12-18-lost", "规则乙 · 条件不再满足", "读数不全，点开看看"],
  ]);
  assert.equal(fresh[0]!.speech, "专属盯盘，规则甲，条件满足。示例题材涨停6家，名单2只涨超百分之五。");
  // 提醒过的不再弹；五十分钟前的事不补弹；看往日不弹
  assert.deepEqual(freshAlerts(summary, new Set(["pw-a-2026-12-18-first"]), at).map(a => a.id), ["b"]);
  assert.deepEqual(freshAlerts(summary, new Set(), at + 10 * 60_000), []);
  assert.deepEqual(freshAlerts({ ...summary, today: "2026-12-19" }, new Set(), at), []);
  assert.deepEqual(freshAlerts(undefined, new Set(), at), []);
  const close = freshAlerts({ ...summary, rows: [{ ...summary.rows[0]!, closed: true, events: [{ kind: "close", at: iso(at), met: false, sealed: 8, up: 1 }] }] }, new Set(), at);
  assert.equal(close[0]!.title, "规则甲 · 收盘时未满足");
  // 同一轮里几条规则出了同一件事：合成一张，标题说各几条，下面说是哪几条
  const many = (met: (boolean | null)[], kind: "first" | "lost" | "close" = "close", extra: object = {}): Summary => ({ ...summary, rows: met.map((m, i) => ({
    ...summary.rows[0]!, id: "r" + i, name: "规则" + "甲乙丙丁戊"[i], closed: kind === "close", events: [{ kind, at: iso(at), met: m, sealed: 5, up: 2, ...extra }] })) });
  const cards = (s: Summary) => freshAlerts(s, new Set(), at).map(a => [a.title, a.detail, a.speech, a.id, a.keys.length]);
  assert.deepEqual(cards(many([false, true, false])), [["收盘 · 3 条规则，1 条满足", "满足的：规则乙", "专属盯盘，收盘结果，3 条规则，1 条满足。", "r1", 3]]);
  assert.deepEqual(cards(many([false, false, false, false, false])), [["收盘 · 5 条规则都未满足", "规则甲、规则乙、规则丙、规则丁 等 5 条", "专属盯盘，收盘结果，5 条规则都未满足。", "r0", 5]]);
  assert.deepEqual(cards(many([true, true])).map(c => c.slice(0, 2)), [["收盘 · 2 条规则都满足", "规则甲、规则乙"]]);
  assert.deepEqual(cards(many([null, false])).map(c => c.slice(0, 2)), [["收盘 · 2 条规则，1 条未满足，1 条读数不全", "规则甲、规则乙"]]);
  assert.deepEqual(cards(many([true, true], "first", { auction: true })).map(c => c.slice(0, 3)), [["2 条规则竞价结果就满足", "规则甲、规则乙", "专属盯盘，2 条规则竞价结果就满足。规则甲、规则乙。"]]);
  assert.deepEqual(cards(many([false, false], "lost")).map(c => c[0]), ["2 条规则条件不再满足"]);
  // 点开：一条规则的事直接到那一刻；合成的到名单、选中满足的那条，不带 event
  assert.equal(alertPath(freshAlerts(many([false, true, false]), new Set(), at)[0]!), "/watch/personal?plan=r1");
  assert.equal(alertPath(freshAlerts(many([true], "first"), new Set(), at)[0]!), "/watch/personal?plan=r0&event=first");
  // 不是同一轮的（差了半分钟）各弹各的；看过其中一条的，只合剩下的
  const apart = many([true, true], "first");
  apart.rows[1]!.events![0]!.at = iso(at - 30_000);
  assert.deepEqual(freshAlerts(apart, new Set(), at).map(a => a.id), ["r1", "r0"]);
  assert.deepEqual(freshAlerts(many([false, true, false]), new Set(["pw-r1-2026-12-18-close"]), at).map(a => [a.title, a.keys]),
    [["收盘 · 2 条规则都未满足", ["pw-r0-2026-12-18-close", "pw-r2-2026-12-18-close"]]]);
  // 打开页面的那台设备钟慢了一小时、快了一小时都照常：按后台给的时间算
  for (const skew of [-3_600_000, 3_600_000]) assert.deepEqual(freshAlerts({ ...summary, now: iso(at) }, new Set(), at + skew).map(a => a.id), ["a", "b"]);
  assert.deepEqual(freshAlerts({ ...summary, now: iso(at + 10 * 60_000) }, new Set(), at), []);

  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
  saveSeen(date, new Set(["pw-a-2026-12-18-first"]), storage);
  assert.deepEqual([...loadSeen(date, storage)], ["pw-a-2026-12-18-first"]);
  assert.deepEqual([...loadSeen("2026-12-19", storage)], []); // 只记当天的
  // 同时开着两个标签页：两个都弹（眼前那个一定看得到），各自不重复排；在一个里看过了，刷新或新开的标签页不再弹
  kept.clear();
  const tabA = new Set<string>(), tabB = new Set<string>();
  assert.deepEqual(takeAlerts(summary, tabA, at, storage).map(a => a.id), ["a", "b"]);
  assert.deepEqual(takeAlerts(summary, tabB, at, storage).map(a => a.id), ["a", "b"]);
  assert.deepEqual(takeAlerts(summary, tabA, at, storage), []);
  markSeen(date, ["pw-a-2026-12-18-first"], storage);
  markSeen(date, ["pw-a-2026-12-18-first"], storage);
  assert.deepEqual([...loadSeen(date, storage)], ["pw-a-2026-12-18-first"]);
  assert.deepEqual(takeAlerts(summary, new Set(), at, storage).map(a => a.id), ["b"]);
  markSeen(date, ["pw-b-2026-12-18-lost"], storage);
  assert.deepEqual(takeAlerts(summary, new Set(), at, storage), []);
  // 合成一张的：排过一次、看过一次，里面每一件都算数
  const tab = new Set<string>(), joined = many([false, true, false]);
  const [one] = takeAlerts(joined, tab, at, storage);
  assert.deepEqual([one!.keys.length, tab.size, takeAlerts(joined, tab, at, storage).length], [3, 3, 0]);
  markSeen(date, one!.keys, storage);
  assert.deepEqual(takeAlerts(joined, new Set(), at, storage), []);
  assert.deepEqual(takeAlerts(undefined, new Set(), at, storage), []);
  assert.deepEqual(loadAlertPrefs(storage), { voice: false, system: false });
  saveAlertPrefs({ voice: true, system: false }, storage);
  assert.deepEqual(loadAlertPrefs(storage), { voice: true, system: false });
  assert.deepEqual(loadAlertPrefs(null), { voice: false, system: false });
  // 两个标签页同时收到同一件事：只有一个出声；之后再来的也不出声；别的事照常
  assert.deepEqual((await Promise.all([claimOnce("k1", storage, 5), claimOnce("k1", storage, 5)])).filter(Boolean).length, 1);
  assert.equal(await claimOnce("k1", storage, 1), false);
  assert.deepEqual(await Promise.all([claimOnce("k2", storage, 5), claimOnce("k3", storage, 5)]), [true, true]);
  assert.equal(await claimOnce("k4", null), true);

  await withRenderer(async r => {
    const { AlertCard, briefInterval } = await r.load(root + "PersonalAlerts.tsx");
    assert.deepEqual([briefInterval(0, "10:00", true), briefInterval(2, "10:00", true), briefInterval(2, "10:00", false), briefInterval(2, "08:30", false), briefInterval(2, "16:00", false)],
      [300_000, 120_000, 45_000, 300_000, 300_000]);
    const card = textOf(r.html(AlertCard, { a: fresh[0], more: 1, onOpen() {}, onClose() {} }));
    assert.match(card, /专属盯盘 10:11 .*规则甲 · 条件满足 示例题材涨停 6 家，名单 2 \/ 3 只涨 5% 以上 去看看 还有 1 条/);
    assert.doesNotMatch(card, /买入|卖出|建议/);
  });
});

test("竞价结果：今天的经过里多一条 09:25；竞价就满足不重复列首次满足；现算的读数写明是竞价中还是竞价结果", async () => {
  const hit = point("09:26", true, { auction: true }), miss = point("09:26", false, { auction: true });
  // 竞价就满足：那一刻既是竞价结果也是首次满足，只列一条
  assert.deepEqual(dayStory({ ...day, auction: hit, first: hit, transitions: [lost] }).map(x => x.label), ["竞价就满足", "不再满足"]);
  // 竞价没满足、盘中才满足：两件事分开列
  assert.deepEqual(dayStory({ ...day, auction: miss }).map(x => x.label), ["竞价未满足", "首次满足", "不再满足", "再次满足"]);
  assert.equal(dayStory({ ...day, auction: point("09:29", null, { auction: true }) })[0]?.label, "竞价读数不全");
  assert.deepEqual(["09:14", "09:15", "09:24", "09:25", "09:29", "09:30", null].map(auctionStage), [null, "matching", "matching", "fixed", "fixed", null, null]);
  // 竞价里没撮合成交的票：写原因，不写成没取到
  const idle = stock("600004", "示例丁", null, 10, false, { reason: "竞价没成交" });
  assert.equal(stockState(idle, "up"), "idle");
  assert.equal(stockStateText(idle, "up"), "竞价没成交");
  assert.equal(stockStateText(stock("600005", "示例戊", null, 10, false, { reason: "今日无报价" }), "up"), "今日无报价");
  // 全站提醒：说清是竞价结果
  const summary: Summary = { today: date, date, now: `${date}T09:26:30+08:00`, rows: [{ id: "id-1", name: plan.name, theme_name: "示例题材", total: 3, min_sealed: 5, min_up: 2,
    at: hit.at, met: true, closed: false, sealed: 6, up: 2, first: hit.at, lost: null, events: [{ kind: "first", auction: true, at: hit.at, met: true, sealed: 6, up: 2 }] }] };
  const [alert] = freshAlerts(summary, new Set(), 0);
  assert.equal(alert?.title, "机器人 · 我的票 · 竞价结果就满足");
  assert.match(alert?.speech ?? "", /竞价结果就满足。示例题材涨停6家/);
  await withRenderer(async r => {
    const draw = await drawer(r);
    const { Board } = await r.load(root + "Board.tsx");
    const record: Day = { ...day, auction: hit, first: hit, latest: hit, lost: null, transitions: [], changes: 1, samples: 3 };
    // 09:27 打开：现算的就是竞价结果
    const fixed = draw(Board, { view: { ...view, live: { "id-1": point("09:27", true, { auction: true }) }, live_fresh: false, records: [record] }, plan, record });
    assert.match(fixed, /已满足 竞价结果 · 09:27:00/);
    assert.match(fixed, /这是 09:25 竞价撮合出来的结果：价是开盘价，涨停指竞价就在涨停价上。/);
    assert.match(fixed, /09:25 竞价就满足/);
    assert.doesNotMatch(fixed, /交易时段约每半分钟更新|首次满足/);
    // 09:20 打开：撮合前的价，说明它会变
    const matching = draw(Board, { view: { ...view, live: { "id-1": point("09:20", true) }, live_fresh: false, records: [] }, plan });
    assert.match(matching, /已满足 竞价中 · 09:20:00/);
    assert.match(matching, /09:25 撮合前的价是虚拟匹配价，随时会变；竞价结果出来后核对一次，再从 09:30 起盯盘中。/);
    // 从「竞价结果就满足」的提醒点进来：看的是竞价那一刻
    const moment = draw(Board, { view, plan, record: { ...day, auction: hit, first: hit }, event: "first" });
    assert.match(moment, /竞价就满足 09:25 竞价结果/);
    assert.match(moment, /回到现在/);
    // 盘中看：不带竞价的说明
    assert.doesNotMatch(draw(Board, { view, plan, record: day }), /竞价/);
  });
});

test("开满了：调整现有的照常能打开；带着名单来新建的先放着，空出位置才打开", () => {
  const second: Plan = { ...plan, id: "id-2", name: "先建的那条" };
  const over: View = { ...view, plans: [plan, second], max_plans: 2 };
  const brought = { stocks: [], name: "昨日首板", origin: "复盘名单" };
  assert.equal(draftOpens(null, view), false);
  assert.equal(draftOpens(brought, over), false);
  assert.equal(draftOpens({ ...brought, from: plan }, over), false, "复制也算新建");
  assert.equal(draftOpens({ ...brought, from: plan, replace: true }, over), true);
  assert.equal(draftOpens(brought, { ...over, plans: [plan] }), true);
  assert.equal(draftOpens(brought, undefined), true, "还没读到条数时先按能填");
});
