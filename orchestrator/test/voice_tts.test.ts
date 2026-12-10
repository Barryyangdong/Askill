import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import {
  VOICE_TTS_FILES, VOICE_TTS_MODEL, VOICE_TTS_VOICES, VOICE_TTS_WASM, VoiceTtsError, cleanSpeech, pruneCache, resetVoiceTts,
  speakVoiceTts, voiceTtsCacheKey, voiceTtsEngine, voiceTtsFile, voiceTtsReady, voiceTtsStatus,
} from "../src/voice_tts.ts";
import type { ServiceContext } from "../src/service.ts";

after(() => resetVoiceTts());

function tempCtx(): ServiceContext {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "voice-tts-"));
  // python 指向一个不存在的程序:检测本机合成时一律当没有
  return { repoRoot: path.resolve(import.meta.dirname, "..", ".."), dataRoot, python: path.join(dataRoot, "no-python"), node: process.execPath };
}

function fakeModel(ctx: ServiceContext, opts: { wasm?: boolean; model?: string } = {}) {
  const root = path.join(ctx.dataRoot, "voice-tts");
  for (const [name, f] of Object.entries(VOICE_TTS_FILES)) {
    if (f.dir === "wasm" && !opts.wasm) continue;
    fs.mkdirSync(path.join(root, f.dir), { recursive: true });
    fs.writeFileSync(path.join(root, f.dir, name), name);
  }
  fs.writeFileSync(path.join(root, "model", "manifest.json"), JSON.stringify({ model: opts.model ?? VOICE_TTS_MODEL, ...(opts.wasm ? { wasm: VOICE_TTS_WASM } : {}) }));
}

test("合成方式:可以指定;远程模式默认在浏览器里合成;本机没装 sherpa-onnx 时也退到浏览器", async () => {
  const ctx = tempCtx();
  assert.equal(await voiceTtsEngine(ctx, { VRA_TTS_ENGINE: "native" }), "native");
  assert.equal(await voiceTtsEngine(ctx, { VRA_TTS_ENGINE: "off" }), "off");
  assert.equal(await voiceTtsEngine(ctx, { VRA_REMOTE: "1" }), "wasm");
  assert.equal(await voiceTtsEngine(ctx, {}), "wasm", "Python 起不来 = 没有本机合成");
});

test("状态:没下载时写明要下多少;本机合成只要模型,浏览器合成还要运行库;版本或音色表对不上算没齐", async () => {
  const ctx = tempCtx();
  const missing = await voiceTtsStatus(ctx, { VRA_TTS_ENGINE: "native" });
  assert.equal(missing.state, "missing");
  assert.equal(missing.download, 147_052_523);
  assert.deepEqual(missing.voices.map(v => v.id), VOICE_TTS_VOICES.map(v => v.id));
  assert.ok(missing.sources.every(s => s.license === "Apache-2.0"));
  assert.equal((await voiceTtsStatus(ctx, { VRA_TTS_ENGINE: "wasm" })).download, 147_052_523 + 126_603_036);

  fakeModel(ctx);
  assert.equal(voiceTtsReady(ctx, "native"), true);
  assert.equal(voiceTtsReady(ctx, "wasm"), false, "浏览器合成还缺运行库");
  assert.equal((await voiceTtsStatus(ctx, { VRA_TTS_ENGINE: "native" })).state, "ready");
  assert.equal((await voiceTtsStatus(ctx, { VRA_TTS_ENGINE: "wasm" })).download, 126_603_036, "模型已经有了,只差运行库");
  fakeModel(ctx, { wasm: true });
  assert.equal(voiceTtsReady(ctx, "wasm"), true);
  assert.equal(voiceTtsReady(ctx, "off"), false);

  fakeModel(ctx, { model: "kokoro-old" });
  assert.equal(voiceTtsReady(ctx, "native"), false, "模型版本换了要重新下载");
});

test("浏览器取模型文件:只认白名单里的名字,带路径的、没下载的都不给", () => {
  const ctx = tempCtx();
  assert.equal(voiceTtsFile(ctx, "model.int8.onnx"), null, "还没下载");
  fakeModel(ctx, { wasm: true });
  const hit = voiceTtsFile(ctx, "sherpa-onnx-wasm-main-tts.wasm");
  assert.equal(hit?.type, "application/wasm");
  assert.ok(hit?.file.endsWith(path.join("voice-tts", "wasm", "sherpa-onnx-wasm-main-tts.wasm")));
  for (const bad of ["../config.json", "manifest.json", "../../.local/api.token", "constructor", "__proto__", ""]) assert.equal(voiceTtsFile(ctx, bad), null, bad);
});

test("本机合成:音色、文字、合成方式、模型不对时报明白的错,不起合成进程", async () => {
  const ctx = tempCtx();
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { assert.ok(e instanceof VoiceTtsError); return e.code; } };
  assert.equal(await code(speakVoiceTts(ctx, "nobody", "你好", { VRA_TTS_ENGINE: "native" })), "bad_voice");
  assert.equal(await code(speakVoiceTts(ctx, "kokoro-f1", "  \n ", { VRA_TTS_ENGINE: "native" })), "empty_text");
  assert.equal(await code(speakVoiceTts(ctx, "kokoro-f1", "你好", { VRA_TTS_ENGINE: "wasm" })), "not_native");
  assert.equal(await code(speakVoiceTts(ctx, "kokoro-f1", "你好", { VRA_TTS_ENGINE: "native" })), "not_ready");
});

test("本机合成:同一句话有缓存就直接回文件", async () => {
  const ctx = tempCtx();
  fakeModel(ctx);
  const voice = VOICE_TTS_VOICES[0]!;
  const dir = path.join(ctx.dataRoot, "voice-tts", "cache");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${voiceTtsCacheKey(voice, "示例股份，封板")}.wav`);
  fs.writeFileSync(file, "RIFF");
  assert.equal(await speakVoiceTts(ctx, voice.id, "示例股份，封板", { VRA_TTS_ENGINE: "native" }), file);
  assert.notEqual(voiceTtsCacheKey(voice, "示例股份，封板"), voiceTtsCacheKey(VOICE_TTS_VOICES[1]!, "示例股份，封板"), "不同音色分开存");
});

test("多用户部署:模型放在共用数据根,不跟着每个用户的目录走", () => {
  const ctx = tempCtx();
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "voice-shared-"));
  fakeModel({ ...ctx, dataRoot: shared });
  const user = { ...ctx, marketRoot: shared };
  assert.equal(voiceTtsReady(user, "native"), true);
  assert.ok(voiceTtsFile(user, "voices.bin")?.file.startsWith(shared));
});

test("念的文字:去掉控制字符和多余空白,限长", () => {
  assert.equal(cleanSpeech(" 甲\n乙\u0007 丙  "), "甲 乙 丙");
  assert.equal(cleanSpeech(123), "");
  assert.equal(cleanSpeech("字".repeat(300)).length, 120);
});

test("缓存超过上限时删最久没用的", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-cache-"));
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, `${i}.wav`);
    fs.writeFileSync(f, "x");
    fs.utimesSync(f, new Date(1000 * i), new Date(1000 * i));
  }
  fs.writeFileSync(path.join(dir, "keep.txt"), "x");
  assert.equal(pruneCache(dir, 10, 3), 0, "没超过上限不删");
  assert.equal(pruneCache(dir, 5, 3), 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["3.wav", "4.wav", "5.wav", "keep.txt"]);
});

test("音色表:id 都以 kokoro- 开头、男女都有、编号和 Kokoro v1.1 的音色名对得上", () => {
  assert.ok(VOICE_TTS_VOICES.length >= 3 && VOICE_TTS_VOICES.length <= 5);
  assert.ok(VOICE_TTS_VOICES.every(v => v.id.startsWith("kokoro-")));
  assert.ok(VOICE_TTS_VOICES.some(v => v.gender === "female") && VOICE_TTS_VOICES.some(v => v.gender === "male"));
  // 模型的音色顺序:0–2 英文,3–57 是 zf_*(按名字排),58–102 是 zm_*
  const ZF = [1, 2, 3, 4, 5, 6, 7, 8, 17, 18, 19, 21, 22, 23, 24, 26, 27, 28, 32, 36, 38, 39, 40, 42, 43, 44, 46, 47, 48, 49, 51, 59, 60, 67, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 83, 84, 85, 86, 87, 88, 90, 92, 93, 94, 99];
  const ZM = [9, 10, 11, 12, 13, 14, 15, 16, 20, 25, 29, 30, 31, 33, 34, 35, 37, 41, 45, 50, 52, 53, 54, 55, 56, 57, 58, 61, 62, 63, 64, 65, 66, 68, 69, 80, 81, 82, 89, 91, 95, 96, 97, 98, 100];
  const names = ["af_maple", "af_sol", "bf_vale", ...ZF.map(n => `zf_${String(n).padStart(3, "0")}`), ...ZM.map(n => `zm_${String(n).padStart(3, "0")}`)];
  assert.equal(names.length, 103);
  for (const v of VOICE_TTS_VOICES) {
    assert.equal(names[v.sid], v.source, v.id);
    assert.equal(v.gender === "female", v.source.startsWith("zf_"), v.id);
  }
});
