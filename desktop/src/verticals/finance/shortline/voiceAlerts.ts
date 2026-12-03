/**
 * 语音盯盘的规则（纯函数，不碰浏览器）：哪些异动要播、怎么去重、冷却、排队，以及播什么。
 * 出声在 useVoiceAlerts.ts（Web Speech API），设置界面在 VoiceSettings.tsx。
 *
 * - 只播开启之后新到的异动：第一次拿到数据、换日、关着的时候到的，都只记「见过」，不补播。
 * - 同一只票同一类事件在冷却期内不重复播；急拉 / 急跌按幅度门槛筛，封板 / 开板没有幅度，一直留着（和异动流同一规矩）。
 * - 排队最多留 3 条，积压时丢最旧的；到手时已经过去两分钟以上的不播（切回页面时一次回来一批的那种）。
 * - 文案由程序拼，只陈述已经发生的现象：不带买卖建议，也不出现金额、股数、成本、盈亏（所以隐私模式下也没有可遮的东西）。
 * - 「只播持仓与自选」按异动自带的名单标签在本机浏览器里筛，不向任何接口发送持仓。
 */
import type { AlertKind, WatchAlert } from "./watchTypes";

/** 急拉急跌的幅度档位（异动流的筛选和语音播报共用） */
export const ALERT_THRESHOLDS = [1.5, 3, 5];
export const ALERT_KINDS: AlertKind[] = ["急拉", "急跌", "封板", "开板"];
export type VoiceScope = "all" | "mine";

export interface VoiceRule { on: boolean; cooldownMin: number }
export interface VoiceSettings {
  /** 总开关（默认关） */
  on: boolean;
  /** 静音：不出声，但文字记录照记 */
  muted: boolean;
  /** 音色（speechSynthesis 的 voiceURI）；空 = 自动 */
  voice: string;
  scope: VoiceScope;
  /** 急拉 / 急跌至少多少个点才播 */
  threshold: number;
  rules: Record<AlertKind, VoiceRule>;
}

export const VOICE_STORAGE_KEY = "Askill-watch-voice";
export const COOLDOWN_MIN = 1;
export const COOLDOWN_MAX = 60;
export const DEFAULT_COOLDOWN = 5;
export const QUEUE_MAX = 3;
export const STALE_SECONDS = 120;
export const LOG_MAX = 30;

export const defaultVoiceSettings = (): VoiceSettings => ({
  on: false, muted: false, voice: "", scope: "all", threshold: ALERT_THRESHOLDS[0]!,
  rules: Object.fromEntries(ALERT_KINDS.map(k => [k, { on: true, cooldownMin: DEFAULT_COOLDOWN }])) as Record<AlertKind, VoiceRule>,
});

export const clampCooldown = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(COOLDOWN_MAX, Math.max(COOLDOWN_MIN, Math.round(n))) : DEFAULT_COOLDOWN;
};

/** 本机存的设置读回来：坏的、缺的字段回到默认，不抛错 */
export function parseVoiceSettings(raw: string | null): VoiceSettings {
  const base = defaultVoiceSettings();
  if (!raw) return base;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return base; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return base;
  const o = v as Record<string, unknown>;
  const rules = o.rules && typeof o.rules === "object" ? o.rules as Record<string, unknown> : {};
  for (const k of ALERT_KINDS) {
    const r = rules[k];
    if (r && typeof r === "object") {
      const rule = r as Record<string, unknown>;
      base.rules[k] = { on: typeof rule.on === "boolean" ? rule.on : true, cooldownMin: clampCooldown(rule.cooldownMin) };
    }
  }
  return {
    ...base,
    on: o.on === true, muted: o.muted === true, voice: typeof o.voice === "string" ? o.voice : "",
    scope: o.scope === "mine" ? "mine" : "all",
    threshold: ALERT_THRESHOLDS.includes(o.threshold as number) ? o.threshold as number : base.threshold,
  };
}

const DIGITS = "零一二三四五六七八九";
/** 0–999 的整数念成中文（十、十二、二十、一百零五）；超出的原样写数字 */
export function spokenInt(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n < 10) return DIGITS[n]!;
  if (n < 20) return `十${n % 10 ? DIGITS[n % 10] : ""}`;
  if (n < 100) return `${DIGITS[Math.floor(n / 10)]}十${n % 10 ? DIGITS[n % 10] : ""}`;
  const rest = n % 100;
  return `${DIGITS[Math.floor(n / 100)]}百${rest === 0 ? "" : rest < 10 ? `零${DIGITS[rest]}` : rest < 20 ? `一${spokenInt(rest)}` : spokenInt(rest)}`;
}

/** 幅度念法：3.2 → 「百分之三点二」，3 → 「百分之三」（取绝对值，保留一位小数） */
export function spokenPct(pct: number): string {
  const tenths = Math.round(Math.abs(pct) * 10);
  const whole = Math.floor(tenths / 10), frac = tenths % 10;
  return `百分之${spokenInt(whole)}${frac ? `点${DIGITS[frac]}` : ""}`;
}

/** 念出来的名字：去掉 * 号和空白（「*ST 某某」念成「ST某某」） */
const spokenName = (a: Pick<WatchAlert, "name" | "code">) => (a.name || a.code).replace(/[*\s]/g, "") || a.code;

/** 播报文案和文字记录。只写名称、事件和幅度；不写价格、金额、股数，也不带任何操作建议 */
export function voiceLine(a: WatchAlert, windowMin: number): { speech: string; text: string } {
  const name = spokenName(a);
  const change = typeof a.change_pct === "number" && Number.isFinite(a.change_pct) ? a.change_pct : null;
  if (a.kind === "封板" || a.kind === "开板") return { speech: `${name}，${a.kind}`, text: `${name} ${a.kind}` };
  if (change === null) return { speech: `${name}，${a.kind}`, text: `${name} ${a.kind}` };
  return {
    speech: `${name}，${spokenInt(windowMin)}分钟${a.kind}${spokenPct(change)}`,
    text: `${name} ${windowMin} 分钟${a.kind} ${Math.abs(change).toFixed(1)}%`,
  };
}

export type VoiceStatus = "spoken" | "muted" | "dropped" | "stale";
export const VOICE_STATUS_TEXT: Record<VoiceStatus, string> = { spoken: "已播", muted: "静音", dropped: "积压未播", stale: "过时未播" };
export interface VoiceItem {
  id: string; ts: string; code: string; name: string; kind: AlertKind;
  speech: string; text: string; status: VoiceStatus;
}

export interface VoiceState {
  /** 这份「见过」是哪天的；换日清空重来 */
  day: string | null;
  seen: Set<string>;
  /** `代码|类型` → 上一次播的时刻（当天第几秒） */
  last: Map<string, number>;
}
export const createVoiceState = (): VoiceState => ({ day: null, seen: new Set(), last: new Map() });

export const alertId = (day: string, a: Pick<WatchAlert, "ts" | "code" | "kind">) => `${day}|${a.ts}|${a.code}|${a.kind}`;
/** "10:29:41" → 当天第几秒；认不出 → null */
export function secondsOfDay(hms: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(hms ?? "");
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
}

/** 这条异动按当前设置要不要播（不含去重和冷却） */
export function voiceMatches(a: WatchAlert, s: VoiceSettings): boolean {
  if (!s.rules[a.kind]?.on) return false;
  const change = typeof a.change_pct === "number" && Number.isFinite(a.change_pct) ? a.change_pct : null;
  if (change !== null && Math.abs(change) < s.threshold - 1e-9) return false;
  return s.scope === "all" || a.sources.includes("持仓") || a.sources.includes("自选");
}

/**
 * 吃进一轮轮询回来的异动，返回这一轮该处理的条目（旧的在前）。会改 state。
 * - 换日或第一次：全部记成见过，不返回（历史异动不补播）。
 * - 总开关关着：只记见过，不返回（之后再打开也不补播）。
 * - 其余：没见过、设置里要播、不在冷却期的返回；到手时已过去 STALE_SECONDS 以上的标成「过时未播」，静音时标成「静音」。
 */
export function ingestAlerts(state: VoiceState, view: { date: string; clock: string; alerts: WatchAlert[]; rules: { window_min: number } }, settings: VoiceSettings): VoiceItem[] {
  const first = state.day !== view.date;
  if (first) { state.day = view.date; state.seen = new Set(); state.last = new Map(); }
  const fresh: WatchAlert[] = [];
  // 后端给的是新的在前；按发生顺序处理
  for (const a of [...view.alerts].reverse()) {
    const id = alertId(view.date, a);
    if (state.seen.has(id)) continue;
    state.seen.add(id);
    fresh.push(a);
  }
  if (first || !settings.on) return [];
  const now = secondsOfDay(view.clock);
  const out: VoiceItem[] = [];
  for (const a of fresh) {
    if (!voiceMatches(a, settings)) continue;
    const at = secondsOfDay(a.ts) ?? now ?? 0;
    const key = `${a.code}|${a.kind}`;
    const prev = state.last.get(key);
    if (prev !== undefined && at - prev < settings.rules[a.kind].cooldownMin * 60) continue;
    state.last.set(key, at);
    const stale = now !== null && now - at > STALE_SECONDS;
    out.push({ id: alertId(view.date, a), ts: a.ts, code: a.code, name: a.name || a.code, kind: a.kind, ...voiceLine(a, view.rules.window_min),
      status: stale ? "stale" : settings.muted ? "muted" : "spoken" });
  }
  return out;
}

/** 排队：最多留 max 条，积压时丢最旧的 */
export function enqueueVoice<T>(queue: T[], incoming: T[], max = QUEUE_MAX): { queue: T[]; dropped: T[] } {
  const all = [...queue, ...incoming];
  const cut = Math.max(0, all.length - max);
  return { queue: all.slice(cut), dropped: all.slice(0, cut) };
}

/** 文字记录：新的在前，最多留 LOG_MAX 条；同一条再来（状态变了）就更新 */
export function appendVoiceLog(log: VoiceItem[], items: VoiceItem[], max = LOG_MAX): VoiceItem[] {
  let next = log;
  for (const item of items) next = [item, ...next.filter(x => x.id !== item.id)];
  return next.slice(0, max);
}

/** 音色列表里的中文音色（zh / cmn / yue 开头） */
export function chineseVoices<T extends { lang: string }>(voices: T[]): T[] {
  return voices.filter(v => /^(zh|cmn|yue)\b/i.test(v.lang.replace("_", "-")));
}
