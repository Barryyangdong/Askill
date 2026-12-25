/**
 * 语音盯盘的规则（纯函数，不碰浏览器）：哪些事件要播、怎么去重、冷却、排队，以及播什么。
 * 出声在 useVoiceAlerts.ts（Web Speech API），设置界面在 VoiceSettings.tsx。
 *
 * 事件类型由注册表 VOICE_EVENT_TYPES 驱动：每类写名称、默认开关、默认冷却、文案拼法；设置界面按注册表画，
 * 加一类事件只要在注册表里加一条（后端在盯盘轮询的 events 里给出这一类就会播，没给不报错）。
 * - 只播开启之后新到的事件：第一次拿到数据、换日、关着的时候到的，都只记「见过」，不补播。
 * - 同一个对象同一类事件在冷却期内不重复播；急拉 / 急跌按幅度门槛筛，其余类型没有幅度，一直留着。
 * - 排队最多留 3 条，积压时丢最旧的；到手时已经过去两分钟以上的不播（切回页面时一次回来一批的那种）。
 * - 文案由程序拼，只陈述已经发生的现象：不带买卖建议，也不出现金额、股数、成本、盈亏（所以隐私模式下也没有可遮的东西）；
 *   后端给的状态文字里带买卖措辞或金额股数的，整条不播。
 * - 「只播持仓与自选」按异动自带的名单标签在本机浏览器里筛；持仓状态变化只在本机播报，不向任何接口发送持仓。
 */
import type { AlertKind, WatchAlert } from "./watchTypes";

/** 急拉急跌的幅度档位（异动流的筛选和语音播报共用） */
export const ALERT_THRESHOLDS = [1.5, 3, 5];
export const ALERT_KINDS: AlertKind[] = ["急拉", "急跌", "封板", "开板"];
export type VoiceScope = "all" | "mine";

export const VOICE_STORAGE_KEY = "Askill-watch-voice";
export const COOLDOWN_MIN = 1;
export const COOLDOWN_MAX = 60;
export const DEFAULT_COOLDOWN = 5;
export const QUEUE_MAX = 3;
export const STALE_SECONDS = 120;
export const LOG_MAX = 30;

/** 一条可以播报的事件：四类个股异动由 WatchAlert 转来，其余由后端放在盯盘轮询的 events 里 */
export interface VoiceEvent {
  /** 事件类型（注册表里的 key） */
  type: string;
  /** 发生时刻 HH:MM:SS */
  ts: string;
  /** 没在看的时候发生的，打开后补上的 */
  before?: boolean;
  code?: string;
  name?: string;
  /** 题材名 */
  tag?: string;
  /** 状态文字：涨停 / 跌停 / 封板 / 翻绿 … */
  state?: string;
  direction?: "up" | "down";
  change_pct?: number | null;
  /** 等级升降：从几级到几级 */
  from?: number | null;
  to?: number | null;
  count?: number | null;
  /** 后端给的去重键（键|时:分） */
  id?: string;
  /** 后端拼好的一句话 */
  msg?: string;
  /** 在哪些名单里（持仓 / 自选 …） */
  sources?: string[];
  /** 后端标的：只和自己的持仓有关，只在本机播，不进给 AI 的上下文 */
  personal?: boolean;
}
export interface VoiceLine { speech: string; text: string }
export type VoiceGroup = "个股异动" | "风向标" | "大盘" | "题材" | "持仓";
export interface VoiceEventType {
  key: string;
  name: string;
  group: VoiceGroup;
  /** 设置界面里的一句说明 */
  desc: string;
  defaultOn: boolean;
  defaultCooldownMin: number;
  /** 受「急拉急跌幅度」门槛限制 */
  magnitude?: boolean;
  /** 涉及自己的持仓：只在本机播，文案不含金额股数 */
  personal?: boolean;
  /** 冷却按什么算同一个对象（代码、题材名…） */
  subject(e: VoiceEvent): string;
  /** 文案拼法；拼不出来（缺字段、带了不该念的字）返回 null，这条不播 */
  line(e: VoiceEvent, ctx: { windowMin: number }): VoiceLine | null;
}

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
  /** 事件类型 key → 开关和冷却 */
  rules: Record<string, VoiceRule>;
}

export const clampCooldown = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(COOLDOWN_MAX, Math.max(COOLDOWN_MIN, Math.round(n))) : DEFAULT_COOLDOWN;
};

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

const finiteNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** 后端给的状态文字能不能念：不能带买卖措辞，也不能带金额、股数 */
const FORBIDDEN_STATE = /买|卖|加仓|减仓|清仓|建仓|止损|止盈|建议|目标价|抄底|\d\s*(?:元|股|手|万|亿)/;
const cleanState = (v: string | undefined): string | null => {
  const t = (v ?? "").replace(/\s+/g, "").slice(0, 12);
  return t && !FORBIDDEN_STATE.test(t) ? t : null;
};
const cleanTag = (v: string | undefined): string | null => (v ?? "").replace(/\s+/g, "").slice(0, 16) || null;

/** 四类个股异动的文案：只写名称、事件和幅度；不写价格、金额、股数，也不带任何操作建议 */
function alertLine(e: VoiceEvent, windowMin: number): VoiceLine {
  const name = spokenName({ name: e.name ?? "", code: e.code ?? "" });
  const change = finiteNum(e.change_pct);
  if (e.type === "封板" || e.type === "开板" || change === null) return { speech: `${name}，${e.type}`, text: `${name} ${e.type}` };
  return {
    speech: `${name}，${spokenInt(windowMin)}分钟${e.type}${spokenPct(change)}`,
    text: `${name} ${windowMin} 分钟${e.type} ${Math.abs(change).toFixed(1)}%`,
  };
}
const alertType = (key: AlertKind, desc: string, magnitude: boolean): VoiceEventType => ({
  key, name: key, group: "个股异动", desc, defaultOn: true, defaultCooldownMin: DEFAULT_COOLDOWN, magnitude,
  subject: e => e.code ?? "", line: (e, ctx) => alertLine(e, ctx.windowMin),
});
/** 后端已经拼好的一句话（events 里的 msg）：结构化字段拼不出来时念它。带买卖措辞的不念；涉及持仓的再多拦一层金额、股数 */
const TRADE_WORDS = /买|卖|加仓|减仓|清仓|建仓|止损|止盈|建议|目标价|抄底/;
function msgLine(e: VoiceEvent, personal = false): VoiceLine | null {
  const text = (e.msg ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!text || TRADE_WORDS.test(text) || (personal && FORBIDDEN_STATE.test(text))) return null;
  // 念法：箭头念「到」，书名号和括号不念
  const speech = text.replace(/\+/g, "").replace(/%/g, "个点").replace(/\s*→\s*/g, "到").replace(/[「」]/g, "").replace(/（([^）]*)）/g, "，$1").replace(/：/g, "，");
  return { speech, text };
}
/** 冷却按什么算同一件事：后端给了去重键（id = 键|时:分）就用键 */
const idKey = (e: VoiceEvent): string | null => (e.id ? e.id.replace(/\|\d{2}:\d{2}$/, "") : null);
const stockName = (e: VoiceEvent): string | null => (e.name || e.code ? spokenName({ name: e.name ?? "", code: e.code ?? "" }) : null);

/**
 * 事件类型注册表。前四类来自盯盘轮询的异动（alerts）；后面几类由后端放在轮询返回的 events 里，
 * 没给这个字段、或给了注册表里没有的类型，都只是不播，不报错。
 * 加一类：在这里加一条，设置界面、默认设置、冷却就都有了。
 */
export const VOICE_EVENT_TYPES: VoiceEventType[] = [
  alertType("急拉", "几分钟内急涨，受幅度门槛限制。", true),
  alertType("急跌", "几分钟内急跌，受幅度门槛限制。", true),
  alertType("封板", "碰到涨停价。", false),
  alertType("开板", "离开涨停价。", false),
  { key: "vane_limit", name: "风向标涨跌停", group: "风向标", desc: "昨日风向标里的票涨停或跌停。", defaultOn: true, defaultCooldownMin: 5,
    subject: e => idKey(e) ?? e.code ?? e.name ?? "",
    line: e => {
      const name = stockName(e);
      const state = cleanState(e.state) ?? (e.direction === "up" ? "涨停" : e.direction === "down" ? "跌停" : null);
      return name && state ? { speech: `风向标${name}，${state}`, text: `风向标 ${name} ${state}` } : msgLine(e);
    } },
  { key: "market_monitor", name: "大盘监控", group: "大盘", desc: "指数急涨急跌、翻红翻绿这类大盘事件。", defaultOn: true, defaultCooldownMin: 10,
    subject: e => idKey(e) ?? `${e.name ?? "大盘"}|${e.state ?? e.direction ?? ""}`,
    line: e => {
      const name = (e.name ?? "").replace(/\s+/g, "") || "大盘";
      const state = cleanState(e.state);
      if (!state) return msgLine(e);
      const change = finiteNum(e.change_pct);
      return change === null ? { speech: `${name}，${state}`, text: `${name} ${state}` }
        : { speech: `${name}，${state}${spokenPct(change)}`, text: `${name} ${state} ${Math.abs(change).toFixed(1)}%` };
    } },
  { key: "theme_level", name: "题材等级升降", group: "题材", desc: "题材升到强势、主线，或稳住以后掉出来；来回跳的不播。", defaultOn: true, defaultCooldownMin: 10,
    subject: e => e.tag ?? "",
    line: e => {
      const tag = cleanTag(e.tag);
      const from = finiteNum(e.from), to = finiteNum(e.to);
      const dir = e.direction ?? (from !== null && to !== null && from !== to ? (to > from ? "up" : "down") : null);
      if (!tag || !dir) return msgLine(e);
      const verb = dir === "up" ? "升" : "降";
      return to !== null && Number.isInteger(to) ? { speech: `题材${tag}，${verb}到${spokenInt(to)}级`, text: `题材 ${tag} ${verb}到 ${to} 级` }
        : { speech: `题材${tag}，等级${dir === "up" ? "上升" : "下降"}`, text: `题材 ${tag} 等级${dir === "up" ? "上升" : "下降"}` };
    } },
  { key: "theme_new", name: "新题材", group: "题材", desc: "今天新出现的涨停题材。", defaultOn: true, defaultCooldownMin: 30,
    subject: e => e.tag ?? "",
    line: e => {
      const tag = cleanTag(e.tag);
      if (e.msg && finiteNum(e.count) === null) return msgLine(e);
      if (!tag) return null;
      const n = finiteNum(e.count);
      return n !== null && Number.isInteger(n) && n > 0 ? { speech: `新题材，${tag}，涨停${spokenInt(n)}只`, text: `新题材 ${tag} 涨停 ${n} 只` }
        : { speech: `新题材，${tag}`, text: `新题材 ${tag}` };
    } },
  { key: "holding_state", name: "持仓状态变化", group: "持仓", desc: "持仓里的票封板、开板、跌停、翻红翻绿。只在本机播，文案不含金额和股数。", defaultOn: true, defaultCooldownMin: 5, personal: true,
    subject: e => idKey(e) ?? `${e.code ?? e.name ?? ""}|${e.state ?? ""}`,
    line: e => {
      const name = stockName(e), state = cleanState(e.state);
      return name && state ? { speech: `持仓${name}，${state}`, text: `持仓 ${name} ${state}` } : msgLine(e, true);
    } },
];
export const voiceEventType = (key: string): VoiceEventType | undefined => VOICE_EVENT_TYPES.find(t => t.key === key);
export const VOICE_GROUPS: VoiceGroup[] = ["个股异动", "风向标", "大盘", "题材", "持仓"];

export const defaultVoiceSettings = (): VoiceSettings => ({
  on: false, muted: false, voice: "", scope: "all", threshold: ALERT_THRESHOLDS[0]!,
  rules: Object.fromEntries(VOICE_EVENT_TYPES.map(t => [t.key, { on: t.defaultOn, cooldownMin: t.defaultCooldownMin }])),
});

/** 本机存的设置读回来：坏的、缺的字段回到默认，不抛错；注册表里新加的类型用默认值 */
export function parseVoiceSettings(raw: string | null): VoiceSettings {
  const base = defaultVoiceSettings();
  if (!raw) return base;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return base; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return base;
  const o = v as Record<string, unknown>;
  const rules = o.rules && typeof o.rules === "object" ? o.rules as Record<string, unknown> : {};
  for (const t of VOICE_EVENT_TYPES) {
    const r = rules[t.key];
    if (r && typeof r === "object") {
      const rule = r as Record<string, unknown>;
      base.rules[t.key] = { on: typeof rule.on === "boolean" ? rule.on : t.defaultOn, cooldownMin: clampCooldown(rule.cooldownMin) };
    }
  }
  return {
    ...base,
    on: o.on === true, muted: o.muted === true, voice: typeof o.voice === "string" ? o.voice : "",
    scope: o.scope === "mine" ? "mine" : "all",
    threshold: ALERT_THRESHOLDS.includes(o.threshold as number) ? o.threshold as number : base.threshold,
  };
}

/** 异动 → 事件 */
export const alertEvent = (a: WatchAlert): VoiceEvent => ({ type: a.kind, ts: a.ts, code: a.code, name: a.name, change_pct: a.change_pct, sources: a.sources, ...(a.before && { before: true }) });

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/**
 * 盯盘轮询返回里的事件（后端陆续加）：读 events，认不出的条目跳过。字段名照后端文档；
 * 后端现在的形状（orchestrator/src/finance/shortline/watch_events.ts）：{ id, ts, kind, title, msg, code?, theme?, personal? }，kind 按 BACKEND_KINDS 对到注册表的类型，
 * 文案用后端拼好的 msg；也认带结构化字段的写法（type，tag / theme，state / status，from / level_from，to / level_to），那时由注册表自己拼。
 */
const BACKEND_KINDS: Record<string, string> = { vane_limit: "vane_limit", market: "market_monitor", grade: "theme_level", new_theme: "theme_new", position: "holding_state" };
export function watchEvents(view: unknown): VoiceEvent[] {
  const raw = view && typeof view === "object" ? (view as Record<string, unknown>).events ?? (view as Record<string, unknown>).voice_events : null;
  if (!Array.isArray(raw)) return [];
  const out: VoiceEvent[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const kind = str(e.kind);
    const type = str(e.type) ?? (kind ? BACKEND_KINDS[kind] ?? kind : undefined), ts = str(e.ts) ?? str(e.time);
    if (!type || !ts || secondsOfDay(ts) === null) continue;
    const direction = e.direction === "up" || e.direction === "down" ? e.direction : undefined;
    out.push({
      type, ts, id: str(e.id), msg: str(e.msg) ?? str(e.title), code: str(e.code), name: str(e.name), tag: str(e.tag) ?? str(e.theme), state: str(e.state) ?? str(e.status), direction,
      change_pct: finiteNum(e.change_pct), from: finiteNum(e.from ?? e.level_from), to: finiteNum(e.to ?? e.level_to), count: finiteNum(e.count),
      sources: Array.isArray(e.sources) ? e.sources.filter((x): x is string => typeof x === "string") : undefined,
      ...(e.personal === true ? { personal: true } : {}),
    });
  }
  return out;
}

/** 播报文案和文字记录（四类个股异动；保留给旧调用） */
export function voiceLine(a: WatchAlert, windowMin: number): VoiceLine {
  return alertLine(alertEvent(a), windowMin);
}

export type VoiceStatus = "spoken" | "muted" | "dropped" | "stale";
export const VOICE_STATUS_TEXT: Record<VoiceStatus, string> = { spoken: "已播", muted: "静音", dropped: "积压未播", stale: "过时未播" };
export interface VoiceItem {
  id: string; ts: string; code: string; name: string;
  /** 事件类型 key（四类个股异动就是「急拉」这些字） */
  kind: string;
  speech: string; text: string; status: VoiceStatus;
  /** 持仓那一类：只在本机，不进给 AI 的上下文 */
  personal?: boolean;
}

export interface VoiceState {
  /** 这份「见过」是哪天的；换日清空重来 */
  day: string | null;
  seen: Set<string>;
  /** `对象|类型` → 上一次播的时刻（当天第几秒） */
  last: Map<string, number>;
}
export const createVoiceState = (): VoiceState => ({ day: null, seen: new Set(), last: new Map() });

export const alertId = (day: string, a: Pick<WatchAlert, "ts" | "code" | "kind">) => `${day}|${a.ts}|${a.code}|${a.kind}`;
const eventId = (day: string, e: VoiceEvent, subject: string) => `${day}|${e.ts}|${subject}|${e.type}`;
/** "10:29:41" → 当天第几秒；认不出 → null */
export function secondsOfDay(hms: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(hms ?? "");
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
}

const MINE = (e: VoiceEvent) => Boolean(e.sources?.some(x => x === "持仓" || x === "自选" || x === "holdings" || x === "watchlist"));

/** 这条事件按当前设置要不要播（不含去重和冷却）。注册表里没有的类型不播 */
export function eventMatches(e: VoiceEvent, s: VoiceSettings): boolean {
  const type = voiceEventType(e.type);
  if (!type || !s.rules[type.key]?.on) return false;
  if (type.magnitude) {
    const change = finiteNum(e.change_pct);
    if (change !== null && Math.abs(change) < s.threshold - 1e-9) return false;
  }
  // 「只播持仓与自选」只筛个股异动；大盘、题材、风向标不是个股名单里的事，照播；持仓状态变化本来就是自己的
  return s.scope === "all" || type.group !== "个股异动" || MINE(e);
}
/** 这条异动按当前设置要不要播（不含去重和冷却） */
export const voiceMatches = (a: WatchAlert, s: VoiceSettings): boolean => eventMatches(alertEvent(a), s);

/**
 * 吃进一轮轮询回来的异动和事件，返回这一轮该处理的条目（旧的在前）。会改 state。
 * - 换日或第一次：全部记成见过，不返回（历史事件不补播）。
 * - 总开关关着：只记见过，不返回（之后再打开也不补播）。
 * - 其余：没见过、设置里要播、不在冷却期的返回；到手时已过去 STALE_SECONDS 以上的标成「过时未播」，静音时标成「静音」。
 */
export function ingestAlerts(state: VoiceState, view: { date: string; clock: string; alerts: WatchAlert[]; rules: { window_min: number }; events?: unknown }, settings: VoiceSettings): VoiceItem[] {
  const first = state.day !== view.date;
  if (first) { state.day = view.date; state.seen = new Set(); state.last = new Map(); }
  const fresh: { e: VoiceEvent; id: string; subject: string }[] = [];
  // 后端给的异动是新的在前；合上事件后按发生时刻从早到晚处理
  const all = [...[...view.alerts].reverse().map(alertEvent), ...watchEvents(view)]
    .map((e, i) => ({ e, i, at: secondsOfDay(e.ts) ?? 0 })).sort((x, y) => x.at - y.at || x.i - y.i);
  for (const { e } of all) {
    const subject = voiceEventType(e.type)?.subject(e) ?? e.code ?? e.tag ?? "";
    const id = eventId(view.date, e, subject);
    if (state.seen.has(id)) continue;
    state.seen.add(id);
    // 没在看的时候发生的，打开后补上的：只记见过，不念，也不往文字记录里堆「过时未播」
    if (!e.before) fresh.push({ e, id, subject });
  }
  if (first || !settings.on) return [];
  const now = secondsOfDay(view.clock);
  const out: VoiceItem[] = [];
  for (const { e, id, subject } of fresh) {
    if (!eventMatches(e, settings)) continue;
    const type = voiceEventType(e.type)!;
    const line = type.line(e, { windowMin: view.rules.window_min });
    if (!line) continue;
    const at = secondsOfDay(e.ts) ?? now ?? 0;
    const key = `${subject}|${e.type}`;
    const prev = state.last.get(key);
    if (prev !== undefined && at - prev < settings.rules[type.key]!.cooldownMin * 60) continue;
    state.last.set(key, at);
    const stale = now !== null && now - at > STALE_SECONDS;
    out.push({ id, ts: e.ts, code: e.code ?? "", name: e.name || e.tag || e.code || type.name, kind: e.type, ...line,
      status: stale ? "stale" : settings.muted ? "muted" : "spoken", ...(type.personal || e.personal ? { personal: true } : {}) });
  }
  return out;
}

/**
 * 要不要在后台轮询持仓管理读数：后端只有在那个视图被问到时才产生「持仓状态变化」事件，
 * 所以语音开着、持仓那一类也开着时页面要一直问它（哪怕屏上没有持仓面板）。
 */
export const wantsPositionEvents = (s: VoiceSettings): boolean => s.on && s.rules.holding_state?.on === true;

/** 事件类型的显示名（文字记录里的类别一栏）；注册表里没有的原样 */
export const voiceKindName = (kind: string): string => voiceEventType(kind)?.name ?? kind;

/**
 * 回放时的文字记录：回放不出声，只把那一刻之前、按当前规则会播的事件和异动列成文字（新的在前）。
 * 不做冷却和「打开之后才播」的判断——这是照规则回看，不是当时真的播过。
 */
export function replayVoiceRows(view: { date: string; alerts: WatchAlert[]; rules: { window_min: number }; events?: unknown } | null, settings: VoiceSettings, max = LOG_MAX): VoiceItem[] {
  if (!view) return [];
  const rows: VoiceItem[] = [];
  const seen = new Set<string>();
  for (const e of [...view.alerts.map(alertEvent), ...watchEvents(view)]) {
    const type = voiceEventType(e.type);
    if (!type || !eventMatches(e, { ...settings, on: true })) continue;
    const line = type.line(e, { windowMin: view.rules.window_min });
    if (!line) continue;
    const id = eventId(view.date, e, type.subject(e));
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, ts: e.ts, code: e.code ?? "", name: e.name || e.tag || e.code || type.name, kind: e.type, ...line, status: "muted", ...(type.personal || e.personal ? { personal: true } : {}) });
  }
  return rows.sort((a, b) => (secondsOfDay(b.ts) ?? 0) - (secondsOfDay(a.ts) ?? 0)).slice(0, max);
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

/** 神经网络合成的自然音色（Edge 的 Online (Natural)、Chrome 的 Google 普通话、苹果的增强 / 优化 / Siri 音色），比系统老式音色顺耳得多 */
export const naturalVoice = (name: string): boolean => /natural|neural|online|google|premium|enhanced|siri|增强|优化|高品质/i.test(name);

/**
 * 要连谷歌服务器才念得出来的在线音色（Chrome 的「Google 普通话」等）：中国大陆连不上，念的时候没声也不报错。
 * Edge 的 Online (Natural) 走微软的服务器，大陆能用，不算在内。
 */
export const googleOnlineVoice = (v: { name: string; localService?: boolean }): boolean => v.localService !== true && /google/i.test(v.name);

/**
 * 中文音色排个序：谷歌在线音色排最后（大陆连不上）；其余自然音色在前，普通话（zh-CN）在台湾、香港、粤语前面，同档按名字。
 * 「自动」用排第一的，不再用浏览器默认那个（多半是最生硬的系统音色）；排前面的念不出声时换下一个（useVoiceAlerts.ts）。
 */
export function rankVoices<T extends { lang: string; name: string; localService?: boolean }>(voices: T[]): T[] {
  const region = (lang: string) => { const l = lang.replace("_", "-").toLowerCase(); return l === "zh-cn" || l.startsWith("cmn") ? 0 : l.startsWith("zh-tw") ? 1 : 2; };
  return chineseVoices(voices).map((v, i) => ({ v, i })).sort((a, b) =>
    Number(googleOnlineVoice(a.v)) - Number(googleOnlineVoice(b.v))
    || Number(naturalVoice(b.v.name)) - Number(naturalVoice(a.v.name)) || region(a.v.lang) - region(b.v.lang) || a.i - b.i).map((x) => x.v);
}
