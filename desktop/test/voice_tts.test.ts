import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import { defaultVoiceSettings, type VoiceSettings } from "../src/verticals/finance/shortline/voiceAlerts.ts";
import {
  DEFAULT_OPEN_VOICE, OPEN_VOICES_FALLBACK, __resetVoiceTts, isOpenVoice, openVoicesOf, synthOpenVoice, voiceTtsProgressText, type VoiceTtsStatus, type VoiceTtsView,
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
    // 试播在等合成：「试播」旁写明在干什么，免得以为没声
    const waiting = r.html(VoiceSettingsView, { ...base, settings: { ...ON, voice: "kokoro-f1" }, testing: "正在合成…（在浏览器里合成，一句要几秒）" });
    assert.match(textOf(waiting), /试播 正在合成…（在浏览器里合成，一句要几秒）/);
  });
});

test("浏览器合成：模型还没载入浏览器时这句马上退回浏览器音色，不等十几秒超时", async () => {
  __resetVoiceTts(status({ engine: "wasm" }), { state: "loading", done: 1, total: 2 });
  const t0 = Date.now();
  await assert.rejects(synthOpenVoice("kokoro-f1", "涨停"), /还在载入/);
  assert.ok(Date.now() - t0 < 200);
  assert.match(voiceTtsProgressText(view(status({ engine: "wasm" }), { state: "loading" }))!, /载入好之前先用浏览器音色念/);
  __resetVoiceTts();
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test("浏览器音色：报错、或在线音色几秒没开念，就换下一个音色重念；都念不出来写明原因", async () => {
  await withRenderer(async r => {
    const m = await r.load(`${DIR}/useVoiceAlerts.ts`);
    const voices = [
      { name: "Google 普通话（中国大陆）", lang: "zh-CN", voiceURI: "g", localService: false },
      { name: "Microsoft Huihui - Chinese (Simplified, PRC)", lang: "zh-CN", voiceURI: "h", localService: true },
    ];
    const spoken: string[] = [];
    let behave: Record<string, "ok" | "error" | "silent"> = {};
    class Utterance {
      voice: { voiceURI: string } | null = null; lang = "";
      onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void;
      text: string;
      constructor(text: string) { this.text = text; }
    }
    const synth = {
      getVoices: () => voices, cancel() {}, addEventListener() {}, removeEventListener() {},
      speak(u: Utterance) {
        const id = u.voice?.voiceURI ?? "";
        spoken.push(id);
        setTimeout(() => { if (behave[id] === "ok") { u.onstart?.(); u.onend?.(); } else if (behave[id] === "error") u.onerror?.({ error: "synthesis-failed" }); }, 0);
      },
    };
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance };
    try {
      const store = m.useVoiceStore.getState();
      behave = { g: "error", h: "ok" };
      store.update({ voice: "" });
      m.testVoice(); await sleep(30);
      assert.deepEqual(spoken, ["h"], "「自动」先用本机音色，谷歌在线音色排最后");
      spoken.length = 0;
      store.update({ voice: "g" });
      m.testVoice(); await sleep(30);
      assert.deepEqual(spoken, ["g", "h"], "选的音色报错：换下一个重念");
      spoken.length = 0;
      behave = { g: "silent", h: "ok" };
      m.testVoice(); await sleep(m.ONLINE_START_MS + 300);
      assert.deepEqual(spoken, ["g", "h"], "在线音色不出声也不报错：几秒后换");
      spoken.length = 0;
      behave = { g: "error", h: "error" };
      m.testVoice(); await sleep(30);
      assert.deepEqual(spoken, ["g", "h"]);
      assert.match(m.useVoiceStore.getState().blocked ?? "", /谷歌在线音色/, "都念不出来：写明原因，不悄悄没声");
      m.stopVoice();
    } finally { g.window = prev; }
  });
});
