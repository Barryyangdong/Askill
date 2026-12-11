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
