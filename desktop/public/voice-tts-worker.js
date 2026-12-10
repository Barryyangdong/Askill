/**
 * 开源音色在浏览器里合成(Web Worker,经典脚本)。由 src/verticals/finance/shortline/voiceTts.ts 起。
 * 运行库是 sherpa-onnx 官方的 WASM 包(Apache-2.0),模型是 Kokoro-82M v1.1-zh(Apache-2.0),
 * 都由本机服务从 /api/voice-tts/files/ 提供(后端下载、校验过);这里第一次取到后存进浏览器的 Cache Storage,之后不再下载。
 *
 * 消息:
 *   收 {type:"init", version} → 回 {type:"progress", done, total} … {type:"ready"} 或 {type:"error", message}
 *   收 {type:"speak", id, text, sid} → 回 {type:"audio", id, wav(ArrayBuffer)} 或 {type:"error", id, message}
 */
const BASE = "/api/voice-tts/files/";
const MODEL_FILES = ["model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt", "date-zh.fst", "phone-zh.fst", "number-zh.fst"];
const RUNTIME = ["sherpa-onnx-wasm-main-tts.wasm"];
const CACHE_PREFIX = "askill-voice-tts-";
let tts = null;
let starting = null;

async function openCache(version) {
  try {
    if (!self.caches) return null;
    const name = CACHE_PREFIX + version;
    for (const old of await caches.keys()) if (old.startsWith(CACHE_PREFIX) && old !== name) await caches.delete(old);
    return await caches.open(name);
  } catch {
    return null;
  }
}

async function getFile(cache, name, onBytes) {
  const url = BASE + encodeURIComponent(name);
  let res = cache ? await cache.match(url).catch(() => undefined) : undefined;
  if (!res) {
    const net = await fetch(url, { credentials: "same-origin" });
    if (!net.ok) throw new Error(`取不到 ${name}(${net.status})`);
    const buf = new Uint8Array(await readWithProgress(net, onBytes));
    if (cache) await cache.put(url, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
    return buf;
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  onBytes(buf.length);
  return buf;
}

async function readWithProgress(res, onBytes) {
  if (!res.body) { const b = await res.arrayBuffer(); onBytes(b.byteLength); return b; }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    onBytes(value.length);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out.buffer;
}

function emptyModel() {
  return { model: "", lexicon: "", tokens: "", dataDir: "", noiseScale: 0.667, noiseScaleW: 0.8, lengthScale: 1, acousticModel: "", vocoder: "", voices: "", lang: "",
    encoder: "", decoder: "", featScale: 0.1, tShift: 0.5, targetRMS: 0.1, guidanceScale: 1, lmFlow: "", lmMain: "", textConditioner: "", vocabJson: "",
    tokenScoresJson: "", voiceEmbeddingCacheCapacity: 50, durationPredictor: "", textEncoder: "", vectorEstimator: "", ttsJson: "", unicodeIndexer: "", voiceStyle: "" };
}

function start(version, total) {
  starting ??= (async () => {
    const cache = await openCache(version);
    let done = 0;
    let last = 0;
    const onBytes = (n) => {
      done += n;
      const now = Date.now();
      if (now - last > 300) { last = now; self.postMessage({ type: "progress", done, total }); }
    };
    const files = [];
    for (const name of MODEL_FILES) files.push([name, await getFile(cache, name, onBytes)]);
    const wasm = await getFile(cache, RUNTIME[0], onBytes);
    self.postMessage({ type: "progress", done: total || done, total: total || done });
    await new Promise((resolve, reject) => {
      self.Module = {
        wasmBinary: wasm.buffer,
        locateFile: (p) => BASE + p,
        print: () => {},
        printErr: () => {},
        preRun: [() => { for (const [name, data] of files) self.Module.FS_createDataFile("/", name, data, true, false, false); }],
        onRuntimeInitialized: () => {
          try {
            const e = emptyModel();
            // createOfflineTts 来自 importScripts 进来的 sherpa-onnx-tts.js
            tts = createOfflineTts(self.Module, {
              offlineTtsModelConfig: {
                offlineTtsVitsModelConfig: e, offlineTtsMatchaModelConfig: e, offlineTtsKittenModelConfig: e, offlineTtsZipVoiceModelConfig: e,
                offlineTtsPocketModelConfig: e, offlineTtsSupertonicModelConfig: e,
                offlineTtsKokoroModelConfig: { ...e, model: "./model.int8.onnx", voices: "./voices.bin", tokens: "./tokens.txt", lexicon: "./lexicon-us-en.txt,./lexicon-zh.txt" },
                numThreads: 1, debug: 0, provider: "cpu",
              },
              ruleFsts: "./date-zh.fst,./phone-zh.fst,./number-zh.fst", ruleFars: "", maxNumSentences: 1,
            });
            resolve();
          } catch (err) {
            reject(err);
          }
        },
        onAbort: (why) => reject(new Error(`运行库载入失败:${why}`)),
      };
      importScripts(`${BASE}sherpa-onnx-wasm-main-tts.js`, `${BASE}sherpa-onnx-tts.js`);
    });
  })();
  starting.catch(() => { starting = null; });
  return starting;
}

function wav(samples, sampleRate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return buf;
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.type === "init") {
      await start(String(msg.version || "v"), Number(msg.total) || 0);
      self.postMessage({ type: "ready" });
    } else if (msg.type === "speak") {
      await start(String(msg.version || "v"), Number(msg.total) || 0);
      const audio = tts.generate({ text: String(msg.text || ""), sid: Number(msg.sid) || 0, speed: 1.0 });
      const out = wav(audio.samples, audio.sampleRate);
      self.postMessage({ type: "audio", id: msg.id, wav: out }, [out]);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: err && err.message ? err.message : String(err) });
  }
};
