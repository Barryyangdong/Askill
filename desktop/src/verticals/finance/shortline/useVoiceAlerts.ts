/**
 * 语音盯盘的出声和状态（浏览器 Web Speech API 的 speechSynthesis，没有新依赖）。规则（去重、冷却、排队、文案）在 voiceAlerts.ts。
 * - 设置存本机浏览器（localStorage），页头开关和「数据」抽屉里的设置读同一份。
 * - 页面不可见时不播；总开关关掉、离开页面时把没播完的停掉。
 * - 浏览器不支持 speechSynthesis 时什么都不播，界面上开关置灰并写明原因。
 * 这里只读轮询回来的异动；不向任何接口发送数据。
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { storageGet, storageSet } from "@/lib/storage";
import { isImeComposing } from "../../../core/lib/hotkeys";
import type { WatchPoll } from "./useWatchPoll";
import { useWatchPositions } from "./watch/themesData";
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
  /** 最近一次试播用了哪个音色、中途换过哪些（写在「试播」旁边，念不出声时看得到原因） */
  heard: string | null;
  /** 开关开着、但这次打开页面后还没在页面上点过：浏览器还不让出声，点一下页面任意处就恢复 */
  needsGesture: boolean;
  update: (patch: Partial<Omit<VoiceSettings, "rules">>) => void;
  /** kind = 事件类型注册表里的 key */
  updateRule: (kind: string, patch: Partial<VoiceRule>) => void;
  record: (items: VoiceItem[]) => void;
  setBlocked: (why: string | null) => void;
  setHeard: (note: string | null) => void;
  setNeedsGesture: (on: boolean) => void;
}

const save = (settings: VoiceSettings) => { storageSet(VOICE_STORAGE_KEY, JSON.stringify(settings)); return settings; };

/** 刷新页面后开关仍开着、还没点过页面时的说明（点一下就清掉） */
export const VOICE_NEEDS_GESTURE = "刷新页面后，浏览器要先在页面上点一下才允许出声；点一下页面任意处就恢复播报。";

export const useVoiceStore = create<VoiceStore>((set, get) => ({
  settings: parseVoiceSettings(storageGet(VOICE_STORAGE_KEY)),
  log: [],
  blocked: null,
  heard: null,
  needsGesture: false,
  update: (patch) => {
    const was = get().settings;
    set(s => ({ settings: save({ ...s.settings, ...patch }) }));
    // 打开开关的那一下点击就是浏览器要的用户手势：当场用浏览器自带音色念一句，解锁出声，也让人马上听到开了
    if (patch.on === true && !was.on) primeVoice(!(patch.muted ?? was.muted));
  },
  updateRule: (kind, patch) => set(s => ({ settings: save({ ...s.settings, rules: { ...s.settings.rules, [kind]: { ...s.settings.rules[kind]!, ...patch } } }) })),
  record: (items) => set(s => ({ log: appendVoiceLog(s.log, items) })),
  setBlocked: (blocked) => set({ blocked }),
  setHeard: (heard) => set({ heard }),
  setNeedsGesture: (needsGesture) => set(s => ({
    needsGesture,
    blocked: needsGesture ? VOICE_NEEDS_GESTURE : s.blocked === VOICE_NEEDS_GESTURE ? null : s.blocked,
  })),
}));

export const voiceSupported = (): boolean =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";

export interface VoiceOption { id: string; label: string }
let voiceCache: VoiceOption[] = [];
const NO_VOICES: VoiceOption[] = [];
function readVoices() {
  const list = voiceSupported() ? rankVoices(window.speechSynthesis.getVoices()) : [];
  const next = list.map(v => ({ id: v.voiceURI, label: `${v.name}（${v.lang}）${naturalVoice(v.name) ? " · 自然" : ""}${v.localService ? "" : " · 在线"}` }));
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

/** 一个音色开念前最多等多久：在线音色连不上服务器时浏览器既不出声也不报错，等不到就换下一个 */
export const VOICE_START_MS = 4_000;
/** 这次打开页面期间念不出声的音色（报错或几秒没开念）：「自动」不再选它们，后面的播报不用每句都等 */
const deadVoices = new Set<string>();
/** 每次 stopVoice 加一：停了之后才轮到换音色重念的那句不再念 */
let generation = 0;
let startTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 念一句。选了音色先用它，「自动」按排序用第一个；这个音色报错、或几秒没开念，就换排在后面的下一个，
 * 都念不出来才放弃并写明原因（不让一句话悄悄没声）。report 收到这一句最后用了哪个音色、中途换过哪些。
 */
function utter(speech: string, voiceId: string, done: () => void, report?: (note: string) => void) {
  const all = window.speechSynthesis.getVoices();
  const chosen = voiceId ? all.find(v => v.voiceURI === voiceId) : undefined;
  const ranked = rankVoices(all).filter(v => v !== chosen && !deadVoices.has(v.voiceURI));
  const order: (SpeechSynthesisVoice | undefined)[] = chosen ? [chosen, ...ranked] : ranked.length ? ranked : [undefined];
  const gen = generation;
  const tried: string[] = [];
  const attempt = (i: number) => {
    if (gen !== generation) return;
    const voice = order[i];
    const name = voice ? `「${voice.name}」` : "浏览器默认音色";
    const u = new window.SpeechSynthesisUtterance(speech);
    u.lang = "zh-CN";
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    let settled = false;
    const settle = () => { if (settled) return false; settled = true; clearTimeout(guard); clearTimeout(startTimer); return true; };
    const end = () => { if (!settle()) return; report?.([...tried, `用${name}念完`].join("；")); done(); };
    const fail = (why: string) => {
      if (!settle()) return;
      if (voice) deadVoices.add(voice.voiceURI);
      tried.push(`${name}${why}`);
      if (gen !== generation) return;
      window.speechSynthesis.cancel();
      if (i + 1 < order.length) { setTimeout(() => attempt(i + 1), 60); return; }
      useVoiceStore.getState().setBlocked(`浏览器自带的中文音色都没念出来（${tried.join("；")}）。谷歌在线音色在中国大陆连不上；Windows 可以在「设置 → 时间和语言 → 语音」里装中文语音。`);
      report?.(tried.join("；"));
      done();
    };
    u.onstart = () => {
      clearTimeout(startTimer);
      // 念出声了：之前「要先点一下」「都没念出来」的说明不再成立
      const st = useVoiceStore.getState();
      if (st.blocked || st.needsGesture) useVoiceStore.setState({ blocked: null, needsGesture: false });
    };
    u.onend = end;
    u.onerror = (e) => {
      // 没有用户点击过页面时浏览器不让出声；被停掉、被下一句顶掉的不算这个音色的错
      if (e.error === "not-allowed") { if (settle()) { useVoiceStore.getState().setBlocked("浏览器要先在页面上点一下才允许出声。"); waitForGesture(); done(); } return; }
      if (e.error === "interrupted" || e.error === "canceled") { if (settle()) done(); return; }
      fail(`报错（${e.error}）`);
    };
    startTimer = setTimeout(() => fail(`${VOICE_START_MS / 1000} 秒没出声`), VOICE_START_MS);
    // 个别浏览器念完不回调：最多等 20 秒
    guard = setTimeout(end, 20_000);
    // Chrome 偶尔停在「暂停」状态，先恢复再念
    window.speechSynthesis.resume?.();
    window.speechSynthesis.speak(u);
  };
  attempt(0);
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
  clearTimeout(startTimer);
  if (voiceSupported()) window.speechSynthesis.cancel();
}

/**
 * 在用户手势里（点击、按键的处理函数里，同步调用）解锁出声。audible = true 念一句「语音播报已打开」，
 * 走和播报同一条路（选的音色念不出声就换下一个）；静音时念一句空话，只为解锁（Safari 要第一次 speak 落在手势里）。
 * 不下载任何东西，用的是浏览器自带音色。
 */
export function primeVoice(audible = true) {
  if (!voiceSupported()) return;
  const store = useVoiceStore.getState();
  if (store.needsGesture) store.setNeedsGesture(false);
  if (!audible) {
    const u = new window.SpeechSynthesisUtterance("");
    u.volume = 0;
    window.speechSynthesis.resume?.();
    window.speechSynthesis.speak(u);
    return;
  }
  stopVoice();
  store.setBlocked(null);
  speaking = true;
  utter("语音播报已打开", store.settings.voice, () => { speaking = false; drain(); });
}

let gestureListening = false;
/**
 * 开关开着、但浏览器还不让出声（刷新了页面、还没点过）：界面上写明，等第一次点击或按键时解锁，之后的播报照常念。
 * 已经点过页面（navigator.userActivation.hasBeenActive）就不用等。
 */
export function waitForGesture() {
  if (!voiceSupported() || gestureListening) return;
  const nav = navigator as Navigator & { userActivation?: { hasBeenActive: boolean } };
  if (nav.userActivation?.hasBeenActive) return;
  gestureListening = true;
  useVoiceStore.getState().setNeedsGesture(true);
  const events = ["pointerdown", "keydown"] as const;
  const onGesture = (e: Event) => {
    // 输入法组字时的按键不算（等组完字的下一次按键或点击）
    if (e.type === "keydown" && isImeComposing(e as KeyboardEvent)) return;
    events.forEach(t => window.removeEventListener(t, onGesture, true));
    gestureListening = false;
    if (!useVoiceStore.getState().needsGesture) return;
    useVoiceStore.getState().setNeedsGesture(false);
    const s = useVoiceStore.getState().settings;
    // 关着或静音时不出声；开着就念一句空话解锁（不打扰），后面新到的事件照常念
    if (s.on) primeVoice(false);
  };
  events.forEach(t => window.addEventListener(t, onGesture, true));
}

/** 试播：用当前音色念一句示例（不进文字记录） */
export function testVoice() {
  if (!voiceSupported()) return;
  stopVoice();
  const store = useVoiceStore.getState();
  store.setBlocked(null);
  store.setHeard("正在念…");
  speaking = true;
  const gen = generation;
  // Chrome 在 cancel 之后马上 speak 偶尔会把这句吞掉：隔一小会儿再念
  setTimeout(() => {
    if (gen !== generation) return;
    utter("语音播报试播。示例股份，三分钟急拉百分之三点二", useVoiceStore.getState().settings.voice, () => { speaking = false; drain(); },
      note => useVoiceStore.getState().setHeard(note));
  }, 80);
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
  // 关掉总开关或静音：没念完的停掉
  useEffect(() => { if (!settings.on || settings.muted) stopVoice(); }, [settings.on, settings.muted]);
  // 刷新页面后开关仍开着：浏览器要等第一次点击或按键才让出声，先在界面上写明，点一下就恢复
  const live = enabled && settings.on && !settings.muted;
  useEffect(() => {
    if (live) waitForGesture();
    else if (useVoiceStore.getState().needsGesture) useVoiceStore.getState().setNeedsGesture(false);
  }, [live]);
  useEffect(() => stopVoice, []);
}
