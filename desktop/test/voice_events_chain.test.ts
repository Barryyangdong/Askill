// 语音盯盘 · 五类盯盘事件的完整链路：盯盘轮询回来的 events（后端 watch_events.ts / watch_positions.ts 的原样形状）
// → 规则过滤（各类开关）→ 去重 / 冷却 → 播报队列和文字记录里的文案；以及「语音盯盘」面板看得到什么。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  QUEUE_MAX, VOICE_EVENT_TYPES, appendVoiceLog, createVoiceState, defaultVoiceSettings, enqueueVoice, ingestAlerts, parseVoiceSettings, replayVoiceRows,
  voiceKindName, wantsPositionEvents, type VoiceItem, type VoiceSettings,
} from "../src/verticals/finance/shortline/voiceAlerts.ts";

const DAY = "2026-12-03";
const ON: VoiceSettings = { ...defaultVoiceSettings(), on: true };
// 后端五类事件的原样形状（id = 去重键|时:分）
const ev = {
  vane: (hm: string, code = "600001", name = "甲股份", what = "涨停") => ({ id: `vane_limit|${code}|${what === "涨停" ? "up" : "down"}|${hm}`, ts: `${hm}:05`, at: "", kind: "vane_limit", title: `风向标${what}`, msg: `风向标 ${name}（机器人）到了${what}价`, code }),
  market: (hm: string, move = "-0.45%") => ({ id: `market|index|sh000001|急跌|${hm}`, ts: `${hm}:10`, at: "", kind: "market", title: "上证指数急跌", msg: `上证指数 3 分钟内急跌 ${move}`, code: "sh000001" }),
  grade: (hm: string, from = 3, to = 4) => ({ id: `grade|BK0001|${from}>${to}|${hm}`, ts: `${hm}:15`, at: "", kind: "grade", title: "题材等级升档", msg: `题材「机器人」等级 ${from} 档 → ${to} 档（强势）`, theme: "BK0001" }),
  fresh: (hm: string) => ({ id: `new_theme|BK0002|${hm}`, ts: `${hm}:20`, at: "", kind: "new_theme", title: "新题材", msg: "题材「固态电池」进入涨停家数前 5（第 3，涨停 4 只）", theme: "BK0002" }),
  position: (hm: string, tag = "跌破分时均价") => ({ id: `position|600999|${tag}|${hm}`, ts: `${hm}:25`, at: "", kind: "position", title: "持仓状态变化", msg: `持仓 某持仓：${tag}`, code: "600999", personal: true }),
};
const view = (clock: string, events: unknown[], alerts: unknown[] = []) => ({ date: DAY, clock, alerts, rules: { window_min: 3 }, events }) as never;
const rule = (s: VoiceSettings, key: string, patch: Partial<{ on: boolean; cooldownMin: number }>): VoiceSettings => ({ ...s, rules: { ...s.rules, [key]: { ...s.rules[key]!, ...patch } } });

test("五类事件各有开关和冷却，存在同一份本机设置里；默认都开", () => {
  const five = VOICE_EVENT_TYPES.filter(t => t.group !== "个股异动");
  assert.deepEqual(five.map(t => [t.key, t.name, t.group]), [
    ["vane_limit", "风向标涨跌停", "风向标"], ["market_monitor", "大盘监控", "大盘"], ["theme_level", "题材等级升降", "题材"], ["theme_new", "新题材", "题材"], ["holding_state", "持仓状态变化", "持仓"],
  ]);
  const d = defaultVoiceSettings();
  assert.deepEqual(five.map(t => [d.rules[t.key]!.on, d.rules[t.key]!.cooldownMin]), [[true, 5], [true, 10], [true, 10], [true, 30], [true, 5]]);
  // 存回去再读：各类的开关和冷却各自保留
  const saved = rule(rule(d, "theme_new", { on: false }), "holding_state", { cooldownMin: 12 });
  const back = parseVoiceSettings(JSON.stringify(saved));
  assert.deepEqual([back.rules.theme_new, back.rules.holding_state, back.rules.market_monitor], [{ on: false, cooldownMin: 30 }, { on: true, cooldownMin: 12 }, { on: true, cooldownMin: 10 }]);
  assert.equal(voiceKindName("theme_level"), "题材等级升降");
  assert.equal(voiceKindName("以后才有的"), "以后才有的");
});

test("完整链路：轮询回来的五类事件 → 规则 → 播报文案和排队；第一拍不补播、同一条不重复", () => {
  const state = createVoiceState();
  assert.deepEqual(ingestAlerts(state, view("10:29:00", [ev.market("10:20")]), ON), [], "打开页面时已有的不补播");
  const round = [ev.position("10:31"), ev.fresh("10:31"), ev.grade("10:31"), ev.market("10:31"), ev.vane("10:31")]; // 后端新的在前
  const out = ingestAlerts(state, view("10:31:30", round), ON);
  assert.deepEqual(out.map(i => [i.ts, i.kind, i.text, i.status]), [
    ["10:31:05", "vane_limit", "风向标 甲股份（机器人）到了涨停价", "spoken"],
    ["10:31:10", "market_monitor", "上证指数 3 分钟内急跌 -0.45%", "spoken"],
    ["10:31:15", "theme_level", "题材「机器人」等级 3 档 → 4 档（强势）", "spoken"],
    ["10:31:20", "theme_new", "题材「固态电池」进入涨停家数前 5（第 3，涨停 4 只）", "spoken"],
    ["10:31:25", "holding_state", "持仓 某持仓：跌破分时均价", "spoken"],
  ], "按发生时刻从早到晚");
  // 念出来的话：箭头念「到」，书名号、括号不念，百分号念「个点」
  assert.deepEqual(out.map(i => i.speech), [
    "风向标 甲股份，机器人到了涨停价", "上证指数 3 分钟内急跌 -0.45个点", "题材机器人等级 3 档到4 档，强势", "题材固态电池进入涨停家数前 5，第 3，涨停 4 只", "持仓 某持仓，跌破分时均价",
  ]);
  // 只有持仓那一条标了只在本机
  assert.deepEqual(out.map(i => i.personal === true), [false, false, false, false, true]);
  assert.deepEqual(ingestAlerts(state, view("10:31:33", round), ON), [], "下一拍同一批不重复播");
  // 排队最多留 3 条，积压丢最旧的；文字记录新的在前，五条都在
  const q = enqueueVoice<VoiceItem>([], out);
  assert.equal(q.queue.length, QUEUE_MAX);
  assert.deepEqual(q.dropped.map(i => i.kind), ["vane_limit", "market_monitor"]);
  assert.deepEqual(appendVoiceLog([], out).map(i => i.kind), ["holding_state", "theme_new", "theme_level", "market_monitor", "vane_limit"]);
});

test("各类自己的开关：关掉哪一类哪一类不播，别的照播；总开关关着时到的，打开后也不补", () => {
  for (const t of VOICE_EVENT_TYPES.filter(x => x.group !== "个股异动")) {
    const state = createVoiceState();
    const s = rule(ON, t.key, { on: false });
    ingestAlerts(state, view("10:29:00", []), s);
    const kinds = ingestAlerts(state, view("10:31:30", [ev.position("10:31"), ev.fresh("10:31"), ev.grade("10:31"), ev.market("10:31"), ev.vane("10:31")]), s).map(i => i.kind);
    assert.ok(!kinds.includes(t.key), `${t.name} 关了不播`);
    assert.equal(kinds.length, 4, `${t.name} 关了，其余四类照播`);
  }
  const state = createVoiceState();
  const off = { ...ON, on: false };
  ingestAlerts(state, view("10:29:00", []), off);
  assert.deepEqual(ingestAlerts(state, view("10:31:30", [ev.market("10:31")]), off), []);
  assert.deepEqual(ingestAlerts(state, view("10:31:40", [ev.market("10:31")]), ON), [], "关着时到的，打开后不补播");
});

test("各类自己的冷却：同一件事冷却内不再播，过了才播；改了分钟数按新的算；不同对象互不影响", () => {
  const state = createVoiceState();
  ingestAlerts(state, view("10:00:00", []), ON);
  const texts = (clock: string, events: unknown[], s = ON) => ingestAlerts(state, view(clock, events), s).map(i => `${i.kind} ${i.ts}`);
  assert.deepEqual(texts("10:01:30", [ev.market("10:01"), ev.vane("10:01"), ev.position("10:01"), ev.grade("10:01"), ev.fresh("10:01")]).length, 5);
  // 3 分钟后同一件事再来：五类都还在各自的冷却里（5 / 10 / 10 / 30 / 5 分钟）
  assert.deepEqual(texts("10:04:30", [ev.market("10:04"), ev.vane("10:04"), ev.position("10:04"), ev.grade("10:04"), ev.fresh("10:04")]), []);
  // 7 分钟后：风向标、持仓（冷却 5 分钟）过了；大盘、题材等级（10 分钟）、新题材（30 分钟）还没过
  assert.deepEqual(texts("10:08:30", [ev.market("10:08"), ev.vane("10:08"), ev.position("10:08"), ev.grade("10:08"), ev.fresh("10:08")]), ["vane_limit 10:08:05", "holding_state 10:08:25"]);
  // 12 分钟后：大盘、题材等级过了
  assert.deepEqual(texts("10:12:30", [ev.market("10:12"), ev.grade("10:12"), ev.fresh("10:12")]), ["market_monitor 10:12:10", "theme_level 10:12:15"]);
  // 把大盘的冷却改成 1 分钟：两分钟后就再播
  assert.deepEqual(texts("10:14:30", [ev.market("10:14")], rule(ON, "market_monitor", { cooldownMin: 1 })), ["market_monitor 10:14:10"]);
  // 另一只风向标、另一个状态标签不受前面的冷却影响
  assert.deepEqual(texts("10:15:30", [ev.vane("10:15", "600002", "乙股份"), ev.position("10:15", "此刻在涨停价")]), ["vane_limit 10:15:05", "holding_state 10:15:25"]);
});

test("持仓类：只在本机——带金额、股数或买卖措辞的整条不播；开着才需要后台轮询持仓读数", () => {
  const state = createVoiceState();
  ingestAlerts(state, view("10:00:00", []), ON);
  const bad = [
    { ...ev.position("10:01"), id: "position|600999|a|10:01", msg: "持仓 某持仓：浮盈 3 万元" },
    { ...ev.position("10:01"), id: "position|600999|b|10:01", msg: "持仓 某持仓：持有 800 股" },
    { ...ev.position("10:01"), id: "position|600999|c|10:01", msg: "持仓 某持仓：建议减仓" },
  ];
  assert.deepEqual(ingestAlerts(state, view("10:01:30", bad), ON), []);
  const ok = ingestAlerts(state, view("10:02:30", [ev.position("10:02", "所属题材今日跌停 3 只")]), ON);
  assert.deepEqual(ok.map(i => [i.text, i.personal]), [["持仓 某持仓：所属题材今日跌停 3 只", true]]);
  assert.equal(wantsPositionEvents(ON), true);
  assert.equal(wantsPositionEvents({ ...ON, on: false }), false, "语音关着不轮询");
  assert.equal(wantsPositionEvents(rule(ON, "holding_state", { on: false })), false, "持仓那一类关着不轮询");
  // 静音照记文字、照样需要事件
  assert.equal(wantsPositionEvents({ ...ON, muted: true }), true);
});

test("回放的文字记录：按当前规则列出这一刻之前的事件和异动，新的在前；关掉的类不列", () => {
  const alerts = [{ ts: "10:30:40", code: "600010", name: "丙股份", kind: "封板", change_pct: null, price: 10, pct: 10, msg: "", sources: ["自选"] }];
  const v = view("10:32:00", [ev.fresh("10:31"), ev.market("10:31"), ev.market("10:20")], alerts);
  assert.deepEqual(replayVoiceRows(v, defaultVoiceSettings()).map(i => [i.ts, i.text]), [
    ["10:31:20", "题材「固态电池」进入涨停家数前 5（第 3，涨停 4 只）"], ["10:31:10", "上证指数 3 分钟内急跌 -0.45%"], ["10:30:40", "丙股份 封板"], ["10:20:10", "上证指数 3 分钟内急跌 -0.45%"],
  ], "语音总开关关着也照规则列（回放本来就不出声）");
  assert.deepEqual(replayVoiceRows(v, rule(ON, "market_monitor", { on: false })).map(i => i.kind), ["theme_new", "封板"]);
  assert.deepEqual(replayVoiceRows(null, ON), []);
});

test("「语音盯盘」面板：开关、静音、在播哪几类、文字记录（时间 + 文案 + 类别），持仓那条标只在本机", async () => {
  await withRenderer(async r => {
    const { VoicePanelView, VoicePanel } = await r.load("/src/verticals/finance/shortline/watch/VoicePanel.tsx");
    const log: VoiceItem[] = [
      { id: "5", ts: "10:31:25", code: "600999", name: "某持仓", kind: "holding_state", speech: "", text: "持仓 某持仓：跌破分时均价", status: "spoken", personal: true },
      { id: "4", ts: "10:31:20", code: "", name: "新题材", kind: "theme_new", speech: "", text: "题材「固态电池」进入涨停家数前 5（第 3，涨停 4 只）", status: "muted" },
      { id: "3", ts: "10:31:15", code: "", name: "题材", kind: "theme_level", speech: "", text: "题材「机器人」等级 3 档 → 4 档（强势）", status: "spoken" },
      { id: "2", ts: "10:31:10", code: "", name: "大盘", kind: "market_monitor", speech: "", text: "上证指数 3 分钟内急跌 -0.45%", status: "stale" },
      { id: "1", ts: "10:31:05", code: "600001", name: "甲股份", kind: "vane_limit", speech: "", text: "风向标 甲股份（机器人）到了涨停价", status: "dropped" },
      { id: "0", ts: "10:30:40", code: "600010", name: "丙股份", kind: "封板", speech: "", text: "丙股份 封板", status: "spoken" },
    ];
    const noop = () => {};
    const html = r.html(VoicePanelView, { settings: rule(ON, "theme_new", { on: false }), supported: true, log, onChange: noop, onOpenRules: noop });
    const text = textOf(html);
    assert.match(text, /语音播报 静音 规则/);
    assert.match(text, /在播 8 \/ 9 类：急拉、急跌、封板、开板、风向标涨跌停、大盘监控、题材等级升降、持仓状态变化/);
    assert.match(text, /10:31:25 持仓 某持仓：跌破分时均价 持仓状态变化 · 只在本机 已播/);
    assert.match(text, /10:31:20 题材「固态电池」进入涨停家数前 5（第 3，涨停 4 只） 新题材 静音/);
    assert.match(text, /10:31:15 题材「机器人」等级 3 档 → 4 档（强势） 题材等级升降 已播/);
    assert.match(text, /10:31:10 上证指数 3 分钟内急跌 -0\.45% 大盘监控 过时未播/);
    assert.match(text, /10:31:05 风向标 甲股份（机器人）到了涨停价 风向标涨跌停 积压未播/);
    assert.match(text, /10:30:40 丙股份 封板 封板 已播/);
    assert.equal((html.match(/data-private="true"/g) ?? []).length, 1, "只有持仓那条标了本机私有");
    assert.match(html, /role="switch" aria-checked="true"[^>]*>.*?语音播报/s);

    // 空的、没开、浏览器不支持、没有规则入口
    assert.match(textOf(r.html(VoicePanelView, { settings: defaultVoiceSettings(), supported: true, log: [], onChange: noop })), /规则在「数据 → 语音播报」里设.*打开语音播报后，播过的会记在这里。/);
    assert.match(textOf(r.html(VoicePanelView, { settings: ON, supported: true, log: [], onChange: noop })), /还没有播报。打开之后新到的事件才会记在这里。/);
    assert.match(textOf(r.html(VoicePanelView, { settings: ON, supported: false, log: [], onChange: noop })), /这个浏览器不支持语音合成/);

    // 回放：写明不播报，照帧里的事件列文字；没有「已播」这类状态
    const replay = textOf(r.html(VoicePanelView, { settings: ON, supported: true, log: log.slice(1, 3), replayClock: "10:32", onChange: noop }));
    assert.match(replay, /回放不播报。下面是到 10:32 为止、按当前规则会播的事件。/);
    assert.match(replay, /10:31:15 题材「机器人」等级 3 档 → 4 档（强势） 题材等级升降/);
    assert.doesNotMatch(replay, /已播|静音未|过时未播/);
    assert.match(textOf(r.html(VoicePanelView, { settings: ON, supported: true, log: [], replayClock: "09:40", onChange: noop })), /到 09:40 为止，按当前规则没有会播的事件。/);

    // 带状态的包装：接在盯盘数据源上，回放时读帧里的事件（服务端渲染下浏览器不支持语音，不报错）
    const { WatchDataProvider, EMPTY_WATCH } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const poll = { ...EMPTY_WATCH.poll, data: { date: DAY, clock: "10:32:00", alerts: [], rules: { window_min: 3 }, events: [ev.market("10:31")] } };
    const data = { ...EMPTY_WATCH, mode: "replay", poll, replay: { date: DAY, minute: 632, clock: "10:32", source: null, channels: ["poll"], pinned: false } };
    const wrapped = textOf(r.html(() => createElement(WatchDataProvider, { value: data }, createElement(VoicePanel)), {}));
    assert.match(wrapped, /语音盯盘/);
    assert.match(wrapped, /回放不播报。下面是到 10:32 为止/);
    assert.match(wrapped, /10:31:10 上证指数 3 分钟内急跌 -0\.45% 大盘监控/);
    const live = textOf(r.html(() => createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(VoicePanel)), {}));
    assert.match(live, /语音播报 静音/);
    assert.doesNotMatch(live, /回放不播报/);
  });
});
