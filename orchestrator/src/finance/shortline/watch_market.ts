/**
 * 盯盘个股异动:全市场判一次,再按人筛。
 *
 * - 判定只看行情(急拉、急跌、封板、开板):状态按共用数据根记一份(价格窗口、封板状态、冷却),
 *   同一只票一轮只判一次,不管多少人的名单里有它。判出的是「市场异动事件」:代码、名称、类型、幅度、现价、文案,
 *   不带名单标签、不带任何个人数据。当天最近 EVENTS_KEEP 条连同递增序号发布成共用快照 `watch/events`。
 * - 全站只由一方判:占位 `watch/detect`。没占上的进程只读快照;占着的一方空闲 HOLD_IDLE_MS 就归还。
 * - 判定方重启或换了一方:序号从快照接着编,冷却按已发布的事件恢复,不重复产出同一事件。
 * - 按人筛:事件 ∩ 他名单里的票 ∖ 他冷却里的,换上他的名单标签追加进他自己的 `watch-alerts`。
 *   每人一天一份游标文档(读到第几号、冷却表),原子读-改-写推进,推进成功的一方才追加:几个进程同时为他筛也只追加一次。
 * - 候选范围:正在盯盘的人这一轮各自取到的报价(公开名单 + 各自的持仓自选),不另外取数。
 * - 持仓成本、持仓状态变化不经过这里,仍按人算。
 */
import path from "node:path";

import { coordination, type Release } from "../../coordination.ts";
import { snapshots } from "../../snapshots.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import type { ServiceContext } from "../../service.ts";
import { COOLDOWN_MS, detect, newDetectState, type Alert, type AlertKind, type DetectState } from "./watch.ts";

export interface MarketEvent {
  /** 当天递增的序号(游标按它推进) */
  seq: number;
  /** 同一事件稳定:日期|代码|类型|毫秒时刻 */
  id: string;
  at: number; ts: string; code: string; name: string; kind: AlertKind;
  change_pct: number | null; price: number | null; pct: number | null; msg: string;
}
export interface MarketQuoteIn { name: string; price: number; pct: number | null; limit_up: number | null }

export const EVENTS_SNAPSHOT = "watch/events";
export const DETECT_HOLD = "watch/detect";
export const EVENTS_KEEP = 2000;
/** 同一只票距上次判定不到这么久就不再判(几个人同一轮都取到它时只判一次);和单人轮询的间隔(3 秒留 0.5 秒余量)一致 */
export const FEED_GAP_MS = 2_500;
export const HOLD_IDLE_MS = 30_000;
const HOLD_RETRY_MS = 3_000;

/** 每人一天一份:读到第几号、冷却表;过天删掉 */
export const CURSOR_KIND = "watch-alert-cursor";
declareDocKind(CURSOR_KIND, { dir: "shortline/alert-cursor", sealed: true });

// ---------------------------------------------------------------- 共用数据根

let rootResolver: ((ctx: ServiceContext) => string) | null = null;
/** 共用数据根的取法(网站版设成共用目录);不设 = 数据目录本身 */
export function setWatchSharedRoot(fn: ((ctx: ServiceContext) => string) | null): void { rootResolver = fn; }
export const watchSharedRoot = (ctx: ServiceContext, override?: string): string => override ?? rootResolver?.(ctx) ?? ctx.dataRoot;

// ---------------------------------------------------------------- 判定(占着的一方)

interface Market {
  day: string; detect: DetectState; fedAt: Map<string, number>;
  seq: number; events: MarketEvent[];
  publishing: Promise<void>;
}
/** 判定位:按共用数据根一份,换日不换 */
interface Hold { release: Release | null; acquiring: Promise<boolean> | null; triedAt: number; idle: ReturnType<typeof setTimeout> | null }
const markets = new Map<string, Market>();
const holds = new Map<string, Hold>();
let detectRuns = 0;
/** 测试用:本进程跑了几次单票判定 */
export const detectRunCount = (): number => detectRuns;

const keyOf = (shared: string) => path.resolve(shared);

function marketFor(shared: string, day: string): Market {
  const key = keyOf(shared);
  let mk = markets.get(key);
  if (!mk || mk.day !== day) {
    const det = newDetectState(); det.day = day;
    mk = { day, detect: det, fedAt: new Map(), seq: 0, events: [], publishing: Promise.resolve() };
    markets.set(key, mk);
  }
  return mk;
}

interface Window { day: string; seq: number; events: MarketEvent[] }
const parsed = new Map<string, { stamp: string; win: Window }>();
/** 快照里的当天事件(本进程按指纹只解析一次);不是这天的当空 */
export async function readEventWindow(shared: string, day: string): Promise<Window> {
  const empty = { day, seq: 0, events: [] };
  const snap = snapshots(shared);
  snap.track(EVENTS_SNAPSHOT);
  const stamp = snap.stamp(EVENTS_SNAPSHOT);
  if (!stamp) return empty;
  const key = keyOf(shared);
  let hit = parsed.get(key);
  if (!hit || hit.stamp !== stamp) {
    const got = await snap.read(EVENTS_SNAPSHOT).catch(() => null);
    if (!got) return empty;
    let win: Window = { day: "", seq: 0, events: [] };
    try {
      const raw = JSON.parse(got.body) as Window;
      if (raw && typeof raw.day === "string" && typeof raw.seq === "number" && Array.isArray(raw.events)) win = raw;
    } catch { /* 坏快照当空 */ }
    hit = { stamp: got.stamp, win };
    parsed.set(key, hit);
  }
  return hit.win.day === day ? hit.win : empty;
}

/** 从快照接上:序号接着编,已发布事件的冷却恢复(时刻在 nowMs 之后的不算) */
function adopt(mk: Market, win: Window, nowMs: number, fresh: boolean): void {
  if (fresh) { const det = newDetectState(); det.day = mk.day; mk.detect = det; mk.fedAt.clear(); }
  mk.seq = Math.max(mk.seq, win.seq);
  const known = new Set(mk.events.map((e) => e.seq));
  mk.events = [...mk.events, ...win.events.filter((e) => !known.has(e.seq))].sort((a, b) => a.seq - b.seq).slice(-EVENTS_KEEP);
  for (const e of win.events) {
    if (e.at > nowMs) continue;
    const k = `${e.code}|${e.kind}`;
    if ((mk.detect.cooldown.get(k) ?? -Infinity) < e.at) mk.detect.cooldown.set(k, e.at);
  }
}

function holdOf(key: string): Hold {
  let h = holds.get(key);
  if (!h) { h = { release: null, acquiring: null, triedAt: 0, idle: null }; holds.set(key, h); }
  return h;
}

function armIdle(h: Hold): void {
  if (h.idle) clearTimeout(h.idle);
  h.idle = setTimeout(() => {
    h.idle = null;
    const r = h.release; h.release = null;
    void r?.().catch(() => {});
  }, HOLD_IDLE_MS);
  h.idle.unref?.();
}

/** 占上判定位(已占着就续上空闲计时);占不上返回 false。接手时快照和本进程记的对不上(别处判过),判定状态从头攒 */
async function acquire(shared: string, day: string, nowMs: number): Promise<boolean> {
  const h = holdOf(keyOf(shared));
  if (h.release) { armIdle(h); return true; }
  if (h.acquiring) return h.acquiring;
  if (Date.now() - h.triedAt < HOLD_RETRY_MS) return false;
  h.triedAt = Date.now();
  h.acquiring = (async () => {
    const r = await coordination(shared).tryHold(DETECT_HOLD).catch(() => null);
    if (!r) return false;
    const win = await readEventWindow(shared, day);
    // 等的时候状态被清掉了(测试里的重启):占到的还回去
    if (holds.get(keyOf(shared)) !== h) { await r().catch(() => {}); return false; }
    const mk = marketFor(shared, day);
    adopt(mk, win, nowMs, win.seq !== mk.seq);
    h.release = r;
    armIdle(h);
    return true;
  })().finally(() => { h.acquiring = null; });
  return h.acquiring;
}

export interface FeedResult { held: boolean; before: number; events: MarketEvent[]; error?: string }

/**
 * 把这一轮取到的报价交给共用判定。占着判定位才判:每只票距上次判定不到 FEED_GAP_MS 的跳过,
 * 新事件编号、发布快照。`before` 是这一轮判定前的最新序号(给新游标定起点)。
 */
export async function feedMarket(shared: string, day: string, nowMs: number, ts: string, quotes: Iterable<[string, MarketQuoteIn]>): Promise<FeedResult> {
  if (!(await acquire(shared, day, nowMs))) {
    const win = await readEventWindow(shared, day);
    return { held: false, before: win.seq, events: win.events };
  }
  const mk = marketFor(shared, day);
  const before = mk.seq;
  const fresh: MarketEvent[] = [];
  for (const [code, q] of quotes) {
    const last = mk.fedAt.get(code);
    if (last !== undefined && nowMs - last >= 0 && nowMs - last < FEED_GAP_MS) continue;
    mk.fedAt.set(code, nowMs);
    detectRuns++;
    for (const a of detect(mk.detect, code, q, nowMs, ts, [])) {
      const seq = ++mk.seq;
      fresh.push({ seq, id: `${day}|${code}|${a.kind}|${nowMs}`, at: nowMs, ts: a.ts, code, name: a.name, kind: a.kind, change_pct: a.change_pct, price: a.price, pct: a.pct, msg: a.msg });
    }
  }
  let error: string | undefined;
  if (fresh.length) {
    mk.events = [...mk.events, ...fresh].slice(-EVENTS_KEEP);
    // 发布排队:后发的一定带着先判出的,快照不会倒退
    const run = mk.publishing.then(() => snapshots(shared).publish(EVENTS_SNAPSHOT, JSON.stringify({ day: mk.day, seq: mk.seq, events: mk.events } satisfies Window)).then(() => {}));
    mk.publishing = run.catch(() => {});
    try { await run; } catch { error = "共用异动没发布上(检查数据目录的权限或磁盘空间),本进程照常显示"; }
  }
  return { held: true, before, events: mk.events, ...(error ? { error } : {}) };
}

/** 竞价、午休、收盘后:清掉本进程记的价格窗口;`keepLimit` 为假时连封板状态一起清 */
export function idleMarket(shared: string, day: string, keepLimit: boolean): void {
  const mk = markets.get(keyOf(shared));
  if (!mk || mk.day !== day) return;
  mk.detect.frames.clear(); mk.detect.lo.clear(); mk.detect.hi.clear(); mk.fedAt.clear();
  if (!keepLimit) mk.detect.limit.clear();
}

/** 测试用:清掉进程里的判定状态并归还判定位 */
export function resetMarketState(): void {
  for (const h of holds.values()) {
    if (h.idle) clearTimeout(h.idle);
    const r = h.release; h.release = null;
    void r?.().catch(() => {});
  }
  holds.clear(); markets.clear(); parsed.clear(); detectRuns = 0;
}

// ---------------------------------------------------------------- 按人筛

interface Cursor { seq: number; cooldown: Record<string, number> }
const parseCursor = (body: string | null): Cursor | null => {
  if (body === null) return null;
  try {
    const c = JSON.parse(body) as Cursor;
    if (c && typeof c.seq === "number" && c.cooldown && typeof c.cooldown === "object") return c;
  } catch { /* 坏文档当没有 */ }
  return null;
};

export interface Delivery { alerts: Alert[]; prev: number; next: number; created: boolean }

/**
 * 这个使用者的新异动:序号在他游标之后、代码在他名单里(`tags` 是代码 → 名单标签)、过了他的冷却的事件。
 * 游标推进和冷却登记在同一次原子读-改-写里,推进成功的一方拿到这几条去追加。
 * 还没有游标(今天第一次)时从 `start` 起算:打开之前已有的不补播。
 */
export async function deliverToUser(dataRoot: string, day: string, events: readonly MarketEvent[], start: number, tags: ReadonlyMap<string, readonly string[]>, nowMs: number): Promise<Delivery> {
  const store = userStore(dataRoot);
  const out = await store.docs.update(CURSOR_KIND, day, (body) => {
    const cur = parseCursor(body);
    const created = cur === null;
    const c: Cursor = cur ?? { seq: start, cooldown: {} };
    const prev = c.seq;
    const alerts: Alert[] = [];
    let next = prev, touched = created;
    for (const e of events) {
      if (e.seq <= prev) continue;
      next = Math.max(next, e.seq);
      const sources = tags.get(e.code);
      if (!sources) continue;
      const k = `${e.code}|${e.kind}`;
      const was = c.cooldown[k];
      if (was !== undefined && e.at - was >= 0 && e.at - was < COOLDOWN_MS) continue;
      c.cooldown[k] = e.at;
      alerts.push({ ts: e.ts, code: e.code, name: e.name, kind: e.kind, change_pct: e.change_pct, price: e.price, pct: e.pct, msg: e.msg, sources: [...sources] });
    }
    if (next !== prev) touched = true;
    if (!touched) return { result: { alerts, prev, next, created } };
    for (const [k, at] of Object.entries(c.cooldown)) if (nowMs - at >= COOLDOWN_MS) delete c.cooldown[k];
    c.seq = next;
    return { body: JSON.stringify(c), result: { alerts, prev, next, created } };
  });
  if (out.created) {
    // 过天清:只留今天这一份
    try { for (const d of await store.docs.list(CURSOR_KIND)) if (d.id < day) await store.docs.remove(CURSOR_KIND, d.id); } catch { /* 下次再清 */ }
  }
  return out;
}
