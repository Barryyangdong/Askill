import type {
  PersonalWatchBar, PersonalWatchDay, PersonalWatchEvent, PersonalWatchPlan, PersonalWatchSnapshot, PersonalWatchStock, PersonalWatchSummary, PersonalWatchView,
} from "../../../../../../orchestrator/src/finance/contract/personal_watch.ts";
export type {
  PersonalWatchDay as Day, PersonalWatchPlan as Plan, PersonalWatchSnapshot as Snapshot, PersonalWatchStock as Stock,
  PersonalWatchAction as Action, PersonalWatchView as View, PersonalWatchMembers as Members, PersonalWatchCatalog as Catalog,
  PersonalWatchProbe as Probe, PersonalWatchSummary as Summary, PersonalWatchBar as Bar, PersonalWatchNames as Names,
} from "../../../../../../orchestrator/src/finance/contract/personal_watch.ts";
import { queryKeys } from "../../lib/query/keys.ts";

export interface PickedStock { code: string; name: string }
/** 新建 / 调整时的草稿。复盘的「原名单验证」带着 name、stocks、origin 过来（路由 state 里的 watchDraft） */
export interface Draft { from?: PersonalWatchPlan; replace?: boolean; stocks: PickedStock[]; name?: string; origin?: string }

/** 这份草稿现在能不能打开来填。条数开满时只有「调整」能打开；带着名单过来要新建的先放着，等停掉一条再接着填 */
export const draftOpens = (draft: Draft | null, view: Pick<PersonalWatchView, "plans" | "max_plans"> | undefined): boolean =>
  !!draft && (!!draft.replace || !view || view.plans.length < view.max_plans);

export const personalPath = "/watch/personal";
export const endpoint = "/view/personal_watch";
/** 整页那份的查询键前缀；保存、停止后让这一前缀下的都重新取 */
export const baseKey = () => queryKeys.own.any("personal-watch");
/** 今天各条规则的摘要（盯盘页上的那一条、全站提醒共用一份） */
export const briefKey = (day?: string) => queryKeys.own.any("personal-watch", "brief", day ?? "live");

export type Verdict = "met" | "unmet" | "unknown" | "waiting";
export const verdictOf = (s: Pick<PersonalWatchSnapshot, "met"> | null | undefined): Verdict => !s ? "waiting" : s.met === null ? "unknown" : s.met ? "met" : "unmet";
export const VERDICT_TEXT: Record<Verdict, string> = { met: "已满足", unmet: "未满足", unknown: "读数不全", waiting: "等行情" };
const CLOSE_TEXT: Record<Verdict, string> = { met: "收盘满足", unmet: "收盘未满足", unknown: "收盘读数不全", waiting: "等行情" };
/** 状态的叫法：收盘核对过的说「收盘满足 / 收盘未满足」，其余说「已满足 / 未满足 / 读数不全 / 等行情」 */
export const statusText = (s: Pick<PersonalWatchSnapshot, "met"> | null | undefined, closed = false) => (closed ? CLOSE_TEXT : VERDICT_TEXT)[verdictOf(s)];

/** 名单里的票怎样才算数（和后台 personal_watch_readings.ts 的 BAR_TEXT 同一套说法） */
export const BARS: readonly PersonalWatchBar[] = ["up", "pct3", "pct5", "sealed"];
export const BAR_TEXT: Record<PersonalWatchBar, string> = { up: "高于昨收", pct3: "涨 3% 以上", pct5: "涨 5% 以上", sealed: "涨停" };
const BAR_SPEECH: Record<PersonalWatchBar, string> = { up: "高于昨收", pct3: "涨超百分之三", pct5: "涨超百分之五", sealed: "涨停" };
export const barOf = (p: { bar?: PersonalWatchBar } | null | undefined): PersonalWatchBar => p?.bar ?? "up";
/** 换一档时名单只数的起步值：越严的档要的只数越少 */
export const defaultMinUp = (bar: PersonalWatchBar, total: number) => Math.max(1, bar === "up" ? Math.ceil(total / 2) : bar === "pct3" ? Math.ceil(total / 3) : 1);

/** 一句话说清这条规则在盯什么 */
export const ruleText = (p: Pick<PersonalWatchPlan, "theme_name" | "min_sealed" | "min_up" | "codes" | "bar">) =>
  `${p.theme_name}涨停达到 ${p.min_sealed} 家，同时名单里至少 ${p.min_up} / ${p.codes.length} 只${BAR_TEXT[barOf(p)]}`;

export function observedPlans(view: PersonalWatchView) {
  const rows: { plan: PersonalWatchPlan; record?: PersonalWatchDay }[] = [...view.records].map(record => ({ plan: record.plan, record }));
  if (view.date !== view.today) return rows;
  const current = view.plans.map(plan => ({ plan, record: view.records.find(r => r.plan.id === plan.id) }));
  return [...current, ...rows.filter(r => !view.plans.some(p => p.id === r.plan.id))];
}

/**
 * 这条规则现在该摆哪一份读数：今天还开着的用页面现算的（刚保存、午休、收盘后都有）；
 * 收盘核对过的、往日的、已停掉的用留存下来的。
 */
export function headline(view: PersonalWatchView, plan: PersonalWatchPlan, record?: PersonalWatchDay): { snap: PersonalWatchSnapshot | null; kind: "live" | "close" | "last" | "none" } {
  if (record?.close) return { snap: record.close, kind: "close" };
  const live = view.date === view.today ? view.live?.[plan.id] : undefined;
  if (live && !plan.stopped_at) return { snap: live, kind: "live" };
  return record ? { snap: record.latest, kind: "last" } : { snap: null, kind: "none" };
}

/**
 * 规则列表里每条的状态怎么写。看今天时已经停掉的那条不再更新：还没到收盘的写「已停止」，不摆停之前那份读数的结论
 * （看着像还在盯）；收盘核对过的结论是定下来的，照写，另注一句「已停止」。
 */
export function railStatus(view: PersonalWatchView, plan: PersonalWatchPlan, record?: PersonalWatchDay): { text: string; tone: Verdict | "off"; note: string | null } {
  const h = headline(view, plan, record);
  const off = view.date === view.today && !view.plans.some(p => p.id === plan.id);
  if (off && h.kind !== "close") return { text: "已停止", tone: "off", note: null };
  return { text: statusText(h.snap, h.kind === "close"), tone: verdictOf(h.snap), note: off ? "已停止" : null };
}

/** 首次满足之后的一次变化怎么说：页面的经过、别处那一条用同一套词 */
export const changeText = (met: boolean, firstLost: boolean) => met ? "再次满足" : firstLost ? "不再满足" : "又不满足";
export interface StoryPoint { at: string; label: string; tone: Verdict; snap: PersonalWatchSnapshot }
/** 这一天的经过，按时间排：竞价结果（那天核对到了才有）、首次满足、之后的每次反复（最多留最近 10 次）、收盘结果 */
export function dayStory(day: PersonalWatchDay): StoryPoint[] {
  const points = new Map<string, StoryPoint>();
  const add = (label: string, snap?: PersonalWatchSnapshot | null) => { if (snap) points.set(snap.at, { at: snap.at, label, tone: verdictOf(snap), snap }); };
  for (const point of day.transitions ?? []) add(changeText(point.met === true, false), point);
  add("首次满足", day.first);
  add(changeText(false, true), day.lost);
  if (day.close) add(day.close.met === null ? "收盘读数不全" : day.close.met ? "收盘满足" : "收盘未满足", day.close);
  // 竞价时就满足的那一刻同时是「首次满足」：写成竞价的说法
  if (day.auction) add(day.auction.met === null ? "竞价读数不全" : day.auction.met ? "竞价就满足" : "竞价未满足", day.auction);
  return [...points.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * 和首次满足那一刻比，哪里变了：两个数各从几到几、名单里哪几只掉了队或跟了上来。
 * 只比同一份成分、两边读数都齐的两个时刻；缺报的不推算，回 null。
 */
export function sinceFirst(first: PersonalWatchSnapshot | null | undefined, point: PersonalWatchSnapshot, plan: Pick<PersonalWatchPlan, "codes" | "bar">): string | null {
  if (!first || Date.parse(point.at) <= Date.parse(first.at) || !first.universe_date || first.universe_date !== point.universe_date || first.theme_total !== point.theme_total) return null;
  const whole = (s: PersonalWatchSnapshot) => s.theme_total !== null && s.theme_valid === s.theme_total && s.sealed !== null && s.up !== null
    && s.stocks.length === plan.codes.length && s.stocks.every(x => x.up !== null);
  if (!whole(first) || !whole(point)) return null;
  const bar = BAR_TEXT[barOf(plan)];
  const was = new Map(first.stocks.map(x => [x.code, x.up]));
  const moved = (up: boolean) => {
    const rows = point.stocks.filter(x => x.up === up && was.get(x.code) === !up);
    return rows.length ? rows.slice(0, 3).map(x => x.name || x.code).join("、") + (rows.length > 3 ? ` 等 ${rows.length} 只` : "") + (up ? `也${bar}了` : `不再${bar}`) : "";
  };
  const num = (from: number, to: number, unit: string) => from === to ? `仍是 ${to} ${unit}` : ` ${from} → ${to} ${unit}`;
  const who = [moved(false), moved(true)].filter(Boolean).join("；");
  return `题材涨停${num(first.sealed!, point.sealed!, "家")}，名单里${bar}的${num(first.up!, point.up!, "只")}。${who ? who + "。" : ""}`;
}
/** 首次满足维持了多久（只算交易时段），说成几分钟、几小时几分 */
export function spanText(seconds: number | null | undefined): string {
  if (seconds == null || !(seconds >= 0)) return "";
  const m = Math.round(seconds / 60);
  return m < 1 ? "不到 1 分钟" : m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分` : ""}`;
}

/**
 * 一份现算的读数是竞价哪个阶段的（按扫描时刻的北京时间 HH:MM）：
 * matching = 09:15–09:25 撮合前，价是虚拟匹配价，随时会变；fixed = 09:25–09:30，竞价结果已出、还没开盘。其余时候是 null。
 */
export function auctionStage(hm: string | null | undefined): "matching" | "fixed" | null {
  if (!hm) return null;
  return hm >= "09:15" && hm < "09:25" ? "matching" : hm >= "09:25" && hm < "09:30" ? "fixed" : null;
}

export const pctOf = (s: Pick<PersonalWatchStock, "price" | "last_close">): number | null =>
  s.price !== null && s.last_close !== null && s.last_close > 0 ? (s.price / s.last_close - 1) * 100 : null;
export const pctText = (n: number | null) => n === null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
/** hit = 没涨停、但达到了这条规则要的涨幅（只在选了涨 3% / 5% 以上时出现） */
export type StockState = "sealed" | "hit" | "up" | "flat" | "down" | "idle" | "none";
/** 竞价结果是哪一刻的（核对在这之后一点，页面上写这一刻） */
export const AUCTION_AT = "09:25";
/** 竞价结果那一轮里没撮合成交的票（和后台 personal_watch_readings.ts 的 NO_AUCTION_TRADE 同一句话） */
export const NO_AUCTION_TRADE = "竞价没成交";
export function stockState(s: PersonalWatchStock, bar: PersonalWatchBar = "up"): StockState {
  if (s.reason === "今日无报价" || s.reason === NO_AUCTION_TRADE) return "idle";
  if (s.up === null || s.price === null || s.last_close === null) return "none";
  if (s.sealed || (bar === "sealed" && s.up)) return "sealed";
  if ((bar === "pct3" || bar === "pct5") && s.up) return "hit";
  return s.price > s.last_close ? "up" : s.price < s.last_close ? "down" : "flat";
}
const STOCK_STATE_TEXT: Record<Exclude<StockState, "hit">, string> = { sealed: "涨停", up: "高于昨收", flat: "平盘", down: "低于昨收", idle: "今日无报价", none: "没取到" };
export const stockStateText = (s: PersonalWatchStock, bar: PersonalWatchBar = "up"): string => {
  const state = stockState(s, bar);
  return state === "hit" ? BAR_TEXT[bar] : state === "none" ? s.reason ?? STOCK_STATE_TEXT.none : state === "idle" ? s.reason ?? STOCK_STATE_TEXT.idle : STOCK_STATE_TEXT[state];
};
/** 名单按涨幅从高到低排，没读数的放最后 */
export function byPct(stocks: readonly PersonalWatchStock[]): PersonalWatchStock[] {
  return [...stocks].sort((a, b) => (pctOf(b) ?? -Infinity) - (pctOf(a) ?? -Infinity) || a.code.localeCompare(b.code));
}

// ---------------------------------------------------------------- 触发提醒（全站）

export interface WatchAlert {
  /** 同一条规则、同一天、同一件事只提醒一次；几条合成一张的，用其中第一件的 */
  key: string;
  /** 这一张里的每一件事 */
  keys: string[];
  /** 点开看哪条规则；几条合成一张的是其中满足的那条，都没满足就是第一条 */
  id: string;
  kind: PersonalWatchEvent["kind"];
  at: string;
  met: boolean | null;
  title: string;
  detail: string;
  /** 念出来的那一句 */
  speech: string;
}
/** 点开去哪：一条规则的事直接到那一刻；几条合成一张的到名单，选中最该看的那条 */
export const alertPath = (a: Pick<WatchAlert, "id" | "kind" | "keys">) =>
  `${personalPath}?plan=${encodeURIComponent(a.id)}${a.keys.length > 1 ? "" : `&event=${a.kind}`}`;
/** 事件发生后这么久以内才提醒：打开页面时早就过去的事不补弹（收件箱里有） */
export const ALERT_FRESH_MS = 3 * 60_000;
const eventText = (e: Pick<PersonalWatchEvent, "kind" | "met" | "auction">) => e.kind === "first" ? (e.auction ? "竞价结果就满足" : "条件满足") : e.kind === "lost" ? "条件不再满足"
  : e.met === null ? "收盘读数不全" : e.met ? "收盘时满足" : "收盘时未满足";

type OneAlert = WatchAlert & { name: string } & Pick<PersonalWatchEvent, "auction">;
const someNames = (names: readonly string[]) => names.length > 4 ? `${names.slice(0, 4).join("、")} 等 ${names.length} 条` : names.join("、");
/** 几条规则的同一件事合成一张：一次看全，不用一张接一张地等 */
function together(group: readonly OneAlert[]): WatchAlert {
  const { name: _name, auction, ...head } = group[0]!;
  const n = group.length;
  if (n === 1) return head;
  const named = (met: boolean | null) => group.filter((a) => a.met === met).map((a) => a.name);
  const met = named(true), unmet = named(false), blind = named(null);
  const close = head.kind === "close";
  const what = !close ? `${n} 条规则${eventText({ kind: head.kind, met: head.met, auction })}`
    : met.length === n ? `${n} 条规则都满足` : unmet.length === n ? `${n} 条规则都未满足` : blind.length === n ? `${n} 条规则都读数不全`
    : [`${n} 条规则`, met.length ? `${met.length} 条满足` : `${unmet.length} 条未满足`, blind.length && `${blind.length} 条读数不全`].filter(Boolean).join("，");
  // 收盘有满足有没满足的：标题写了各几条，下面说满足的是哪几条
  const detail = met.length && met.length < n ? `满足的：${someNames(met)}` : someNames(group.map((a) => a.name));
  return { ...head, keys: group.flatMap((a) => a.keys), id: (group.find((a) => a.met) ?? group[0]!).id, title: close ? `收盘 · ${what}` : what, detail,
    speech: close ? `专属盯盘，收盘结果，${what}。` : `专属盯盘，${what}。${detail}。` };
}

/**
 * 这一份摘要里，哪些事该现在提醒：刚发生、不在 seen 里的。先发生的在前；同一轮里几条规则出了同一件事，合成一张。
 * 「刚发生」按后台给的时间算（摘要里的 now）：用手机或远程打开时，那台设备的钟快了慢了都不影响；没给时才用本机时间。
 */
export function freshAlerts(summary: PersonalWatchSummary | undefined, seen: ReadonlySet<string>, now: number): WatchAlert[] {
  if (!summary || summary.date !== summary.today) return [];
  const server = summary.now ? Date.parse(summary.now) : NaN;
  if (Number.isFinite(server)) now = server;
  const out: OneAlert[] = [];
  for (const row of summary.rows) for (const e of row.events ?? []) {
    const key = `pw-${row.id}-${summary.date}-${e.kind}`;
    const age = now - Date.parse(e.at);
    if (seen.has(key) || !(age >= -60_000 && age <= ALERT_FRESH_MS)) continue;
    const what = eventText(e);
    const theme = row.theme_name ?? "题材";
    const known = e.sealed !== null && e.up !== null;
    const bar = barOf(row);
    out.push({ key, keys: [key], name: row.name, auction: e.auction, id: row.id, kind: e.kind, at: e.at, met: e.met, title: `${row.name} · ${what}`,
      detail: known ? `${theme}涨停 ${e.sealed} 家，名单 ${e.up}${row.total ? " / " + row.total : ""} 只${BAR_TEXT[bar]}` : "读数不全，点开看看",
      speech: `专属盯盘，${row.name}，${what}。${known ? `${theme}涨停${e.sealed}家，名单${e.up}只${BAR_SPEECH[bar]}。` : ""}` });
  }
  const rounds = new Map<string, OneAlert[]>();
  for (const a of out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const round = a.kind === "close" ? a.kind : `${a.kind} ${a.at}`;
    rounds.set(round, [...rounds.get(round) ?? [], a]);
  }
  return [...rounds.values()].map(together);
}

function safeStorage(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }
type Store = Pick<Storage, "getItem" | "setItem">;

/**
 * 看过的事（关掉了、点开了、或在眼前停满了时间）记在浏览器里，几个标签页共用：在一个标签页看过，
 * 其余的跟着收起，刷新后也不再弹。只留当天的。
 */
export const SEEN_KEY = "Askill-pw-alerted";
export function loadSeen(today: string, storage: Store | null = safeStorage()): Set<string> {
  try {
    const raw = JSON.parse(storage?.getItem(SEEN_KEY) ?? "null") as { day?: string; keys?: unknown } | null;
    return new Set(raw?.day === today && Array.isArray(raw.keys) ? raw.keys.filter((k): k is string => typeof k === "string") : []);
  } catch { return new Set(); }
}
export function saveSeen(today: string, keys: ReadonlySet<string>, storage: Store | null = safeStorage()): void {
  try { storage?.setItem(SEEN_KEY, JSON.stringify({ day: today, keys: [...keys].slice(-200) })); } catch { /* 存不下就只在这一页里记着 */ }
}

/** 这一张里的事看过了：并进浏览器里的记录 */
export function markSeen(today: string, seen: readonly string[], storage: Store | null = safeStorage()): void {
  const keys = loadSeen(today, storage);
  if (seen.every((key) => keys.has(key))) return;
  for (const key of seen) keys.add(key);
  saveSeen(today, keys, storage);
}

/**
 * 这个标签页现在该弹哪些：刚发生、这个标签页没排过、这个浏览器里也没看过的。排上的记进 mine。
 * 「别的标签页也收到了」不算看过：同时开着几个标签页时每个都弹，眼前那个一定看得到；
 * 在哪一个看过了，其余的再跟着收起（见 markSeen）。
 */
export function takeAlerts(summary: PersonalWatchSummary | undefined, mine: Set<string>, now: number, storage: Store | null = safeStorage()): WatchAlert[] {
  if (!summary) return [];
  const next = freshAlerts(summary, new Set([...mine, ...loadSeen(summary.today, storage)]), now);
  for (const a of next) for (const key of a.keys) mine.add(key);
  return next;
}

/**
 * 几个标签页都会弹同一件事，但只让一个出声：先在浏览器里写下自己的记号，稍等片刻再看还是不是自己。
 * 已经有标签页念过的（包括刷新之前）不再念。
 */
const SAID_KEY = "Askill-pw-said";
export async function claimOnce(key: string, storage: Store | null = safeStorage(), waitMs = 120 + Math.floor(Math.random() * 80)): Promise<boolean> {
  if (!storage) return true;
  const read = (): Record<string, string> => {
    try { const raw = JSON.parse(storage.getItem(SAID_KEY) ?? "null") as unknown; return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, string> : {}; } catch { return {}; }
  };
  try {
    const claims = read();
    if (claims[key]) return false;
    const me = Math.random().toString(36).slice(2);
    storage.setItem(SAID_KEY, JSON.stringify(Object.fromEntries([...Object.entries(claims), [key, me]].slice(-20))));
    await new Promise(resolve => setTimeout(resolve, waitMs));
    return read()[key] === me;
  } catch { return true; }
}

/** 触发时除了页面上的提示，还要不要出声、要不要发系统通知（都默认关，存在这个浏览器里） */
export interface AlertPrefs { voice: boolean; system: boolean }
const PREFS_KEY = "Askill-pw-alert-prefs";
export function loadAlertPrefs(storage: Store | null = safeStorage()): AlertPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(PREFS_KEY) ?? "null") as Partial<AlertPrefs> | null;
    return { voice: raw?.voice === true, system: raw?.system === true };
  } catch { return { voice: false, system: false }; }
}
export function saveAlertPrefs(prefs: AlertPrefs, storage: Store | null = safeStorage()): void {
  try { storage?.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 存不下：这次打开期间照用 */ }
}
