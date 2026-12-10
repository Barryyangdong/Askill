import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import { defaultVoiceSettings, type VoiceSettings } from "../src/verticals/finance/shortline/voiceAlerts.ts";
import {
  DEFAULT_OPEN_VOICE, OPEN_VOICES_FALLBACK, isOpenVoice, openVoicesOf, voiceTtsProgressText, type VoiceTtsStatus, type VoiceTtsView,
} from "../src/verticals/finance/shortline/voiceTts.ts";

const DIR = "/src/verticals/finance/shortline";
const noop = () => {};
const ON: VoiceSettings = { ...defaultVoiceSettings(), on: true };
const status = (patch: Partial<VoiceTtsStatus> = {}): VoiceTtsStatus => ({
  engine: "native", state: "ready", download: 147_052_523, model: "kokoro-int8-multi-lang-v1_1", voices: OPEN_VOICES_FALLBACK,
  sources: [{ name: "Kokoro-82M v1.1-zh", license: "Apache-2.0", url: "https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh" }], ...patch,
});
const view = (s: VoiceTtsStatus | null, wasm: VoiceTtsView["wasm"] = { state: "idle" }, error: string | null = null): VoiceTtsView => ({ status: s, error, wasm });

test("开源音色的 id 和浏览器音色分开；后端关掉时不列", () => {
  assert.equal(isOpenVoice("kokoro-m1"), true);
  assert.equal(isOpenVoice("com.apple.voice.compact.zh-CN.Tingting"), false);
  assert.equal(isOpenVoice(""), false);
  assert.ok(isOpenVoice(DEFAULT_OPEN_VOICE));
  assert.deepEqual(openVoicesOf(null), OPEN_VOICES_FALLBACK, "后端没回状态也能列出来");
  assert.deepEqual(openVoicesOf(status({ engine: "off" })), []);
  const fem = OPEN_VOICES_FALLBACK.filter(v => v.gender === "female").length, male = OPEN_VOICES_FALLBACK.length - fem;
  assert.ok(fem >= 1 && male >= 1, "至少一女一男");
});

test("「自动」在开源音色可用时用它，选了浏览器音色就照选的", async () => {
  await withRenderer(async r => {
    const { openVoiceFor } = await r.load(`${DIR}/useVoiceAlerts.ts`);
    assert.equal(openVoiceFor("", true), DEFAULT_OPEN_VOICE);
    assert.equal(openVoiceFor("", false), null, "开源音色没就绪时「自动」用浏览器音色");
    assert.equal(openVoiceFor("kokoro-m2", false), "kokoro-m2", "选了开源音色：没就绪也先试，失败再退回浏览器音色");
    assert.equal(openVoiceFor("Tingting", true), null);
  });
});

test("下载与就绪的说明：要下多少、进度、失败原因、本机还是浏览器里合成", () => {
  assert.match(voiceTtsProgressText(view(status({ state: "missing" })))!, /第一次用要下载约 147 MB 的模型/);
  assert.match(voiceTtsProgressText(view(status({ state: "preparing", progress: { stage: "model", done: 73_500_000, total: 147_000_000 } })))!, /正在下载模型：74 MB \/ 147 MB（50%）/);
  assert.match(voiceTtsProgressText(view(status({ state: "preparing", progress: { stage: "wasm", done: 1, total: 100 } })))!, /正在下载浏览器运行库/);
  assert.match(voiceTtsProgressText(view(status({ state: "preparing", progress: { stage: "extract" } })))!, /正在解包模型/);
  assert.match(voiceTtsProgressText(view(status({ state: "failed", error: "下载失败：github.com：timed out" })))!, /模型没下载成：下载失败.*先用浏览器音色/);
  assert.equal(voiceTtsProgressText(view(status())), "已就绪，本机合成。");
  assert.match(voiceTtsProgressText(view(status({ engine: "wasm" })))!, /在浏览器里合成（第一次要把模型载入浏览器）/);
  assert.match(voiceTtsProgressText(view(status({ engine: "wasm" }), { state: "loading", done: 50_000_000, total: 134_000_000 }))!, /正在把模型载入浏览器：50 MB \/ 134 MB/);
  assert.match(voiceTtsProgressText(view(status({ engine: "wasm" }), { state: "failed", error: "内存不够" }))!, /浏览器没能载入模型：内存不够/);
  assert.equal(voiceTtsProgressText(view(status({ engine: "wasm" }), { state: "ready" })), "已就绪，在浏览器里合成。");
  assert.match(voiceTtsProgressText(view(null, { state: "idle" }, "HTTP 404"))!, /开源音色暂时用不了：HTTP 404/);
});

test("音色下拉框：开源音色和浏览器自带分组列出；选了开源音色时写明下载状态并给下载按钮", async () => {
  await withRenderer(async r => {
    const { VoiceSettingsView } = await r.load(`${DIR}/VoiceSettings.tsx`);
    const voices = [{ id: "v1", label: "婷婷（zh-CN）" }];
    const base = { supported: true, voices, openVoices: OPEN_VOICES_FALLBACK, log: [], onChange: noop, onRule: noop, onTest: noop };
    const html = r.html(VoiceSettingsView, { ...base, settings: { ...ON, voice: "kokoro-m1" }, openNote: "第一次用要下载约 147 MB 的模型，存在本机，之后不用再下载。", openAction: { label: "下载模型", onClick: noop } });
    assert.match(html, /<optgroup label="开源音色 · Kokoro"><option value="kokoro-f1">女声一<\/option><option value="kokoro-f2">女声二<\/option><option value="kokoro-f3">女声三<\/option><option value="kokoro-m1" selected="">男声一<\/option><option value="kokoro-m2">男声二<\/option><\/optgroup>/);
    assert.match(html, /<optgroup label="浏览器自带"><option value="v1">婷婷（zh-CN）<\/option><\/optgroup>/);
    const text = textOf(html);
    assert.match(text, /第一次用要下载约 147 MB 的模型，存在本机，之后不用再下载。 下载模型/);
    assert.match(text, /Kokoro-82M v1\.1-zh（Apache-2\.0，可商用）/);
    assert.match(text, /合成没成功时这一句改用浏览器音色念/);
    // 选的是浏览器音色：不出下载说明
    const browser = r.html(VoiceSettingsView, { ...base, settings: { ...ON, voice: "v1" }, openNote: "第一次用要下载", openAction: { label: "下载模型", onClick: noop } });
    assert.doesNotMatch(textOf(browser), /第一次用要下载/);
    assert.doesNotMatch(browser, />下载模型</);
    // 后端把开源音色关了：不出分组和说明
    const none = r.html(VoiceSettingsView, { ...base, openVoices: [], settings: ON });
    assert.doesNotMatch(none, /开源音色 · Kokoro|Kokoro-82M/);
  });
});
