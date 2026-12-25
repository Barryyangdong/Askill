/**
 * 专属盯盘触发时怎么提醒：页面上的提示卡片一直有；出声、系统通知各一个开关（默认关，存在这个浏览器里）。
 * 出声只用浏览器自带的朗读（Web Speech API），音色跟盯盘语音里选的那个走；系统通知只在页面不在眼前时发。
 */
import { useSyncExternalStore } from "react";
import { VOICE_STORAGE_KEY, parseVoiceSettings, rankVoices } from "../voiceAlerts";
import { loadAlertPrefs, saveAlertPrefs, type AlertPrefs, type WatchAlert } from "./model";

const OFF: AlertPrefs = { voice: false, system: false };
let prefs: AlertPrefs | null = null;
const listeners = new Set<() => void>();
export const alertPrefs = (): AlertPrefs => prefs ??= loadAlertPrefs();
export function setAlertPrefs(next: AlertPrefs): void {
  prefs = next;
  saveAlertPrefs(next);
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const useAlertPrefs = (): AlertPrefs => useSyncExternalStore(subscribe, alertPrefs, () => OFF);

export const speechSupported = (): boolean =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
export const notifySupported = (): boolean => typeof window !== "undefined" && "Notification" in window;

/** 念一句。念不了（浏览器不支持、还没在页面上点过）就算了，页面上的卡片照常出 */
export function sayOnce(text: string): boolean {
  if (!speechSupported()) return false;
  try {
    const all = window.speechSynthesis.getVoices();
    const picked = parseVoiceSettings(window.localStorage.getItem(VOICE_STORAGE_KEY)).voice;
    const voice = (picked ? all.find(v => v.voiceURI === picked) : undefined) ?? rankVoices(all)[0];
    const u = new window.SpeechSynthesisUtterance(text);
    u.lang = voice?.lang ?? "zh-CN";
    if (voice) u.voice = voice;
    window.speechSynthesis.resume?.();
    window.speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}

/** 问浏览器要发系统通知的许可；返回最后的状态 */
export async function askNotify(): Promise<NotificationPermission | "unsupported"> {
  if (!notifySupported()) return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try { return await Notification.requestPermission(); } catch { return "denied"; }
}

/** 发一条系统通知（页面在后台时用）。手机浏览器多半不让页面直接发：发不出就算了 */
export function systemNotify(a: WatchAlert, open: () => void): boolean {
  if (!notifySupported() || Notification.permission !== "granted") return false;
  try {
    const n = new Notification(a.title, { body: a.detail, tag: a.key });
    n.onclick = () => { window.focus(); open(); n.close(); };
    return true;
  } catch { return false; }
}
