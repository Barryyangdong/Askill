/**
 * 开源音色（Kokoro-82M v1.1-zh，Apache-2.0）：页面这一侧。后端在 orchestrator/src/voice_tts.ts，浏览器合成在 public/voice-tts-worker.js。
 * - 状态（合成方式、模型齐没齐、下载进度）从 GET /api/voice-tts 取，下载中每 1.5 秒再问一次；
 * - 合成：本机合成（native）POST /api/voice-tts/speak 拿 WAV；浏览器合成（wasm）交给 Web Worker；
 * - 同一句话在这次打开页面期间只合成一次（按「音色 + 文字」记住最近 100 句）。
 * 模型只在使用者选了开源音色时才下载；合成失败由调用方退回浏览器自带音色。
 */
import { useSyncExternalStore } from "react";

export type VoiceTtsEngine = "native" | "wasm" | "off";
export type VoiceTtsState = "missing" | "preparing" | "ready" | "failed";
export interface OpenVoice { id: string; label: string; gender: "female" | "male"; source: string; /** 模型里的说话人编号 */ sid: number }
export interface VoiceTtsStatus {
  engine: VoiceTtsEngine;
  state: VoiceTtsState;
  progress?: { stage: string; done?: number; total?: number };
  error?: string;
  download: number;
  model: string;
  voices: OpenVoice[];
  sources: { name: string; license: string; url: string }[];
}

/** 开源音色的 id 都以 kokoro- 开头（和浏览器音色的 voiceURI 分开） */
export const OPEN_VOICE_PREFIX = "kokoro-";
export const isOpenVoice = (id: string): boolean => id.startsWith(OPEN_VOICE_PREFIX);
/** 「自动」在开源音色可用时用这个 */
export const DEFAULT_OPEN_VOICE = "kokoro-f1";
/** 后端没回状态（旧后端、没连上）时界面照样能列出来的音色 */
export const OPEN_VOICES_FALLBACK: OpenVoice[] = [
  { id: "kokoro-f1", label: "女声一", gender: "female", source: "zf_006", sid: 8 },
  { id: "kokoro-f2", label: "女声二", gender: "female", source: "zf_086", sid: 50 },
  { id: "kokoro-f3", label: "女声三", gender: "female", source: "zf_024", sid: 17 },
  { id: "kokoro-m1", label: "男声一", gender: "male", source: "zm_081", sid: 94 },
  { id: "kokoro-m2", label: "男声二", gender: "male", source: "zm_097", sid: 100 },
];

/**
 * 交给开源音色念的文字：名字里连着的英文字母拆开念（「ST华微」→「S T 华微」，不然整词查不到会被跳过）。
 */
export const openVoiceText = (text: string): string =>
  text.replace(/[A-Za-z]{2,}/g, w => (/^[A-Z]+$/.test(w) ? ` ${w.split("").join(" ")} ` : ` ${w} `)).replace(/\s+/g, " ").trim();
/** 合成超过这个时长的一句不等了，这句用浏览器音色念（浏览器里合成慢：一句播报在快的电脑上要 3–6 秒，慢的电脑更久）；只算合成，不算把模型载入浏览器 */
export const SYNTH_TIMEOUT_MS = 8_000;
export const WASM_SYNTH_TIMEOUT_MS = 8_000;

// ---------------------------------------------------------------- 状态

let status: VoiceTtsStatus | null = null;
let statusError: string | null = null;
let polling: ReturnType<typeof setTimeout> | undefined;
let loading: Promise<VoiceTtsStatus | null> | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const fn of listeners) fn(); };

/** 浏览器合成的载入进度（模型第一次要下载到浏览器里） */
export interface WasmLoad { state: "idle" | "loading" | "ready" | "failed"; done?: number; total?: number; error?: string }
let wasmLoad: WasmLoad = { state: "idle" };

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) } });
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* 不是 JSON */ }
  if (!res.ok) throw new Error((body && typeof body === "object" && "error" in body && typeof body.error === "string") ? body.error : `HTTP ${res.status}`);
  return body as T;
}

function setStatus(next: VoiceTtsStatus | null, error: string | null = null) {
  status = next;
  statusError = error;
  clearTimeout(polling);
  if (next?.state === "preparing") polling = setTimeout(() => { void refreshVoiceTts(); }, 1500);
  notify();
}

export function refreshVoiceTts(): Promise<VoiceTtsStatus | null> {
  loading ??= requestJson<VoiceTtsStatus>("/api/voice-tts")
    .then(s => { setStatus(s); return s; })
    .catch(e => { setStatus(null, e instanceof Error ? e.message : String(e)); return null; })
    .finally(() => { loading = null; });
  return loading;
}

/** 开始下载模型（已经齐了、正在下载就不重复） */
export async function prepareVoiceTts(): Promise<void> {
  try { setStatus(await requestJson<VoiceTtsStatus>("/api/voice-tts/prepare", { method: "POST", body: "{}" })); }
  catch (e) { setStatus(status, e instanceof Error ? e.message : String(e)); }
}

export const voiceTtsSnapshot = () => status;
export const openVoicesOf = (s: VoiceTtsStatus | null): OpenVoice[] => (s?.engine === "off" ? [] : s?.voices?.length ? s.voices : OPEN_VOICES_FALLBACK);

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export interface VoiceTtsView { status: VoiceTtsStatus | null; error: string | null; wasm: WasmLoad }
let view: VoiceTtsView = { status, error: statusError, wasm: wasmLoad };
const readView = () => {
  if (view.status !== status || view.error !== statusError || view.wasm !== wasmLoad) view = { status, error: statusError, wasm: wasmLoad };
  return view;
};
const SERVER_VIEW: VoiceTtsView = { status: null, error: null, wasm: { state: "idle" } };
/** 设置界面读这个：开源音色的状态（第一次用时去问后端） */
export function useVoiceTts(): VoiceTtsView {
  const v = useSyncExternalStore(subscribe, readView, () => SERVER_VIEW);
  if (typeof window !== "undefined" && !status && !statusError && !loading) void refreshVoiceTts();
  return v;
}

/** 开源音色现在能不能马上出声（模型齐了；浏览器合成还要已经载入过） */
export function openVoiceReady(): boolean {
  if (status?.state !== "ready") return false;
  return status.engine === "native" || (status.engine === "wasm" && wasmLoad.state === "ready");
}

// ---------------------------------------------------------------- 浏览器合成（Web Worker）

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (b: Blob) => void; reject: (e: Error) => void }>();

function setWasm(next: WasmLoad) { wasmLoad = next; notify(); }

function wasmWorker(s: VoiceTtsStatus): Worker {
  if (worker) return worker;
  const w = new Worker("/voice-tts-worker.js");
  worker = w;
  setWasm({ state: "loading", done: 0 });
  w.onmessage = (ev: MessageEvent<{ type: string; id?: number; wav?: ArrayBuffer; message?: string; done?: number; total?: number }>) => {
    const m = ev.data;
    if (m.type === "progress") setWasm({ state: "loading", done: m.done, total: m.total });
    else if (m.type === "ready") setWasm({ state: "ready" });
    else if (m.type === "audio" && m.id !== undefined && m.wav) { waiting.get(m.id)?.resolve(new Blob([m.wav], { type: "audio/wav" })); waiting.delete(m.id); }
    else if (m.type === "error") {
      if (m.id !== undefined) { waiting.get(m.id)?.reject(new Error(m.message || "合成失败")); waiting.delete(m.id); }
      else failWasm(m.message || "浏览器合成没能载入");
    }
  };
  w.onerror = (e) => failWasm(e.message || "浏览器合成没能载入");
  w.postMessage({ type: "init", version: `${s.model}-${s.voices.map(v => v.id).join(",")}`, total: wasmTotal() });
  return w;
}

function failWasm(why: string) {
  worker?.terminate();
  worker = null;
  for (const p of waiting.values()) p.reject(new Error(why));
  waiting.clear();
  setWasm({ state: "failed", error: why });
}

/** 浏览器要下载的大致字节数（模型约 114 MB + 音色表 54 MB + 词表 8 MB + 运行库 14 MB，只用来画进度） */
const wasmTotal = () => 190_700_000;

/** 选了开源音色、浏览器合成时：先把模型载入浏览器（第一次要下载），之后念得快 */
export function warmOpenVoice(): void {
  if (typeof Worker === "undefined") return;
  if (status?.state === "ready" && status.engine === "wasm" && wasmLoad.state !== "loading" && wasmLoad.state !== "ready") wasmWorker(status);
}

function wasmSpeak(s: VoiceTtsStatus, sid: number, text: string): Promise<Blob> {
  const w = wasmWorker(s);
  const id = ++seq;
  return new Promise<Blob>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.postMessage({ type: "speak", id, text, sid, version: `${s.model}-${s.voices.map(v => v.id).join(",")}`, total: wasmTotal() });
  });
}

// ---------------------------------------------------------------- 合成

const memo = new Map<string, Blob>();
const MEMO_MAX = 100;
const remember = (key: string, blob: Blob) => {
  memo.delete(key);
  memo.set(key, blob);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
};

/** 合成一句（WAV）。模型没齐、超时、出错都抛错，由调用方退回浏览器音色 */
export async function synthOpenVoice(voiceId: string, rawText: string, timeoutMs?: number): Promise<Blob> {
  const text = openVoiceText(rawText);
  const key = `${voiceId}|${text}`;
  const hit = memo.get(key);
  if (hit) { remember(key, hit); return hit; }
  const s = status ?? await refreshVoiceTts();
  if (!s || s.state !== "ready") throw new Error("开源音色的模型还没下载好");
  const voice = s.voices.find(v => v.id === voiceId);
  if (!voice) throw new Error("没有这个音色");
  // 浏览器合成：模型还没载入浏览器（第一次要下载，之后每次打开页面也要十几秒）时这句不等，马上交给浏览器音色念；载入接着在后台做
  if (s.engine === "wasm" && wasmLoad.state !== "ready") { warmOpenVoice(); throw new Error("开源音色还在载入浏览器"); }
  const run = s.engine === "native"
    ? fetch("/api/voice-tts/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice: voiceId, text }) })
        .then(async r => { if (!r.ok) throw new Error(`合成失败（${r.status}）`); return r.blob(); })
    : s.engine === "wasm" ? wasmSpeak(s, voice.sid, text) : Promise.reject(new Error("开源音色没有开启"));
  const limit = timeoutMs ?? (s.engine === "wasm" ? WASM_SYNTH_TIMEOUT_MS : SYNTH_TIMEOUT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // 超时了也让它合成完记下来：同一句下次再念就不用等
  run.then(b => remember(key, b), () => {});
  return await Promise.race([run, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("合成超时")), limit); })])
    .finally(() => clearTimeout(timer));
}

/** 下载进度写成一句话（界面用） */
export function voiceTtsProgressText(v: VoiceTtsView): string | null {
  const s = v.status;
  if (!s) return v.error ? `开源音色暂时用不了：${v.error}` : null;
  if (s.engine === "off") return "开源音色在这台机器上关着。";
  const mb = (n: number) => `${Math.round(n / 1_000_000)} MB`;
  if (s.state === "missing") return `第一次用要下载约 ${mb(s.download || 147_000_000)} 的模型，存在本机，之后不用再下载。`;
  if (s.state === "preparing") {
    const p = s.progress;
    if (p?.stage === "extract") return "正在解包模型…";
    if (p?.done !== undefined && p.total) return `正在下载${p.stage === "wasm" ? "浏览器运行库" : "模型"}：${mb(p.done)} / ${mb(p.total)}（${Math.floor(p.done / p.total * 100)}%）`;
    return "正在下载模型…";
  }
  if (s.state === "failed") return `模型没下载成：${s.error ?? "原因不明"}。念的时候先用浏览器音色。`;
  if (s.engine === "native") return "已就绪，本机合成。";
  const w = v.wasm;
  if (w.state === "loading") return `${w.done && w.total ? `正在把模型载入浏览器：${mb(w.done)} / ${mb(w.total)}。` : "正在把模型载入浏览器…"}载入好之前先用浏览器音色念。`;
  if (w.state === "failed") return `浏览器没能载入模型：${w.error ?? "原因不明"}。念的时候先用浏览器音色。`;
  if (w.state === "ready") return "已就绪，在浏览器里合成。";
  return "已就绪，在浏览器里合成（第一次要把模型载入浏览器）。";
}

/** 测试用 */
export function __resetVoiceTts(next: VoiceTtsStatus | null = null, wasm: WasmLoad = { state: "idle" }) {
  status = next; statusError = null; wasmLoad = wasm; memo.clear(); notify();
}
