/**
 * 盯盘 · 语音播报其余规则的事件源。和个股异动（watch.ts 的急拉 / 急跌 / 封板 / 开板）并列，接在同一条盯盘轮询的返回里（`events` 字段）。
 *
 * | 类型 kind | 什么时候记一条 |
 * |---|---|
 * | vane_limit | 风向标个股（昨日 / 今日最强题材里有地位的票）此刻到了涨停价或跌停价 |
 * | market | 指数在窗口内（默认 3 分钟）涨跌超过阈值（上证 0.2%、深成 0.3%、创业板和北证 50 0.5%、科创 50 0.6%，见 INDEX_MOVE_SCALE）；全市场涨停 / 跌停家数（不含 ST）在窗口内增加超过阈值（默认 10 / 5 家） |
 * | grade | 题材升到或掉出 grade_min 档以上（默认 4 档强势、5 档主线）：当天第一次升到某一档马上记；掉档、或回到今天到过的档，
 *           要稳住 2 分钟才记，同一题材同一方向半小时内只记一次（2026-12-25：原来每次升降都记，一天五百多条里九成是 1↔2、2↔3 档来回跳）；
 *           同一轮里几个题材一起升（降）到同一档的并成一条，写合起来几只涨停股；算等级的依据（连板梯队、前几日的记录）换了一份时只重记状态 |
 * | new_theme | 题材在盘中第一次进入涨停家数前几名（默认前 5、至少 3 只涨停；09:35 之前已经在前几名的不记） |
 * | position | 持仓的状态标签有了新的一条（只存在使用者自己的数据里，不进 AI、不进回放、不进共用快照） |
 *
 * 文案由程序拼，写的是已经发生的事；每条带去重键 id，同一件事在冷却时间内（默认 5 分钟）不重复记。
 * 公共事件落盘在 `<数据根>/shortline/watch-events/<日期>.jsonl`；持仓事件和上一轮的持仓状态标签存在使用者自己的
 * 不外传文档 `watch-personal` 里（按天一份，默认实现在 `<数据根>/shortline/watch-personal/<日期>.json`，过了当天即清）。
 * 第一轮只记下当时的状态、不出事件（程序刚启动时看到的「已经涨停」不是此刻发生的）；当天中途重启的，接着重启前记到的往下判
 * （`<数据根>/shortline/watch-event-state.json`）。
 */
import fs from "node:fs";
import path from "node:path";

import { declareDocKind, userStore } from "../../user_store.ts";

import { writePrivateJson } from "./monitor_state.ts";
import type { LimitState } from "./theme_calc.ts";
import type { WatchConfig } from "./watch_config.ts";

/**
 * 各指数平常的波动差得远，「急」的线按指数分开：阈值 = index_move_pct（默认 0.4%）× 这里的倍数，没列的按 1 倍。
 * 原来一律 0.4%：2026-12-17 到 12-24 六个交易日科创 50 报了 59 次、北证 50 28 次，上证一次没有 —— 最该听见的反而听不见。
 * 按 12-22 到 12-25 的 1 分钟行情核过：上证 3 分钟动 0.2%、深成 0.3%、创业板 0.5% 一天都在 0–2 次，科创 50 动 0.6% 一天 0–5 次。
 */
export const INDEX_MOVE_SCALE: Readonly<Record<string, number>> = { sh000001: 0.5, sz399001: 0.75, sz399006: 1.25, sh000688: 1.5, bj899050: 1.25 };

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
  /** 不含 ST */
  limit_up: number | null; limit_down: number | null;
  /** 这两个家数是哪一刻的、出自哪；不给按这一轮的时刻算。出处换了重新起算：两种数法差几只，不是盘面突变 */
  limit_at?: number; limit_from?: string;
  grades: { code: string; name: string; grade: number; label: string; /** 此刻涨停几只（并成一条时按它排先后） */ limit_up?: number }[];
  /**
   * 等级是按哪一份连板梯队和前几日记录算的。刚启动时梯队还没取到（最高板不知道，谁都到不了强势）、上一交易日的记录后来才补上，
   * 档位会跟着一起变，那不是盘面变了：这一项和上一轮不一样时只重记状态，不出事件。
   */
  grade_basis?: string;
  /** 这几个题材此刻合起来有几只涨停股（同一只算一次）；数不出来是 null */
  limitUpsOf?: (codes: readonly string[]) => number | null;
  /** 涨停家数从多到少的题材（已经按规则排好） */
  top: { code: string; name: string; limit_up: number }[];
  vane: { code: string; name: string; theme: string; limit: LimitState }[];
}

/**
 * 一个题材的等级记录。told = 已经记出去的那一档（没到 grade_min 的一律算 0）：使用者听到、看到的就是它，
 * 此刻的档位和它不一样、又还没稳住时不动它，回来了就当没发生过。
 */
export interface GradeTrack {
  told: number; told_label: string;
  /** 今天到过的最高档 */
  peak: number;
  /** 从哪一刻起一直在 told 的同一侧（高于或低于）；和 told 一样时是 null */
  since: number | null; dir: 1 | -1;
  up_at: number; down_at: number;
}
/** 掉档、回到今天到过的档：要连续这么久都在那一侧才记 */
export const GRADE_HOLD_MS = 120_000;
/** 同一题材同一方向两次记录至少隔这么久（当天第一次升到某一档不受限） */
export const GRADE_GAP_MS = 30 * 60_000;

export interface EventState {
  primed: boolean;
  index: Map<string, { t: number; price: number }[]>;
  limits: { t: number; up: number; down: number }[]; limitFrom?: string;
  grades: Map<string, GradeTrack>;
  /** 上一轮的 grade_basis；还没有过一轮时是 null */
  gradeBasis: string | null;
  topSeen: Set<string>;
  vane: Map<string, LimitState>;
  cooldown: Map<string, number>;
}
export const newEventState = (): EventState => ({ primed: false, index: new Map(), limits: [], grades: new Map(), gradeBasis: null, topSeen: new Set(), vane: new Map(), cooldown: new Map() });

const signed = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
/** 几分钟内：往上取整。照实写「169 秒内急拉」，看着、念着都别扭 */
const mins = (sec: number) => `${Math.max(1, Math.ceil(sec / 60))} 分钟`;

interface GradeMove { code: string; name: string; grade: number; label: string; limit_up: number; /** 第一次升到 / 回到今天到过的档 / 降了还在 grade_min 以上 / 掉出去 */ how: "up" | "back" | "down" | "out"; from: string | null }
/** 一条里最多点几个题材的名 */
const GRADE_NAMES = 3;
/**
 * 同一轮、同一种变化的题材写成一条。一小撮涨停股常常同时挂在十来个题材下面（2026-12-25 全市场 20 只涨停，数据安全、信创、华为鲲鹏等
 * 7 个题材在同一秒升到强势），一个题材一条就是十来条说同一件事：点涨停最多的三个名，写一共几个、合起来几只涨停股。
 */
function gradeText(list: readonly GradeMove[], limitUps: number | null): string {
  const x = list[0]!, now = `${x.label}（${x.grade} 档）`;
  if (list.length === 1) {
    const it = `题材「${x.name}」`;
    if (x.how === "up") return x.from ? `${it}从${x.from}升到${now}` : `${it}升到${now}`;
    if (x.how === "back") return `${it}重回${now}`;
    return x.how === "down" ? `${it}从${x.from}降到${now}` : `${it}掉出${x.from}，现在 ${x.grade} 档（${x.label}）`;
  }
  const who = `${list.slice(0, GRADE_NAMES).map((g) => `「${g.name}」`).join("")}${list.length > GRADE_NAMES ? "等" : ""} ${list.length} 个题材`;
  if (x.how === "down") return `${who}从${x.from}降到${now}`;
  if (x.how === "out") return `${who}掉出${x.from}`;
  return `${who}${x.how === "up" ? "升到" : "重回"}${now}${limitUps ? `，合起来 ${limitUps} 只涨停股` : ""}`;
}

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
      if (Math.abs(move) >= cfg.events.index_move_pct * (INDEX_MOVE_SCALE[ix.symbol] ?? 1)) {
        const dir = move > 0 ? "急拉" : "急跌";
        emit(`market|index|${ix.symbol}|${dir}`, { kind: "market", title: `${ix.name}${dir}`, msg: `${ix.name} ${mins(Math.round((cur.t - base.t) / 1000))}内${dir} ${signed(move)}`, code: ix.symbol });
      }
    }
    frames.push({ t: cur.t, price: ix.price });
    st.index.set(ix.symbol, frames);
  }

  // 涨跌停家数突变
  if (cur.limit_up !== null && cur.limit_down !== null) {
    const lw = cfg.events.limit_window_sec * 1000, lt = cur.limit_at ?? cur.t;
    if (st.limitFrom !== cur.limit_from) { st.limits = []; st.limitFrom = cur.limit_from; }
    st.limits = st.limits.filter((f) => lt - f.t <= lw);
    const base = st.limits[0];
    if (primed && base && lt > base.t) {
      const span = mins(Math.round((lt - base.t) / 1000));
      if (cur.limit_up - base.up >= cfg.events.limit_up_jump) emit("market|limit_up", { kind: "market", title: "涨停家数增加", msg: `涨停家数 ${span}内增加 ${cur.limit_up - base.up} 家，现在 ${cur.limit_up} 家` });
      if (cur.limit_down - base.down >= cfg.events.limit_down_jump) emit("market|limit_down", { kind: "market", title: "跌停家数增加", msg: `跌停家数 ${span}内增加 ${cur.limit_down - base.down} 家，现在 ${cur.limit_down} 家` });
    }
    if (lt > (st.limits.at(-1)?.t ?? 0)) st.limits.push({ t: lt, up: cur.limit_up, down: cur.limit_down });
  }

  // 题材升到 / 掉出 grade_min 档以上。不走 emit 的冷却：自己按「稳住多久、隔多久」限次，漏记一条会让已经记出去的档位和实际对不上
  const band = (grade: number) => (grade >= cfg.events.grade_min ? grade : 0);
  const basis = cur.grade_basis ?? "";
  const rebased = st.gradeBasis !== null && st.gradeBasis !== basis;
  st.gradeBasis = basis;
  const moves = new Map<string, GradeMove[]>();
  for (const g of cur.grades) {
    const b = band(g.grade);
    const tr = st.grades.get(g.code);
    // 第一次见到这个题材（程序刚启动、或它刚进名单）、算等级的依据换了一份：只记状态
    if (!tr) { st.grades.set(g.code, { told: b, told_label: g.label, peak: b, since: null, dir: 1, up_at: -Infinity, down_at: -Infinity }); continue; }
    if (rebased) { tr.told = b; tr.told_label = g.label; tr.peak = Math.max(tr.peak, b); tr.since = null; continue; }
    if (b === tr.told) { tr.since = null; tr.told_label = g.label; continue; }
    const dir = b > tr.told ? 1 : -1;
    const first = b > tr.peak;
    if (!first) {
      if (tr.since === null || tr.dir !== dir) { tr.since = cur.t; tr.dir = dir; }
      if (cur.t - tr.since < GRADE_HOLD_MS || cur.t - (dir > 0 ? tr.up_at : tr.down_at) < GRADE_GAP_MS) continue;
    }
    const how: GradeMove["how"] = dir > 0 ? (first ? "up" : "back") : b ? "down" : "out";
    // 升的按到了哪一档归到一起；降的还要看原来在哪一档
    const key = `${how}|${b}|${dir > 0 ? "" : tr.told_label}`;
    moves.set(key, [...(moves.get(key) ?? []), { code: g.code, name: g.name, grade: g.grade, label: g.label, limit_up: g.limit_up ?? 0, how, from: tr.told ? tr.told_label : null }]);
    if (dir > 0) tr.up_at = cur.t; else tr.down_at = cur.t;
    tr.told = b; tr.told_label = g.label; tr.peak = Math.max(tr.peak, b); tr.since = null;
  }
  for (const list of moves.values()) {
    list.sort((x, y) => y.limit_up - x.limit_up || x.code.localeCompare(y.code));
    const up = list[0]!.how === "up" || list[0]!.how === "back";
    const more = list.length > 1 ? `+${list.length - 1}` : "";
    out.push({
      // 带上到了哪一档：一分钟里先到强势、再到主线是两件事，编号一样后一条会被当成重复丢掉
      id: `grade|${list[0]!.code}${more}|${up ? "up" : "down"}${list[0]!.grade}|${cur.hms.slice(0, 5)}`, ts: cur.hms, at, kind: "grade", title: `题材等级${up ? "升" : "降"}档`,
      msg: gradeText(list, up && list.length > 1 ? cur.limitUpsOf?.(list.map((x) => x.code)) ?? null : null), theme: list[0]!.code,
    });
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

/**
 * 判定时记着的东西（谁进过前几名、各题材到过几档、风向标停在哪、什么时候报过什么）存一份，只留最近一天。
 * 后台重启、更新以后接着用：不存的话，重启一次就把同一个题材再报一遍「新题材」「升到主线」，重启那会儿发生的又漏掉。
 */
export const eventStateFile = (dataRoot: string) => path.join(dataRoot, "shortline", "watch-event-state.json");
const kept = new WeakMap<EventState, string>();
export function saveEventState(dataRoot: string, day: string, st: EventState): void {
  const saved = { day, basis: st.gradeBasis, top: [...st.topSeen], vane: [...st.vane], cooldown: [...st.cooldown],
    grades: [...st.grades].map(([code, g]) => [code, g.told, g.told_label, g.peak, g.up_at, g.down_at]) };   // -Infinity 写出来是 null
  const text = JSON.stringify(saved);
  if (kept.get(st) === text) return;
  writePrivateJson(eventStateFile(dataRoot), saved);
  kept.set(st, text);
}
export function loadEventState(dataRoot: string, day: string): EventState {
  const st = newEventState();
  try {
    const v = JSON.parse(fs.readFileSync(eventStateFile(dataRoot), "utf8"));
    if (v.day !== day) return st;
    const grades = (v.grades as [string, number, string, number, number | null, number | null][]).map(([code, told, told_label, peak, up, down]) =>
      [code, { told, told_label, peak, since: null, dir: 1, up_at: up ?? -Infinity, down_at: down ?? -Infinity }] as [string, GradeTrack]);
    return { ...st, primed: true, gradeBasis: v.basis, topSeen: new Set(v.top), vane: new Map(v.vane), cooldown: new Map(v.cooldown), grades: new Map(grades) };
  } catch { return st; }   // 没有这一份、读不懂：重新认一遍现状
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
 * 先不加锁读一遍：按读到的内容没有要记的就到此为止，不开事务、不写（盯盘每次轮询都会来问一次，绝大多数没变）；
 * 有要记的再进读-改-写，在锁里按最新内容重算一遍，所以 `fn` 可能被调多次。
 */
export async function updatePersonal(dataRoot: string, day: string, fn: (cur: PersonalDoc) => { events: readonly WatchEvent[]; tags?: Record<string, string[]> }): Promise<WatchEvent[]> {
  const docs = userStore(dataRoot).docs;
  const step = (body: string | null) => {
    const cur = parsePersonal(body);
    const out = fn(cur);
    const seen = new Set(cur.events.map((e) => e.id));
    const fresh = out.events.filter((e) => !seen.has(e.id));
    const next: PersonalDoc = { tags: out.tags ?? cur.tags, events: mergeEvents(cur.events, fresh) };
    const changed = fresh.length > 0 || (out.tags !== undefined && JSON.stringify(out.tags) !== JSON.stringify(cur.tags));
    return { body: changed ? JSON.stringify(next) : undefined, result: { fresh: fresh.map((e) => ({ ...e, personal: true as const })), first: body === null && changed } };
  };
  if (step((await docs.get(PERSONAL_KIND, day))?.body ?? null).body === undefined) return [];
  const { fresh, first } = await docs.update(PERSONAL_KIND, day, step);
  if (first) {
    const past = (await docs.list(PERSONAL_KIND)).filter((d) => d.id !== day).map((d) => d.id);
    if (past.length) await docs.removeMany(PERSONAL_KIND, past).catch(() => 0);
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
