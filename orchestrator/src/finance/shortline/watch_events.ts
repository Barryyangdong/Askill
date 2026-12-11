/**
 * 盯盘 · 语音播报其余规则的事件源。和个股异动（watch.ts 的急拉 / 急跌 / 封板 / 开板）并列，接在同一条盯盘轮询的返回里（`events` 字段）。
 *
 * | 类型 kind | 什么时候记一条 |
 * |---|---|
 * | vane_limit | 风向标个股（昨日 / 今日最强题材里有地位的票）此刻到了涨停价或跌停价 |
 * | market | 指数在窗口内（默认 3 分钟）涨跌超过阈值（默认 0.4%）；全市场涨停 / 跌停家数在窗口内增加超过阈值（默认 10 / 5 家） |
 * | grade | 题材等级升降（升降前后有一边到了 grade_min 档才记） |
 * | new_theme | 题材在盘中第一次进入涨停家数前几名（默认前 5、至少 3 只涨停；09:35 之前已经在前几名的不记） |
 * | position | 持仓的状态标签有了新的一条（只存在使用者自己的数据里，不进 AI、不进回放、不进共用快照） |
 *
 * 文案由程序拼，写的是已经发生的事；每条带去重键 id，同一件事在冷却时间内（默认 5 分钟）不重复记。
 * 公共事件落盘在 `<数据根>/shortline/watch-events/<日期>.jsonl`；持仓事件和上一轮的持仓状态标签存在使用者自己的
 * 不外传文档 `watch-personal` 里（按天一份，默认实现在 `<数据根>/shortline/watch-personal/<日期>.json`，过了当天即清）。
 * 第一轮只记下当时的状态、不出事件（程序刚启动时看到的「已经涨停」不是此刻发生的）。
 */
import fs from "node:fs";
import path from "node:path";

import { declareDocKind, userStore } from "../../user_store.ts";

import type { LimitState } from "./theme_calc.ts";
import type { WatchConfig } from "./watch_config.ts";

export type WatchEventKind = "vane_limit" | "market" | "grade" | "new_theme" | "position";
export interface WatchEvent {
  /** 去重键 */
  id: string;
  /** HH:MM:SS */
  ts: string;
  at: string;
  kind: WatchEventKind;
  title: string; msg: string;
  code?: string; theme?: string;
  /** 只和用户自己的持仓有关：页面不要把它放进给 AI 的上下文 */
  personal?: boolean;
}

export interface EventSnap {
  t: number; hms: string;
  indices: { symbol: string; name: string; price: number }[];
  limit_up: number | null; limit_down: number | null;
  grades: { code: string; name: string; grade: number; label: string }[];
  /** 涨停家数从多到少的题材（已经按规则排好） */
  top: { code: string; name: string; limit_up: number }[];
  vane: { code: string; name: string; theme: string; limit: LimitState }[];
}

export interface EventState {
  primed: boolean;
  index: Map<string, { t: number; price: number }[]>;
  limits: { t: number; up: number; down: number }[];
  grades: Map<string, number>;
  topSeen: Set<string>;
  vane: Map<string, LimitState>;
  cooldown: Map<string, number>;
}
export const newEventState = (): EventState => ({ primed: false, index: new Map(), limits: [], grades: new Map(), topSeen: new Set(), vane: new Map(), cooldown: new Map() });

const signed = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
const mins = (sec: number) => (sec % 60 === 0 ? `${sec / 60} 分钟` : `${sec} 秒`);

export function detectEvents(st: EventState, cur: EventSnap, cfg: Pick<WatchConfig, "events" | "vane">): WatchEvent[] {
  const out: WatchEvent[] = [];
  const at = new Date(cur.t).toISOString();
  const emit = (key: string, e: Omit<WatchEvent, "id" | "ts" | "at">) => {
    const last = st.cooldown.get(key);
    if (last !== undefined && cur.t - last < cfg.events.cooldown_sec * 1000) return;
    st.cooldown.set(key, cur.t);
    out.push({ id: `${key}|${cur.hms.slice(0, 5)}`, ts: cur.hms, at, ...e });
  };
  const primed = st.primed;

  // 指数急拉急跌：和窗口里最早那一帧比
  const iw = cfg.events.index_window_sec * 1000;
  for (const ix of cur.indices) {
    const frames = (st.index.get(ix.symbol) ?? []).filter((f) => cur.t - f.t <= iw);
    const base = frames[0];
    if (primed && base && cur.t - base.t >= iw / 3 && base.price > 0) {
      const move = (ix.price / base.price - 1) * 100;
      if (Math.abs(move) >= cfg.events.index_move_pct) {
        const dir = move > 0 ? "急拉" : "急跌";
        emit(`market|index|${ix.symbol}|${dir}`, { kind: "market", title: `${ix.name}${dir}`, msg: `${ix.name} ${mins(Math.round((cur.t - base.t) / 1000))}内${dir} ${signed(move)}`, code: ix.symbol });
      }
    }
    frames.push({ t: cur.t, price: ix.price });
    st.index.set(ix.symbol, frames);
  }

  // 涨跌停家数突变
  if (cur.limit_up !== null && cur.limit_down !== null) {
    const lw = cfg.events.limit_window_sec * 1000;
    st.limits = st.limits.filter((f) => cur.t - f.t <= lw);
    const base = st.limits[0];
    if (primed && base) {
      const span = mins(Math.round((cur.t - base.t) / 1000));
      if (cur.limit_up - base.up >= cfg.events.limit_up_jump) emit("market|limit_up", { kind: "market", title: "涨停家数增加", msg: `涨停家数 ${span}内增加 ${cur.limit_up - base.up} 家，现在 ${cur.limit_up} 家` });
      if (cur.limit_down - base.down >= cfg.events.limit_down_jump) emit("market|limit_down", { kind: "market", title: "跌停家数增加", msg: `跌停家数 ${span}内增加 ${cur.limit_down - base.down} 家，现在 ${cur.limit_down} 家` });
    }
    st.limits.push({ t: cur.t, up: cur.limit_up, down: cur.limit_down });
  }

  // 题材等级升降
  for (const g of cur.grades) {
    const prev = st.grades.get(g.code);
    if (primed && prev !== undefined && prev !== g.grade && Math.max(prev, g.grade) >= cfg.events.grade_min) {
      const dir = g.grade > prev ? "升" : "降";
      emit(`grade|${g.code}|${prev}>${g.grade}`, { kind: "grade", title: `题材等级${dir}档`, msg: `题材「${g.name}」等级 ${prev} 档 → ${g.grade} 档（${g.label}）`, theme: g.code });
    }
    st.grades.set(g.code, g.grade);
  }

  // 新题材：第一次进入涨停家数前几名
  const top = cur.top.filter((x) => x.limit_up >= cfg.vane.new_theme_min_limit_up).slice(0, cfg.vane.new_theme_top);
  const open = cur.hms.slice(0, 5) >= cfg.vane.new_theme_after;
  top.forEach((x, i) => {
    if (primed && open && !st.topSeen.has(x.code))
      emit(`new_theme|${x.code}`, { kind: "new_theme", title: "新题材", msg: `题材「${x.name}」进入涨停家数前 ${cfg.vane.new_theme_top}（第 ${i + 1}，涨停 ${x.limit_up} 只）`, theme: x.code });
    st.topSeen.add(x.code);
  });

  // 风向标个股涨停 / 跌停
  for (const v of cur.vane) {
    const prev = st.vane.get(v.code);
    if (primed && prev !== undefined && v.limit && v.limit !== prev) {
      const what = v.limit === "up" ? "涨停" : "跌停";
      emit(`vane_limit|${v.code}|${v.limit}`, { kind: "vane_limit", title: `风向标${what}`, msg: `风向标 ${v.name}（${v.theme}）到了${what}价`, code: v.code });
    }
    st.vane.set(v.code, v.limit);
  }

  st.primed = true;
  return out;
}

// ---------------------------------------------------------------- 落盘与读取

export const EVENTS_KEEP = 300;
export const eventsFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "watch-events", `${day}.jsonl`);

export function loadEvents(dataRoot: string, day: string): WatchEvent[] {
  try {
    return fs.readFileSync(eventsFile(dataRoot, day), "utf8").split("\n").filter(Boolean).flatMap((l) => {
      try { const e = JSON.parse(l) as WatchEvent; return e && typeof e.id === "string" && typeof e.msg === "string" ? [e] : []; } catch { return []; }
    });
  } catch { return []; }
}
export function appendEvents(dataRoot: string, day: string, events: readonly WatchEvent[]): void {
  if (!events.length) return;
  const file = eventsFile(dataRoot, day);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const seen = new Set(loadEvents(dataRoot, day).map((e) => e.id));
  const fresh = events.filter((e) => !e.personal && !seen.has(e.id));
  if (fresh.length) fs.appendFileSync(file, `${fresh.map((e) => JSON.stringify(e)).join("\n")}\n`, { mode: 0o600 });
}

/**
 * 持仓那一类：每人每天一份不外传文档，放当天的持仓事件和上一轮各只持仓的状态标签。
 * 读-改-写走 `docs.update`：几个进程同时为同一人算，同一条状态变化只记一次。
 */
export const PERSONAL_KIND = "watch-personal";
declareDocKind(PERSONAL_KIND, { dir: "shortline/watch-personal", sealed: true, maxBytes: 1024 * 1024 });

export interface PersonalDoc {
  /** 上一轮各只持仓的状态标签（去掉数字后的文字）；null = 今天还没记过 */
  tags: Record<string, string[]> | null;
  events: WatchEvent[];
}
const parsePersonal = (body: string | null): PersonalDoc => {
  if (body === null) return { tags: null, events: [] };
  try {
    const v = JSON.parse(body) as Partial<PersonalDoc>;
    const tags = v.tags && typeof v.tags === "object" ? v.tags : null;
    const events = Array.isArray(v.events) ? v.events.filter((e) => e && typeof e.id === "string" && typeof e.msg === "string") : [];
    return { tags, events };
  } catch { return { tags: null, events: [] }; }
};
const mergeEvents = (have: readonly WatchEvent[], events: readonly WatchEvent[]): WatchEvent[] => {
  const seen = new Set(have.map((e) => e.id));
  return [...have, ...events.filter((e) => !seen.has(e.id)).map((e) => ({ ...e, personal: true as const }))].slice(-EVENTS_KEEP);
};

/**
 * 原子地改当天那份：`fn` 同步，拿到现有内容，返回本轮新记的事件和新的状态标签（undefined = 不改标签）。
 * 返回实际新记下的事件。当天第一次写时顺手删掉别的日子的。
 */
export async function updatePersonal(dataRoot: string, day: string, fn: (cur: PersonalDoc) => { events: readonly WatchEvent[]; tags?: Record<string, string[]> }): Promise<WatchEvent[]> {
  const docs = userStore(dataRoot).docs;
  const { fresh, first } = await docs.update(PERSONAL_KIND, day, (body) => {
    const cur = parsePersonal(body);
    const out = fn(cur);
    const seen = new Set(cur.events.map((e) => e.id));
    const fresh = out.events.filter((e) => !seen.has(e.id));
    const next: PersonalDoc = { tags: out.tags ?? cur.tags, events: mergeEvents(cur.events, fresh) };
    const changed = fresh.length > 0 || (out.tags !== undefined && JSON.stringify(out.tags) !== JSON.stringify(cur.tags));
    return { body: changed ? JSON.stringify(next) : undefined, result: { fresh: fresh.map((e) => ({ ...e, personal: true as const })), first: body === null && changed } };
  });
  if (first) {
    for (const d of await docs.list(PERSONAL_KIND)) if (d.id !== day) await docs.remove(PERSONAL_KIND, d.id).catch(() => false);
  }
  return fresh;
}
export async function pushPersonalEvents(dataRoot: string, day: string, events: readonly WatchEvent[]): Promise<void> {
  if (!events.length) return;
  await updatePersonal(dataRoot, day, () => ({ events }));
}
export async function loadPersonalEvents(dataRoot: string, day: string): Promise<WatchEvent[]> {
  return parsePersonal((await userStore(dataRoot).docs.get(PERSONAL_KIND, day))?.body ?? null).events;
}

/** 盯盘轮询带回去的事件流：公共的 + 持仓的（使用者自己的文档），新的在前 */
export async function watchEvents(dataRoot: string, day: string, limit = 100): Promise<WatchEvent[]> {
  return [...loadEvents(dataRoot, day), ...(await loadPersonalEvents(dataRoot, day))]
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, limit);
}
/** 测试用（持仓那一类存在各自的数据目录里，测试清目录即可） */
export function resetWatchEvents(): void { /* 没有进程内状态 */ }
