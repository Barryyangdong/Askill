import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  ALERT_KINDS, QUEUE_MAX, appendVoiceLog, chineseVoices, googleOnlineVoice, naturalVoice, rankVoices, clampCooldown, createVoiceState, defaultVoiceSettings, enqueueVoice, ingestAlerts,
  parseVoiceSettings, spokenInt, spokenPct, voiceLine, voiceMatches, VOICE_EVENT_TYPES, type VoiceSettings,
} from "../src/verticals/finance/shortline/voiceAlerts.ts";

type Alert = Parameters<typeof voiceMatches>[0];
const alert = (ts: string, code: string, kind: Alert["kind"], change: number | null = null, sources: string[] = ["昨日2板"], name = `股${code}`): Alert =>
  ({ ts, code, name, kind, change_pct: change, price: 12.34, pct: 5.6, msg: "后端写的说明 12.34 元", sources });
const view = (clock: string, alerts: Alert[], date = "2026-12-03") => ({ date, clock, alerts: [...alerts].reverse(), rules: { window_min: 3 } });
const ON: VoiceSettings = { ...defaultVoiceSettings(), on: true };

test("默认关；设置读回来时坏字段回默认、冷却夹在 1–60 分钟", () => {
  const d = defaultVoiceSettings();
  assert.equal(d.on, false);
  assert.deepEqual(Object.keys(d.rules), VOICE_EVENT_TYPES.map(t => t.key), "注册表里每一类都有默认设置");
  assert.deepEqual(Object.keys(d.rules).slice(0, 4), ALERT_KINDS);
  assert.ok(ALERT_KINDS.every(k => d.rules[k].on && d.rules[k].cooldownMin === 5));
  assert.deepEqual(parseVoiceSettings(null), d);
  assert.deepEqual(parseVoiceSettings("{坏的"), d);
  assert.deepEqual(parseVoiceSettings("[1]"), d);
  const saved = parseVoiceSettings(JSON.stringify({ on: true, muted: true, voice: "x", scope: "mine", threshold: 3, rules: { 封板: { on: false, cooldownMin: 999 }, 急拉: { cooldownMin: 0 }, 乱写: { on: true } } }));
  assert.deepEqual([saved.on, saved.muted, saved.voice, saved.scope, saved.threshold], [true, true, "x", "mine", 3]);
  assert.deepEqual(saved.rules.封板, { on: false, cooldownMin: 60 });
  assert.deepEqual(saved.rules.急拉, { on: true, cooldownMin: 1 });
  assert.deepEqual(saved.rules.开板, { on: true, cooldownMin: 5 });
  assert.equal(parseVoiceSettings(JSON.stringify({ on: "yes", threshold: 2, scope: "别的" })).on, false);
  assert.equal(parseVoiceSettings(JSON.stringify({ threshold: 2 })).threshold, 1.5, "不在档位里的门槛回默认");
  assert.deepEqual([clampCooldown("12"), clampCooldown(""), clampCooldown(2.6), clampCooldown(-3), clampCooldown("abc")], [12, 5, 3, 1, 5]);
});

test("文案由程序拼：只有名称、事件、幅度；不带价格和后端说明，不带买卖措辞", () => {
  assert.deepEqual([0, 3, 10, 12, 20, 35, 100, 105, 110, 215].map(spokenInt), ["零", "三", "十", "十二", "二十", "三十五", "一百", "一百零五", "一百一十", "二百一十五"]);
  assert.deepEqual([3.2, -3.2, 3, 10.04, 0.5, 12.96].map(spokenPct), ["百分之三点二", "百分之三点二", "百分之三", "百分之十", "百分之零点五", "百分之十三"]);
  assert.deepEqual(voiceLine(alert("10:00:00", "600001", "封板", null, [], "某某股份"), 3), { speech: "某某股份，封板", text: "某某股份 封板" });
  assert.deepEqual(voiceLine(alert("10:00:00", "600001", "急拉", 3.2, [], "某某股份"), 3), { speech: "某某股份，三分钟急拉百分之三点二", text: "某某股份 3 分钟急拉 3.2%" });
  assert.deepEqual(voiceLine(alert("10:00:00", "600001", "急跌", -2.14, [], "*ST 某某"), 5), { speech: "ST某某，五分钟急跌百分之二点一", text: "ST某某 5 分钟急跌 2.1%" });
  assert.equal(voiceLine(alert("10:00:00", "600001", "开板", null, [], ""), 3).speech, "600001，开板");
  for (const kind of ALERT_KINDS) {
    const line = voiceLine(alert("10:00:00", "600001", kind, kind === "急拉" ? 4 : kind === "急跌" ? -4 : null, ["持仓"], "某某股份"), 3);
    for (const s of [line.speech, line.text]) {
      assert.doesNotMatch(s, /买|卖|加仓|减仓|止损|止盈|建议|关注|机会|12\.34|元|股数|持仓/, s);
    }
  }
});

test("筛选：各类事件的开关、幅度门槛只管急拉急跌、范围只播持仓与自选", () => {
  assert.equal(voiceMatches(alert("10:00:00", "1", "急拉", 2), ON), true);
  assert.equal(voiceMatches(alert("10:00:00", "1", "急拉", 2), { ...ON, threshold: 3 }), false);
  assert.equal(voiceMatches(alert("10:00:00", "1", "急跌", -3), { ...ON, threshold: 3 }), true);
  assert.equal(voiceMatches(alert("10:00:00", "1", "封板"), { ...ON, threshold: 5 }), true, "封板没有幅度，不受门槛限制");
  assert.equal(voiceMatches(alert("10:00:00", "1", "封板"), { ...ON, rules: { ...ON.rules, 封板: { on: false, cooldownMin: 5 } } }), false);
  const mine = { ...ON, scope: "mine" as const };
  assert.equal(voiceMatches(alert("10:00:00", "1", "封板", null, ["昨日2板"]), mine), false);
  assert.equal(voiceMatches(alert("10:00:00", "1", "封板", null, ["持仓"]), mine), true);
  assert.equal(voiceMatches(alert("10:00:00", "1", "封板", null, ["自选", "大票"]), mine), true);
});

test("只播开启之后新到的：首次加载和换日时已有的不补播；关着时到的，打开后也不补播", () => {
  const st = createVoiceState();
  const a1 = alert("10:00:00", "600001", "封板"), a2 = alert("10:01:00", "600002", "急拉", 3.2), a3 = alert("10:02:00", "600003", "开板");
  assert.deepEqual(ingestAlerts(st, view("10:01:05", [a1, a2]), ON), [], "页面刚打开时已有的历史异动");
  assert.deepEqual(ingestAlerts(st, view("10:01:08", [a1, a2]), ON), [], "同一批再来一轮");
  const got = ingestAlerts(st, view("10:02:03", [a1, a2, a3]), ON);
  assert.deepEqual(got.map(x => [x.code, x.kind, x.speech, x.status]), [["600003", "开板", "股600003，开板", "spoken"]]);
  assert.deepEqual(ingestAlerts(st, view("10:02:06", [a1, a2, a3]), ON), [], "播过的不重复");
  // 关着的时候到了一条；再打开不补
  const a4 = alert("10:03:00", "600004", "封板"), a5 = alert("10:04:00", "600005", "封板");
  assert.deepEqual(ingestAlerts(st, view("10:03:02", [a1, a2, a3, a4]), { ...ON, on: false }), []);
  assert.deepEqual(ingestAlerts(st, view("10:04:02", [a1, a2, a3, a4, a5]), ON).map(x => x.code), ["600005"]);
  // 换日：新一天第一轮已有的不补播，之后新到的才播
  const b1 = alert("09:31:00", "600001", "封板"), b2 = alert("09:32:00", "600009", "封板");
  assert.deepEqual(ingestAlerts(st, view("09:31:05", [b1], "2026-12-04"), ON), []);
  assert.deepEqual(ingestAlerts(st, view("09:32:02", [b1, b2], "2026-12-04"), ON).map(x => x.code), ["600009"]);
});

test("同一只同一类在冷却期内不重复播；不同类、不同票、过了冷却照常播；各类用各自的分钟数", () => {
  const st = createVoiceState();
  const settings = { ...ON, rules: { ...ON.rules, 封板: { on: true, cooldownMin: 10 }, 开板: { on: true, cooldownMin: 1 } } };
  ingestAlerts(st, view("09:59:00", []), settings);
  const seq = [
    alert("10:00:00", "600001", "封板"), alert("10:00:30", "600001", "开板"), alert("10:02:00", "600001", "开板"),
    alert("10:02:10", "600001", "开板"), alert("10:06:00", "600001", "封板"), alert("10:06:10", "600002", "封板"), alert("10:10:00", "600001", "封板"),
  ];
  const heard: string[] = [];
  for (let i = 0; i < seq.length; i++) for (const x of ingestAlerts(st, view(seq[i]!.ts, seq.slice(0, i + 1)), settings)) heard.push(`${x.ts} ${x.code} ${x.kind}`);
  assert.deepEqual(heard, ["10:00:00 600001 封板", "10:00:30 600001 开板", "10:02:00 600001 开板", "10:06:10 600002 封板", "10:10:00 600001 封板"]);
});

test("静音只记文字；到手时已过去两分钟以上的标成过时未播（切回页面时一次回来一批）", () => {
  const st = createVoiceState();
  ingestAlerts(st, view("10:00:00", []), ON);
  const old = alert("10:01:00", "600001", "封板"), recent = alert("10:04:30", "600002", "封板");
  assert.deepEqual(ingestAlerts(st, view("10:05:00", [old, recent]), ON).map(x => [x.code, x.status]), [["600001", "stale"], ["600002", "spoken"]]);
  const muted = ingestAlerts(st, view("10:06:01", [old, recent, alert("10:06:00", "600003", "急跌", -4.4)]), { ...ON, muted: true });
  assert.deepEqual(muted.map(x => [x.text, x.status]), [["股600003 3 分钟急跌 4.4%", "muted"]]);
});

test("没在看的时候发生、打开后补上的：不念，也不往文字记录里堆；同一批里刚发生的照常念", () => {
  const st = createVoiceState();
  ingestAlerts(st, view("10:00:00", []), ON);
  const missed = { ...alert("10:10:00", "600001", "封板"), before: true }, now = alert("10:29:50", "600002", "封板");
  assert.deepEqual(ingestAlerts(st, view("10:30:00", [missed, now]), ON).map(x => [x.code, x.status]), [["600002", "spoken"]]);
  assert.deepEqual(ingestAlerts(st, view("10:30:03", [missed, now]), ON), []);
});

test("排队最多 3 条，积压丢最旧的；文字记录新的在前、同一条更新状态、有上限", () => {
  assert.equal(QUEUE_MAX, 3);
  assert.deepEqual(enqueueVoice([1, 2], [3]), { queue: [1, 2, 3], dropped: [] });
  assert.deepEqual(enqueueVoice([1, 2], [3, 4, 5]), { queue: [3, 4, 5], dropped: [1, 2] });
  assert.deepEqual(enqueueVoice([], [1, 2, 3, 4, 5, 6, 7]), { queue: [5, 6, 7], dropped: [1, 2, 3, 4] });
  const item = (id: string, status = "spoken") => ({ id, ts: "10:00:00", code: id, name: id, kind: "封板", speech: id, text: id, status }) as any;
  let log = appendVoiceLog([], [item("a"), item("b")]);
  assert.deepEqual(log.map(x => x.id), ["b", "a"]);
  log = appendVoiceLog(log, [item("a", "dropped")]);
  assert.deepEqual(log.map(x => `${x.id}:${x.status}`), ["a:dropped", "b:spoken"]);
  assert.equal(appendVoiceLog([], Array.from({ length: 50 }, (_, i) => item(String(i)))).length, 30);
  assert.deepEqual(chineseVoices([{ lang: "zh-CN" }, { lang: "en-US" }, { lang: "zh_TW" }, { lang: "yue-HK" }, { lang: "ja-JP" }]).map(v => v.lang), ["zh-CN", "zh_TW", "yue-HK"]);
});

const noop = () => {};
const DIR = "/src/verticals/finance/shortline";

test("页头开关：默认关；开着时写最近一条播报；浏览器不支持时置灰并写明原因", async () => {
  await withRenderer(async r => {
    const { VoiceToggleView } = await r.load(`${DIR}/VoiceSettings.tsx`);
    const off = r.html(VoiceToggleView, { on: false, muted: false, supported: true, latest: null, onChange: noop });
    // 一个图标按钮：栏上没有字，名字和状态读给读屏、写在悬停提示里
    assert.match(off, /role="switch" aria-checked="false"/);
    assert.match(off, /aria-label="语音：已关"/);
    assert.equal(textOf(off), "");
    const latest = { id: "x", ts: "10:29:41", code: "600001", name: "某某股份", kind: "封板", speech: "某某股份，封板", text: "某某股份 封板", status: "spoken" };
    const on = r.html(VoiceToggleView, { on: true, muted: true, supported: true, latest, onChange: noop });
    assert.match(on, /role="switch" aria-checked="true"/);
    assert.match(on, /aria-label="语音（静音）：已开"/);
    // 最近一条播报：不常驻在页头，读屏照旧实时念
    assert.match(on, /role="status" aria-live="polite" class="sr-only"/);
    assert.equal(textOf(on), "10:29:41 某某股份 封板");
    // 关着时不显示上一条
    assert.doesNotMatch(textOf(r.html(VoiceToggleView, { on: false, muted: false, supported: true, latest, onChange: noop })), /某某股份/);
    const unsupported = r.html(VoiceToggleView, { on: true, muted: false, supported: false, latest, onChange: noop });
    assert.match(unsupported, /<button[^>]*disabled=""[^>]*role="switch" aria-checked="false"|<button[^>]*role="switch" aria-checked="false"[^>]*disabled=""/);
    assert.match(unsupported, /aria-label="语音（浏览器不支持语音）"/);
    assert.doesNotMatch(textOf(unsupported), /某某股份/);
  });
});

test("「语音播报」设置：总开关、静音、音色与试播、四类事件各自的开关和冷却、范围、幅度档位、文字记录", async () => {
  await withRenderer(async r => {
    const { VoiceSettingsView } = await r.load(`${DIR}/VoiceSettings.tsx`);
    const settings: VoiceSettings = { ...ON, voice: "v2", scope: "mine", threshold: 3, rules: { ...ON.rules, 开板: { on: false, cooldownMin: 17 } } };
    const voices = [{ id: "v1", label: "婷婷（zh-CN）" }, { id: "v2", label: "美嘉（zh-TW）" }];
    const log = [
      { id: "b", ts: "10:31:00", code: "600002", name: "乙", kind: "急拉", speech: "", text: "乙股份 3 分钟急拉 3.2%", status: "dropped" },
      { id: "a", ts: "10:29:41", code: "600001", name: "甲", kind: "封板", speech: "", text: "甲股份 封板", status: "spoken" },
    ];
    const html = r.html(VoiceSettingsView, { settings, supported: true, voices, log, windowMin: 3, onChange: noop, onRule: noop, onTest: noop });
    const text = textOf(html);
    assert.match(text, /语音播报 静音，只留文字记录/);
    assert.match(text, /音色 自动（自然音色优先） 婷婷（zh-CN） 美嘉（zh-TW） 试播/);
    assert.match(html, /<option value="v2" selected="">美嘉（zh-TW）<\/option>/);
    assert.match(text, /事件 播报 同一对象冷却 个股异动 急拉 分钟 急跌 分钟 封板 分钟 开板 分钟 风向标 风向标涨跌停 分钟 大盘 大盘监控 分钟 题材 题材等级升降 分钟 新题材 分钟 持仓 · 只在本机播，文案不含金额和股数 持仓状态变化 分钟/);
    for (const kind of ALERT_KINDS) assert.match(html, new RegExp(`aria-label="播报${kind}"`));
    assert.match(html, /role="switch" aria-checked="false" aria-label="播报开板"/);
    assert.match(html, /role="switch" aria-checked="true" aria-label="播报封板"/);
    assert.match(html, /aria-label="开板冷却分钟数" disabled=""[^>]*value="17"/, "关掉的事件冷却不可填，但保留数值");
    assert.match(html, /aria-label="封板冷却分钟数" class="[^"]*" value="5"/);
    assert.match(html, /aria-selected="true"[^>]*>只播持仓与自选</);
    assert.match(html, /aria-selected="true"[^>]*>≥3%</);
    assert.match(text, /≥1\.5% ≥3% ≥5%/);
    assert.match(text, /文字记录 2 条 10:31:00 乙股份 3 分钟急拉 3\.2% 积压未播 10:29:41 甲股份 封板 已播/);
    assert.match(text, /不是买卖建议/);
    assert.doesNotMatch(text, /不支持语音合成/);

    // 浏览器不支持：写明原因，总开关和各控件置灰
    const dead = r.html(VoiceSettingsView, { settings, supported: false, voices: [], log: [], onChange: noop, onRule: noop, onTest: noop });
    assert.match(textOf(dead), /这个浏览器不支持语音合成（speechSynthesis），没法播报。/);
    assert.match(dead, /role="switch" aria-checked="false"[^>]*disabled=""[^>]*>(?:<[^>]+>)*语音播报/);
    assert.match(dead, /<select aria-label="音色"[^>]*disabled=""/);
    assert.match(dead, /disabled=""[^>]*>试播</);
    // 浏览器拦住出声时把原因写出来
    assert.match(textOf(r.html(VoiceSettingsView, { settings, supported: true, voices, log: [], blocked: "浏览器要先在页面上点一下才允许出声。", onChange: noop, onRule: noop, onTest: noop })), /要先在页面上点一下才允许出声/);
  });
});

test("数据抽屉里有「语音播报」一节（服务端渲染下按不支持处理，不报错）", async () => {
  await withRenderer(async r => {
    const { WatchDataDrawer } = await r.load(`${DIR}/WatchDataDrawer.tsx`);
    const text = textOf(r.html(WatchDataDrawer, { open: true, onClose: noop, v: null, intraday: { state: "loading" } }));
    assert.match(text, /语音播报 新到的异动念出来；设置记在本机/);
    assert.match(text, /事件 播报 同一对象冷却/);
  });
});

test("音色排序：自然音色（Edge Natural、Google、苹果增强）在前，普通话在台湾、粤语前面；「自动」就用排第一的", () => {
  const voices = [
    { name: "Microsoft Huihui - Chinese (Simplified, PRC)", lang: "zh-CN" },
    { name: "Microsoft HsiaoChen Online (Natural) - Chinese (Taiwan)", lang: "zh-TW" },
    { name: "Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)", lang: "zh-CN" },
    { name: "Google 普通话（中国大陆）", lang: "zh-CN", localService: false },
    { name: "Samantha", lang: "en-US" },
    { name: "Sinji", lang: "zh-HK" },
    { name: "Tingting", lang: "zh-CN" },
  ];
  assert.deepEqual(rankVoices(voices).map(v => v.name.split(" ")[0] === "Microsoft" ? v.name.split(" ")[1] : v.name.split(" ")[0]),
    ["Xiaoxiao", "HsiaoChen", "Huihui", "Tingting", "Sinji", "Google"]);
  // 谷歌在线音色要连谷歌服务器，大陆连不上：排最后
  assert.equal(googleOnlineVoice({ name: "Google 普通话（中国大陆）", localService: false }), true);
  assert.equal(googleOnlineVoice({ name: "Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)", localService: false }), false);
  assert.equal(naturalVoice("Tingting (Enhanced)"), true);
  assert.equal(naturalVoice("婷婷（优化音质）"), true);
  assert.equal(naturalVoice("Tingting"), false);
});
