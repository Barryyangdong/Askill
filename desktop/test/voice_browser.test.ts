import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import { defaultVoiceSettings } from "../src/verticals/finance/shortline/voiceAlerts.ts";

const DIR = "/src/verticals/finance/shortline";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 假的浏览器语音：按音色决定念完、报错还是不出声，记下依次用过哪些音色 */
function fakeSpeech(voices: { name: string; lang: string; voiceURI: string; localService: boolean }[]) {
  const spoken: string[] = [];
  let behave: Record<string, "ok" | "error" | "silent"> = {};
  class Utterance {
    voice: { voiceURI: string } | null = null; lang = "";
    onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void;
    text: string;
    constructor(text: string) { this.text = text; }
  }
  const synth = {
    getVoices: () => voices, cancel() {}, resume() {}, addEventListener() {}, removeEventListener() {},
    speak(u: Utterance) {
      const id = u.voice?.voiceURI ?? "default";
      spoken.push(id);
      setTimeout(() => {
        const b = behave[id] ?? "ok";
        if (b === "ok") { u.onstart?.(); u.onend?.(); } else if (b === "error") u.onerror?.({ error: "synthesis-failed" });
      }, 0);
    },
  };
  return { spoken, set: (b: typeof behave) => { behave = b; }, window: { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance } };
}

test("浏览器音色：念不出声就换下一个，试播旁写明用了哪个；都念不出来写明原因", async () => {
  await withRenderer(async r => {
    const m = await r.load(`${DIR}/useVoiceAlerts.ts`);
    const f = fakeSpeech([
      { name: "Google 普通话（中国大陆）", lang: "zh-CN", voiceURI: "g", localService: false },
      { name: "Microsoft Huihui - Chinese (Simplified, PRC)", lang: "zh-CN", voiceURI: "h", localService: true },
      { name: "Microsoft Kangkang - Chinese (Simplified, PRC)", lang: "zh-CN", voiceURI: "k", localService: true },
    ]);
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = f.window;
    try {
      const store = m.useVoiceStore.getState();
      // 「自动」：谷歌在线音色排最后，先用本机音色
      store.update({ voice: "" });
      m.testVoice(); await sleep(150);
      assert.deepEqual(f.spoken, ["h"]);
      assert.equal(m.useVoiceStore.getState().heard, "用「Microsoft Huihui - Chinese (Simplified, PRC)」念完");
      // 选了谷歌在线音色、它报错：换下一个重念，写明换过
      f.spoken.length = 0;
      f.set({ g: "error" });
      store.update({ voice: "g" });
      m.testVoice(); await sleep(250);
      assert.deepEqual(f.spoken, ["g", "h"]);
      assert.match(m.useVoiceStore.getState().heard ?? "", /「Google 普通话（中国大陆）」报错（synthesis-failed）；用「Microsoft Huihui/);
      // 选的音色不出声也不报错：几秒后换
      f.spoken.length = 0;
      f.set({ g: "silent" });
      m.testVoice(); await sleep(m.VOICE_START_MS + 300);
      assert.deepEqual(f.spoken, ["g", "h"]);
      assert.match(m.useVoiceStore.getState().heard ?? "", /4 秒没出声/);
      // 都念不出来：写明原因，不悄悄没声
      f.spoken.length = 0;
      f.set({ g: "error", h: "error", k: "error" });
      m.testVoice(); await sleep(400);
      assert.deepEqual(f.spoken, ["g", "h", "k"]);
      assert.match(m.useVoiceStore.getState().blocked ?? "", /浏览器自带的中文音色都没念出来.*谷歌在线音色在中国大陆连不上/);
      m.stopVoice();
    } finally { g.window = prev; }
  });
});

test("「试播」旁写着用了哪个音色", async () => {
  await withRenderer(async r => {
    const { VoiceSettingsView } = await r.load(`${DIR}/VoiceSettings.tsx`);
    const noop = () => {};
    const html = r.html(VoiceSettingsView, { settings: { ...defaultVoiceSettings(), on: true }, supported: true, voices: [], log: [], heard: "用「婷婷」念完", onChange: noop, onRule: noop, onTest: noop });
    assert.match(textOf(html), /试播 用「婷婷」念完/);
  });
});

test("打开语音开关的那一下就用浏览器自带音色念出声（解锁），不下载、不等；静音时只解锁不出声", async () => {
  await withRenderer(async r => {
    const m = await r.load(`${DIR}/useVoiceAlerts.ts`);
    const f = fakeSpeech([{ name: "Tingting", lang: "zh-CN", voiceURI: "t", localService: true }]);
    const texts: string[] = [];
    const speak = f.window.speechSynthesis.speak;
    f.window.speechSynthesis.speak = (u: { text: string }) => { texts.push(u.text); speak(u as never); };
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = f.window;
    try {
      const store = m.useVoiceStore.getState();
      store.update({ on: false, muted: false, voice: "" });
      texts.length = 0;
      // 同步调用 speak：落在点击的处理函数里，浏览器认这是用户手势
      store.update({ on: true });
      assert.deepEqual(texts, ["语音播报已打开"]);
      assert.deepEqual(f.spoken, ["t"]);
      await sleep(50);
      // 再点一次「开」（已经开着）不重复念
      store.update({ on: true });
      assert.equal(texts.length, 1);
      // 静音开着时打开：念一句空话只为解锁
      store.update({ on: false, muted: true });
      store.update({ on: true });
      assert.deepEqual(texts, ["语音播报已打开", ""]);
      store.update({ on: false, muted: false });
      m.stopVoice();
    } finally { g.window = prev; }
  });
});

test("刷新后开关仍开着：界面写明要先点一下页面，第一次点击就解锁并清掉提示", async () => {
  await withRenderer(async r => {
    const m = await r.load(`${DIR}/useVoiceAlerts.ts`);
    const f = fakeSpeech([{ name: "Tingting", lang: "zh-CN", voiceURI: "t", localService: true }]);
    const listeners = new Map<string, (e: { type: string }) => void>();
    const win = { ...f.window,
      addEventListener: (t: string, fn: (e: { type: string }) => void) => { listeners.set(t, fn); },
      removeEventListener: (t: string) => { listeners.delete(t); } };
    const g = globalThis as { window?: unknown };
    const prev = g.window;
    g.window = win;
    try {
      m.useVoiceStore.setState(s => ({ settings: { ...s.settings, on: true, muted: false } }));
      m.waitForGesture();
      assert.equal(m.useVoiceStore.getState().needsGesture, true);
      assert.equal(m.useVoiceStore.getState().blocked, m.VOICE_NEEDS_GESTURE);
      assert.ok(listeners.has("pointerdown") && listeners.has("keydown"));
      listeners.get("pointerdown")!({ type: "pointerdown" });
      assert.equal(m.useVoiceStore.getState().needsGesture, false);
      assert.equal(m.useVoiceStore.getState().blocked, null);
      assert.deepEqual(f.spoken, ["default"]);
      assert.equal(listeners.size, 0);
      m.stopVoice();
    } finally { g.window = prev; }
    const { VoiceToggleView } = await r.load(`${DIR}/VoiceSettings.tsx`);
    const html = r.html(VoiceToggleView, { on: true, muted: false, supported: true, latest: null, needsGesture: true, onChange: () => {} });
    assert.match(textOf(html), /^点一下页面恢复语音/);
    const off = r.html(VoiceToggleView, { on: true, muted: false, supported: true, latest: null, needsGesture: false, onChange: () => {} });
    assert.doesNotMatch(textOf(off), /点一下页面恢复语音/);
  });
});
