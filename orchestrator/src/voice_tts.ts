/**
 * 开源中文音色(Kokoro-82M v1.1-zh,Apache-2.0,经 sherpa-onnx 运行):模型下载、本机合成、合成结果缓存。
 *
 * 两种合成方式(engine):
 * - native:本机后端用 Python 的 sherpa-onnx 合成(快,一句短话约 1 秒),合成进程用到才起、闲 10 分钟退出,不占 API 进程内存;
 * - wasm:后端只下载、提供模型文件,浏览器在 Web Worker 里用 sherpa-onnx 官方的 WASM 运行库合成
 *   (远程模式默认用它:云端机器内存紧,合成交给使用者自己的浏览器)。
 * VRA_TTS_ENGINE=native|wasm|off 可以指定;不指定时远程模式用 wasm,本机装了 sherpa-onnx 用 native,否则用 wasm。
 *
 * 模型文件只在使用者选了开源音色后才下载(固定版本、校验 sha256,官方地址连不上时走下载镜像),
 * 存在共用数据根(本机版即 .local/)的 voice-tts/,不进仓库。来源与许可证见 scripts/voice_tts.py 文件头和 VOICE_TTS_SOURCES。
 * 合成结果按「模型版本 + 音色 + 语速 + 文字」缓存成 WAV 文件,同一句话第二次直接回文件。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { ServiceContext } from "./service.ts";

export const VOICE_TTS_MODEL = "kokoro-int8-multi-lang-v1_1";
export const VOICE_TTS_WASM = "2.0.4";
/** 下载体积(字节):模型包;浏览器合成另加运行库包 */
export const VOICE_TTS_DOWNLOAD = { model: 147_052_523, wasm: 126_603_036 };

export interface VoiceTtsVoice { id: string; label: string; gender: "female" | "male"; /** Kokoro 里的原名 */ source: string; /** 模型里的说话人编号(103 个音色里的第几个) */ sid: number }
/**
 * 产品用的音色:在模型的 100 个中文音色里实测挑的(每个音色合成同一组播报短句,语音识别认回来的错字最少、
 * DNSMOS 音质分高、男女分开;2026-12-10,sherpa-onnx 2.0.4,int8 模型)。
 */
export const VOICE_TTS_VOICES: VoiceTtsVoice[] = [
  { id: "kokoro-f1", label: "女声一", gender: "female", source: "zf_006", sid: 8 },
  { id: "kokoro-f2", label: "女声二", gender: "female", source: "zf_086", sid: 50 },
  { id: "kokoro-f3", label: "女声三", gender: "female", source: "zf_024", sid: 17 },
  { id: "kokoro-m1", label: "男声一", gender: "male", source: "zm_081", sid: 94 },
  { id: "kokoro-m2", label: "男声二", gender: "male", source: "zm_097", sid: 100 },
];

export const VOICE_TTS_SOURCES = [
  { name: "Kokoro-82M v1.1-zh", license: "Apache-2.0", url: "https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh" },
  { name: "sherpa-onnx", license: "Apache-2.0", url: "https://github.com/k2-fsa/sherpa-onnx" },
];

/** 浏览器合成要取的文件(都在 .local/voice-tts/ 下,只认这几个名字) */
export const VOICE_TTS_FILES: Record<string, { dir: "model" | "wasm"; type: string }> = {
  "model.int8.onnx": { dir: "model", type: "application/octet-stream" },
  "voices.bin": { dir: "model", type: "application/octet-stream" },
  "tokens.txt": { dir: "model", type: "text/plain; charset=utf-8" },
  "lexicon-us-en.txt": { dir: "model", type: "text/plain; charset=utf-8" },
  "lexicon-zh.txt": { dir: "model", type: "text/plain; charset=utf-8" },
  "date-zh.fst": { dir: "model", type: "application/octet-stream" },
  "phone-zh.fst": { dir: "model", type: "application/octet-stream" },
  "number-zh.fst": { dir: "model", type: "application/octet-stream" },
  "sherpa-onnx-wasm-main-tts.js": { dir: "wasm", type: "text/javascript; charset=utf-8" },
  "sherpa-onnx-wasm-main-tts.wasm": { dir: "wasm", type: "application/wasm" },
  "sherpa-onnx-tts.js": { dir: "wasm", type: "text/javascript; charset=utf-8" },
};
const MODEL_FILES = Object.keys(VOICE_TTS_FILES).filter(f => VOICE_TTS_FILES[f]!.dir === "model");
const WASM_FILES = Object.keys(VOICE_TTS_FILES).filter(f => VOICE_TTS_FILES[f]!.dir === "wasm");

/** 下载镜像(和一键更新同一份):官方地址连不上时用,内容仍按 sha256 校验 */
const MIRRORS = ["https://ghfast.top/", "https://gh-proxy.com/"];
export const TEXT_MAX = 120;
const CACHE_MAX_FILES = 3000;
const CACHE_KEEP_FILES = 2000;
const IDLE_EXIT_MS = 10 * 60_000;
const SPEAK_TIMEOUT_MS = 20_000;

export type VoiceTtsEngine = "native" | "wasm" | "off";
export type VoiceTtsState = "missing" | "preparing" | "ready" | "failed";
export interface VoiceTtsStatus {
  engine: VoiceTtsEngine;
  state: VoiceTtsState;
  /** 下载进度:哪一包、下了多少、一共多少;解包时 stage = extract */
  progress?: { stage: string; done?: number; total?: number };
  error?: string;
  /** 要下载多少字节(还没下载时给界面写说明) */
  download: number;
  model: string;
  voices: VoiceTtsVoice[];
  sources: typeof VOICE_TTS_SOURCES;
}

/** 只要数据根;多用户部署的上下文另带所有人共用的 marketRoot */
type RootCtx = Pick<ServiceContext, "dataRoot"> & { marketRoot?: string };
/** 模型和合成缓存放在共用数据根(多用户部署时所有人共用一份,不按用户各下一份) */
export const voiceTtsDir = (ctx: RootCtx) => path.join(ctx.marketRoot ?? ctx.dataRoot, "voice-tts");
const script = (ctx: Pick<ServiceContext, "repoRoot">) => path.join(ctx.repoRoot, "scripts", "voice_tts.py");

interface Runtime {
  native?: Promise<boolean>;
  preparing?: { progress?: VoiceTtsStatus["progress"] };
  failed?: string;
  worker?: SynthProcess;
  inflight: Map<string, Promise<string>>;
  writes: number;
}
const runtimes = new Map<string, Runtime>();
const runtimeOf = (ctx: RootCtx): Runtime => {
  const key = voiceTtsDir(ctx);
  let r = runtimes.get(key);
  if (!r) { r = { inflight: new Map(), writes: 0 }; runtimes.set(key, r); }
  return r;
};

function pythonEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", PYTHONNOUSERSITE: "1" };
}

/** 本机 Python 里有没有 sherpa-onnx(查一次记住) */
function nativeAvailable(ctx: ServiceContext): Promise<boolean> {
  const rt = runtimeOf(ctx);
  rt.native ??= new Promise<boolean>((resolve) => {
    let out = "";
    let child;
    try { child = spawn(ctx.python, [script(ctx), "check"], { env: pythonEnv(), stdio: ["ignore", "pipe", "ignore"] }); }
    catch { resolve(false); return; }
    const timer = setTimeout(() => { child.kill(); resolve(false); }, 20_000);
    child.stdout.on("data", (d: Buffer) => { out += d.toString("utf8"); });
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", () => { clearTimeout(timer); resolve(/"native":\s*true/.test(out)); });
  });
  return rt.native;
}

export async function voiceTtsEngine(ctx: ServiceContext, env: NodeJS.ProcessEnv = process.env): Promise<VoiceTtsEngine> {
  const forced = env.VRA_TTS_ENGINE;
  if (forced === "native" || forced === "wasm" || forced === "off") return forced;
  if (env.VRA_REMOTE === "1") return "wasm";
  return (await nativeAvailable(ctx)) ? "native" : "wasm";
}

interface Manifest { model?: string; wasm?: string }
function readManifest(ctx: RootCtx): Manifest {
  try { return JSON.parse(fs.readFileSync(path.join(voiceTtsDir(ctx), "model", "manifest.json"), "utf8")) as Manifest; } catch { return {}; }
}
const hasFiles = (dir: string, names: string[]) => names.every(n => fs.existsSync(path.join(dir, n)));

/** 模型(和浏览器合成要的运行库)是不是都在、版本对得上 */
export function voiceTtsReady(ctx: RootCtx, engine: VoiceTtsEngine): boolean {
  if (engine === "off") return false;
  const m = readManifest(ctx);
  const root = voiceTtsDir(ctx);
  const model = m.model === VOICE_TTS_MODEL && hasFiles(path.join(root, "model"), MODEL_FILES);
  if (!model || engine === "native") return model;
  return m.wasm === VOICE_TTS_WASM && hasFiles(path.join(root, "wasm"), WASM_FILES);
}

export async function voiceTtsStatus(ctx: ServiceContext, env: NodeJS.ProcessEnv = process.env): Promise<VoiceTtsStatus> {
  const engine = await voiceTtsEngine(ctx, env);
  const rt = runtimeOf(ctx);
  const ready = voiceTtsReady(ctx, engine);
  const state: VoiceTtsState = engine === "off" ? "missing" : rt.preparing ? "preparing" : ready ? "ready" : rt.failed ? "failed" : "missing";
  const m = readManifest(ctx);
  const download = (m.model === VOICE_TTS_MODEL ? 0 : VOICE_TTS_DOWNLOAD.model) + (engine === "wasm" && m.wasm !== VOICE_TTS_WASM ? VOICE_TTS_DOWNLOAD.wasm : 0);
  return {
    engine, state, download, model: VOICE_TTS_MODEL,
    ...(rt.preparing?.progress ? { progress: rt.preparing.progress } : {}),
    ...(state === "failed" && rt.failed ? { error: rt.failed } : {}),
    voices: VOICE_TTS_VOICES,
    sources: VOICE_TTS_SOURCES,
  };
}

/** 开始下载(已经在下、已经齐了就不重复);马上返回,进度看 voiceTtsStatus */
export async function prepareVoiceTts(ctx: ServiceContext, env: NodeJS.ProcessEnv = process.env): Promise<VoiceTtsStatus> {
  const engine = await voiceTtsEngine(ctx, env);
  const rt = runtimeOf(ctx);
  if (engine === "off" || rt.preparing || voiceTtsReady(ctx, engine)) return voiceTtsStatus(ctx, env);
  rt.failed = undefined;
  const job: NonNullable<Runtime["preparing"]> = {};
  rt.preparing = job;
  const args = [script(ctx), "prepare", voiceTtsDir(ctx), ...(engine === "wasm" ? ["--wasm"] : []), ...MIRRORS.flatMap(m => ["--mirror", m])];
  let lastError = "";
  const done = (error?: string) => {
    if (rt.preparing !== job) return;
    rt.preparing = undefined;
    if (error) rt.failed = error;
  };
  try {
    const child = spawn(ctx.python, args, { env: pythonEnv(), stdio: ["ignore", "pipe", "pipe"] });
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let msg: { stage?: string; done?: number; total?: number; error?: string };
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.stage === "failed") lastError = msg.error ?? "下载失败";
      else if (msg.stage && msg.stage !== "ready") job.progress = { stage: msg.stage, ...(msg.done !== undefined ? { done: msg.done } : {}), ...(msg.total !== undefined ? { total: msg.total } : {}) };
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString("utf8")).slice(-400); });
    child.on("error", (e) => done(`没能启动 Python:${e.message}`));
    child.on("close", (code) => done(code === 0 ? undefined : lastError || stderr.trim().split("\n").pop() || `下载进程退出(${code})`));
  } catch (e) {
    done(`没能启动 Python:${e instanceof Error ? e.message : String(e)}`);
  }
  return voiceTtsStatus(ctx, env);
}

// ---------------------------------------------------------------- 本机合成

class SynthProcess {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private idle: NodeJS.Timeout | undefined;
  private seq = 0;
  dead = false;

  constructor(ctx: ServiceContext, onExit: () => void) {
    this.child = spawn(ctx.python, [script(ctx), "serve", voiceTtsDir(ctx)], { env: pythonEnv(), stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.resume();
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      let msg: { id?: string; ok?: boolean; error?: string };
      try { msg = JSON.parse(line); } catch { return; }
      const p = msg.id ? this.pending.get(msg.id) : undefined;
      if (!p || !msg.id) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(); else p.reject(new Error(msg.error || "合成失败"));
    });
    const exit = () => {
      if (this.dead) return;
      this.dead = true;
      clearTimeout(this.idle);
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error("合成进程退出了")); }
      this.pending.clear();
      onExit();
    };
    this.child.on("error", exit);
    this.child.on("close", exit);
    this.child.stdin.on("error", () => {});
    this.touch();
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_EXIT_MS);
    this.idle.unref();
  }

  synth(text: string, sid: number, out: string): Promise<void> {
    this.touch();
    const id = String(++this.seq);
    return new Promise<void>((resolve, reject) => {
      // 第一句要等模型载入(约 1 秒),时限从发出算
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("合成超时")); }, SPEAK_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, text, sid, speed: 1.0, out })}\n`);
    });
  }

  stop() { if (!this.dead) this.child.kill(); }
}

/** 念出来的文字:去掉控制字符和多余空白,限长 */
export function cleanSpeech(text: unknown): string {
  return typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) : "";
}

export const voiceTtsCacheKey = (voice: VoiceTtsVoice, text: string) =>
  crypto.createHash("sha256").update(`${VOICE_TTS_MODEL}|${voice.source}|1.0|${text}`).digest("hex").slice(0, 40);

export class VoiceTtsError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

/** 本机合成一句,返回 WAV 文件路径(有缓存直接回) */
export async function speakVoiceTts(ctx: ServiceContext, voiceId: unknown, rawText: unknown, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const voice = VOICE_TTS_VOICES.find(v => v.id === voiceId);
  if (!voice) throw new VoiceTtsError("bad_voice", "没有这个音色");
  const text = cleanSpeech(rawText);
  if (!text) throw new VoiceTtsError("empty_text", "没有要念的文字");
  if (await voiceTtsEngine(ctx, env) !== "native") throw new VoiceTtsError("not_native", "这台机器上的开源音色在浏览器里合成");
  if (!voiceTtsReady(ctx, "native")) throw new VoiceTtsError("not_ready", "开源音色的模型还没下载好");
  const dir = path.join(voiceTtsDir(ctx), "cache");
  const file = path.join(dir, `${voiceTtsCacheKey(voice, text)}.wav`);
  if (fs.existsSync(file)) {
    const now = new Date();
    try { fs.utimesSync(file, now, now); } catch { /* 只是给清理排序用 */ }
    return file;
  }
  const rt = runtimeOf(ctx);
  const running = rt.inflight.get(file);
  if (running) return running;
  const job = (async () => {
    fs.mkdirSync(dir, { recursive: true });
    if (!rt.worker || rt.worker.dead) {
      const w: SynthProcess = new SynthProcess(ctx, () => { if (rt.worker === w) rt.worker = undefined; });
      rt.worker = w;
    }
    await rt.worker.synth(text, voice.sid, file);
    if (++rt.writes % 50 === 0) pruneCache(dir);
    return file;
  })().finally(() => rt.inflight.delete(file));
  rt.inflight.set(file, job);
  return job;
}

/** 缓存超过 CACHE_MAX_FILES 个时删到 CACHE_KEEP_FILES 个(先删最久没用的) */
export function pruneCache(dir: string, max = CACHE_MAX_FILES, keep = CACHE_KEEP_FILES): number {
  let names: string[];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith(".wav")); } catch { return 0; }
  if (names.length <= max) return 0;
  const aged = names.map(n => { try { return { n, t: fs.statSync(path.join(dir, n)).mtimeMs }; } catch { return { n, t: 0 }; } }).sort((a, b) => a.t - b.t);
  let removed = 0;
  for (const { n } of aged.slice(0, names.length - keep)) {
    try { fs.unlinkSync(path.join(dir, n)); removed++; } catch { /* 已经没了 */ }
  }
  return removed;
}

/** 浏览器合成要取的文件:只认白名单里的名字,返回本机路径和类型;没准备好返回 null */
export function voiceTtsFile(ctx: RootCtx, name: string): { file: string; type: string } | null {
  const f = Object.hasOwn(VOICE_TTS_FILES, name) ? VOICE_TTS_FILES[name]! : null;
  if (!f) return null;
  const file = path.join(voiceTtsDir(ctx), f.dir, name);
  return fs.existsSync(file) ? { file, type: f.type } : null;
}

/** 测试用:停掉合成进程、清掉进程内状态 */
export function resetVoiceTts(): void {
  for (const rt of runtimes.values()) rt.worker?.stop();
  runtimes.clear();
}
