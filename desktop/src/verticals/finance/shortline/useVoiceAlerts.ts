/**
 * 语音盯盘的出声和状态。规则（去重、冷却、排队、文案）在 voiceAlerts.ts。
 * - 出声两种：开源音色（Kokoro，本机或浏览器里合成，见 voiceTts.ts）和浏览器自带音色（Web Speech API 的 speechSynthesis）。
 *   选了开源音色但模型没齐、合成失败或超时，这一句自动改用浏览器音色念，不会没声。
 * - 设置存本机浏览器（localStorage），页头开关和「数据」抽屉里的设置读同一份。
 * - 页面不可见时不播；总开关关掉、离开页面时把没播完的停掉。
 * - 浏览器不支持 speechSynthesis 时什么都不播，界面上开关置灰并写明原因。
 * 这里只读轮询回来的异动；不向任何接口发送数据。
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { storageGet, storageSet } from "@/lib/storage";
import type { WatchPoll } from "./useWatchPoll";
import { useWatchPositions } from "./watch/themesData";
import { DEFAULT_OPEN_VOICE, isOpenVoice, openVoiceReady, refreshVoiceTts, synthOpenVoice, voiceTtsSnapshot, warmOpenVoice } from "./voiceTts";
import {
  VOICE_STORAGE_KEY, appendVoiceLog, naturalVoice, rankVoices, createVoiceState, enqueueVoice, ingestAlerts, parseVoiceSettings, wantsPositionEvents,
  type VoiceItem, type VoiceRule, type VoiceSettings,
} from "./voiceAlerts";

interface VoiceStore {
  settings: VoiceSettings;
  /** 文字记录（新的在前，只在这次打开页面期间留着） */
  log: VoiceItem[];
  /** 浏览器拦住了出声时的说明 */
  blocked: string | null;
  /** 试播正在等开源音色合成时的说明（出声或改用浏览器音色时清掉） */
  testing: string | null;
  update: (patch: Partial<Omit<VoiceSettings, "rules">>) => void;
  /** kind = 事件类型注册表里的 key */
  updateRule: (kind: string, patch: Partial<VoiceRule>) => void;
  record: (items: VoiceItem[]) => void;
  setBlocked: (why: string | null) => void;
  setTesting: (note: string | null) => void;
}

const save = (settings: VoiceSettings) => { storageSet(VOICE_STORAGE_KEY, JSON.stringify(settings)); return settings; };

export const useVoiceStore = create<VoiceStore>((set) => ({
  settings: parseVoiceSettings(storageGet(VOICE_STORAGE_KEY)),
  log: [],
  blocked: null,
  testing: null,
  update: (patch) => set(s => ({ settings: save({ ...s.settings, ...patch }) })),
  updateRule: (kind, patch) => set(s => ({ settings: save({ ...s.settings, rules: { ...s.settings.rules, [kind]: { ...s.settings.rules[kind]!, ...patch } } }) })),
  record: (items) => set(s => ({ log: appendVoiceLog(s.log, items) })),
  setBlocked: (blocked) => set({ blocked }),
  setTesting: (testing) => set({ testing }),
}));

export const voiceSupported = (): boolean =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";

export interface VoiceOption { id: string; label: string }
let voiceCache: VoiceOption[] = [];
const NO_VOICES: VoiceOption[] = [];
function readVoices() {
  const list = voiceSupported() ? rankVoices(window.speechSynthesis.getVoices()) : [];
  const next = list.map(v => ({ id: v.voiceURI, label: `${v.name}（${v.lang}）${naturalVoice(v.name) ? " · 自然" : ""}` }));
  if (next.length !== voiceCache.length || next.some((v, i) => v.id !== voiceCache[i]!.id)) voiceCache = next;
  return voiceCache;
}
function subscribeVoices(fn: () => void) {
  if (!voiceSupported()) return () => {};
  window.speechSynthesis.addEventListener?.("voiceschanged", fn);
  return () => window.speechSynthesis.removeEventListener?.("voiceschanged", fn);
}
/** 浏览器里的中文音色（有的浏览器要等一会儿才列得出来） */
export const useChineseVoices = (): VoiceOption[] => useSyncExternalStore(subscribeVoices, readVoices, () => NO_VOICES);

// 出声：一次只念一条，后面的排队（最多 3 条，积压丢最旧的）
let queue: VoiceItem[] = [];
let speaking = false;
let guard: ReturnType<typeof setTimeout> | undefined;

/** 每次 stopVoice 加一：停了之后才合成完、才轮到换音色重念的那句不再念 */
let generation = 0;
/** 在线音色几秒内没开念就换下一个（连不上服务器时有的浏览器既不出声也不报错） */
export const ONLINE_START_MS = 4_000;

/**
 * 浏览器自带音色念一句；voiceId 是开源音色（或空）时用排第一的浏览器音色。
 * 这个音色报错、或在线音色几秒内没开念，就换排在后面的下一个音色重念，都不行才算念完（不让一句话悄悄没声）。
 */
function utterBrowser(speech: string, voiceId: string, done: () => void, tried: ReadonlySet<string> = new Set()) {
  const all = window.speechSynthesis.getVoices();
  const ranked = rankVoices(all);
  const voice = (voiceId && !isOpenVoice(voiceId) ? all.find(v => v.voiceURI === voiceId) : undefined) ?? ranked.find(v => !tried.has(v.voiceURI));
  const u = new window.SpeechSynthesisUtterance(speech);
  u.lang = "zh-CN";
  if (voice) { u.voice = voice; u.lang = voice.lang; }
  const gen = generation;
  let finished = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => { if (finished) return; finished = true; clearTimeout(guard); clearTimeout(startTimer); done(); };
  const next = () => {
    if (finished) return;
    finished = true;
    clearTimeout(guard);
    clearTimeout(startTimer);
    if (gen !== generation) return;
    window.speechSynthesis.cancel();
    const nextTried = new Set(tried);
    if (voice) nextTried.add(voice.voiceURI);
    const other = voice ? ranked.find(v => !nextTried.has(v.voiceURI)) : undefined;
    if (other) { utterBrowser(speech, other.voiceURI, done, nextTried); return; }
    useVoiceStore.getState().setBlocked("浏览器自带的音色没念出来（谷歌在线音色在中国大陆连不上）。可以在「音色」里选开源音色。");
    done();
  };
  u.onstart = () => clearTimeout(startTimer);
  u.onend = finish;
  u.onerror = (e) => {
    // 没有用户点击过页面时浏览器不让出声
    if (e.error === "not-allowed") { useVoiceStore.getState().setBlocked("浏览器要先在页面上点一下才允许出声。"); finish(); return; }
    if (e.error === "interrupted" || e.error === "canceled") { finish(); return; }
    next();
  };
  if (voice && !voice.localService) startTimer = setTimeout(next, ONLINE_START_MS);
  // 个别浏览器念完不回调：最多等 15 秒
  guard = setTimeout(finish, 15_000);
  window.speechSynthesis.speak(u);
}

/** 这一句用哪个开源音色：选了开源音色就用它；「自动」在开源音色已经可用时用默认的那个；否则 null（用浏览器音色） */
export function openVoiceFor(voiceId: string, ready: boolean): string | null {
  if (isOpenVoice(voiceId)) return voiceId;
  return !voiceId && ready ? DEFAULT_OPEN_VOICE : null;
}

let audio: HTMLAudioElement | null = null;

/**
 * 念一句。开源音色先合成再放；没合成好（还在载入、超时、出错）这句改用浏览器音色。
 * timeoutMs：等合成最多多久（盯盘播报要及时，用默认的；试播是使用者在等，放宽）；onSound：开始出声或改用浏览器音色时回调。
 */
function utter(speech: string, voiceId: string, done: () => void, opts: { timeoutMs?: number; onSound?: () => void } = {}) {
  const open = openVoiceFor(voiceId, openVoiceReady());
  if (!open || typeof Audio === "undefined") { opts.onSound?.(); if (voiceSupported()) utterBrowser(speech, voiceId, done); else done(); return; }
  const gen = generation;
  let finished = false;
  const finish = () => { if (finished) return; finished = true; clearTimeout(guard); opts.onSound?.(); done(); };
  const fallback = () => { if (gen !== generation || finished) return; opts.onSound?.(); if (voiceSupported()) utterBrowser(speech, "", finish); else finish(); };
  synthOpenVoice(open, speech, opts.timeoutMs).then(blob => {
    if (gen !== generation) return;
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    audio = a;
    const end = () => { URL.revokeObjectURL(url); if (audio === a) audio = null; finish(); };
    a.onended = end;
    a.onerror = () => { URL.revokeObjectURL(url); if (audio === a) audio = null; fallback(); };
    guard = setTimeout(end, 15_000);
    opts.onSound?.();
    a.play().catch((e: unknown) => {
      clearTimeout(guard);
      URL.revokeObjectURL(url);
      if (audio === a) audio = null;
      if (e instanceof DOMException && e.name === "NotAllowedError") { useVoiceStore.getState().setBlocked("浏览器要先在页面上点一下才允许出声。"); finish(); }
      else fallback();
    });
  }, fallback);
}

function drain() {
  if (speaking || !queue.length) return;
  if (document.hidden) { markDropped(queue); queue = []; return; }
  const item = queue.shift()!;
  speaking = true;
  utter(item.speech, useVoiceStore.getState().settings.voice, () => { speaking = false; drain(); });
}

const markDropped = (items: VoiceItem[]) => { if (items.length) useVoiceStore.getState().record(items.map(i => ({ ...i, status: "dropped" as const }))); };

function speakItems(items: VoiceItem[]) {
  const next = enqueueVoice(queue, items);
  queue = next.queue;
  markDropped(next.dropped);
  drain();
}

export function stopVoice() {
  useVoiceStore.getState().setTesting(null);
  queue = [];
  speaking = false;
  generation++;
  clearTimeout(guard);
  if (audio) { audio.pause(); audio = null; }
  if (voiceSupported()) window.speechSynthesis.cancel();
}

/** 试播：用当前音色念一句示例（不进文字记录） */
export function testVoice() {
  const store = useVoiceStore.getState();
  if (!voiceSupported() && !isOpenVoice(store.settings.voice)) return;
  stopVoice();
  store.setBlocked(null);
  if (isOpenVoice(store.settings.voice)) store.setTesting(testNote());
  speaking = true;
  utter(TEST_SPEECH, store.settings.voice, () => { speaking = false; drain(); }, { timeoutMs: TEST_SYNTH_TIMEOUT_MS, onSound: () => {
    // 载入中改用浏览器音色时那句说明留着，合成好出声了才清
    if (useVoiceStore.getState().testing?.startsWith("正在合成")) useVoiceStore.getState().setTesting(null);
  } });
}
/** 试播开源音色时先写一句在干什么（浏览器里合成要几秒，免得以为没声） */
function testNote(): string {
  const st = voiceTtsSnapshot();
  if (st?.state !== "ready") return "开源音色的模型还没下载好，这次先用浏览器音色念。";
  if (!openVoiceReady()) return "开源音色还在载入浏览器，这次先用浏览器音色念。";
  return st.engine === "wasm" ? "正在合成…（在浏览器里合成，一句要几秒）" : "正在合成…";
}
export const TEST_SPEECH = "试播。示例股份，三分钟急拉百分之三点二";
/** 试播是使用者点了在等：等合成最多 30 秒（盯盘播报超过 8 秒就改用浏览器音色，见 voiceTts.ts） */
export const TEST_SYNTH_TIMEOUT_MS = 30_000;

/**
 * 把盯盘轮询接到语音播报上。enabled = false（回看历史日）时不处理。
 * 每一轮：新到的异动和事件（事件类型见 voiceAlerts.ts 的注册表）按设置筛、去重、冷却后，记进文字记录；没静音、页面可见、浏览器支持时排队念出来。
 * 语音开着、「持仓状态变化」那一类也开着时，在后台轮询持仓管理读数：后端只有在它被问到时才产生持仓事件（事件随盯盘轮询的 events 回来，只在本机）。
 */
export function useVoiceAlerts(poll: WatchPoll, enabled = true) {
  const settings = useVoiceStore(s => s.settings);
  const state = useRef(createVoiceState());
  const view = poll.data;
  useWatchPositions(enabled && wantsPositionEvents(settings));
  useEffect(() => {
    if (!view || !enabled) return;
    const items = ingestAlerts(state.current, view, settings);
    if (!items.length) return;
    const canSpeak = voiceSupported() && !document.hidden;
    const marked = items.map(i => i.status === "spoken" && !canSpeak ? { ...i, status: voiceSupported() ? "dropped" as const : "muted" as const } : i);
    useVoiceStore.getState().record(marked);
    const say = marked.filter(i => i.status === "spoken");
    if (say.length) speakItems(say);
  }, [view, enabled, settings]);
  // 开着播报时先问一下开源音色的状态（「自动」在本机合成可用时就用它）；选了开源音色、浏览器合成时先把模型载入浏览器
  useEffect(() => {
    if (!enabled || !settings.on) return;
    void refreshVoiceTts().then(() => { if (isOpenVoice(settings.voice)) warmOpenVoice(); });
  }, [enabled, settings.on, settings.voice]);
  // 关掉总开关或静音：没念完的停掉
  useEffect(() => { if (!settings.on || settings.muted) stopVoice(); }, [settings.on, settings.muted]);
  useEffect(() => stopVoice, []);
}
