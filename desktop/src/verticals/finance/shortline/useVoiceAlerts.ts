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
import { DEFAULT_OPEN_VOICE, isOpenVoice, openVoiceReady, refreshVoiceTts, synthOpenVoice, warmOpenVoice } from "./voiceTts";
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
  update: (patch: Partial<Omit<VoiceSettings, "rules">>) => void;
  /** kind = 事件类型注册表里的 key */
  updateRule: (kind: string, patch: Partial<VoiceRule>) => void;
  record: (items: VoiceItem[]) => void;
  setBlocked: (why: string | null) => void;
}

const save = (settings: VoiceSettings) => { storageSet(VOICE_STORAGE_KEY, JSON.stringify(settings)); return settings; };

export const useVoiceStore = create<VoiceStore>((set) => ({
  settings: parseVoiceSettings(storageGet(VOICE_STORAGE_KEY)),
  log: [],
  blocked: null,
  update: (patch) => set(s => ({ settings: save({ ...s.settings, ...patch }) })),
  updateRule: (kind, patch) => set(s => ({ settings: save({ ...s.settings, rules: { ...s.settings.rules, [kind]: { ...s.settings.rules[kind]!, ...patch } } }) })),
  record: (items) => set(s => ({ log: appendVoiceLog(s.log, items) })),
  setBlocked: (blocked) => set({ blocked }),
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

/** 浏览器自带音色念一句；voiceId 是开源音色（或空）时用排第一的浏览器音色 */
function utterBrowser(speech: string, voiceId: string, done: () => void) {
  const u = new window.SpeechSynthesisUtterance(speech);
  u.lang = "zh-CN";
  const all = window.speechSynthesis.getVoices();
  // 选了就用选的；「自动」用排第一的中文音色（自然音色优先），都没有才交给浏览器默认
  const voice = (voiceId && !isOpenVoice(voiceId) ? all.find(v => v.voiceURI === voiceId) : undefined) ?? rankVoices(all)[0];
  if (voice) { u.voice = voice; u.lang = voice.lang; }
  let finished = false;
  const finish = () => { if (finished) return; finished = true; clearTimeout(guard); done(); };
  u.onend = finish;
  u.onerror = (e) => {
    // 没有用户点击过页面时浏览器不让出声
    if (e.error === "not-allowed") useVoiceStore.getState().setBlocked("浏览器要先在页面上点一下才允许出声。");
    finish();
  };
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
/** 每次 stopVoice 加一：停了之后才合成完的那句不再念 */
let generation = 0;

function utter(speech: string, voiceId: string, done: () => void) {
  const open = openVoiceFor(voiceId, openVoiceReady());
  if (!open || typeof Audio === "undefined") { if (voiceSupported()) utterBrowser(speech, voiceId, done); else done(); return; }
  const gen = generation;
  let finished = false;
  const finish = () => { if (finished) return; finished = true; clearTimeout(guard); done(); };
  const fallback = () => { if (gen !== generation || finished) return; if (voiceSupported()) utterBrowser(speech, "", finish); else finish(); };
  synthOpenVoice(open, speech).then(blob => {
    if (gen !== generation) return;
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    audio = a;
    const end = () => { URL.revokeObjectURL(url); if (audio === a) audio = null; finish(); };
    a.onended = end;
    a.onerror = () => { URL.revokeObjectURL(url); if (audio === a) audio = null; fallback(); };
    guard = setTimeout(end, 15_000);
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
  queue = [];
  speaking = false;
  generation++;
  clearTimeout(guard);
  if (audio) { audio.pause(); audio = null; }
  if (voiceSupported()) window.speechSynthesis.cancel();
}

/** 试播：用当前音色念一句示例（不进文字记录） */
export function testVoice() {
  if (!voiceSupported() && !isOpenVoice(useVoiceStore.getState().settings.voice)) return;
  stopVoice();
  useVoiceStore.getState().setBlocked(null);
  speaking = true;
  utter("试播。示例股份，三分钟急拉百分之三点二", useVoiceStore.getState().settings.voice, () => { speaking = false; drain(); });
}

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
