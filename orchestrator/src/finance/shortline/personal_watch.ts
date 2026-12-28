/**
 * 专属盯盘：自己定一个题材加一份固定名单的条件，盘中按后台这一轮全市场报价和上一交易日收盘的题材名单核对。
 * 规则和每天的记录只存在本机数据目录；不读取持仓、成交，不给模型发内容。
 * 提醒进本机提醒，并发到自己接上的去处（微信、飞书群、企业微信群、钉钉群，notify.ts 的 alertNotices）；正文不带规则名和股票代码。
 *
 * 两路读数，同一套算法（personal_watch_readings.ts）：
 * - 后台留存：09:25 竞价结果出来核对一次，交易时段每轮扫描后核对一次，记下首次满足、之后首次不再满足、收盘结果，各发一条提醒；
 * - 页面现算：打开页面、新建时按最近一轮扫描当场算（`live`、`probe`），所以刚保存、午休、收盘后都有数。
 *
 * 后台每核对完一轮发布一个很小的快照当节拍（只有时间），页面经 `GET /view-stream` 收到后各取各的：
 * `personal_watch` 跟着每一轮，`personal_watch:events` 只在有规则状态变了那一轮才变。
 */
import { createHash, randomUUID } from "node:crypto";
import { coordination, runHolding } from "../../coordination.ts";
import { alertNotices, type NoticeItem } from "../../notify.ts";
import { registerWechatDigest } from "../../notify_wechat.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { snapshots } from "../../snapshots.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import { registerView } from "../../views.ts";
import type {
  PersonalWatchBar, PersonalWatchCatalog, PersonalWatchDay, PersonalWatchEvent, PersonalWatchMembers, PersonalWatchNames, PersonalWatchPlan, PersonalWatchProbe, PersonalWatchRule,
  PersonalWatchSnapshot, PersonalWatchSummary, PersonalWatchView,
} from "../contract/personal_watch.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { clockOf } from "./intraday.ts";
import { marketQuotes, marketScanMeta, tickMarket } from "./market_scan.ts";
import { AUCTION_FROM, BAR_TEXT, WATCH_BARS, inAuctionCheck, missingSpans, personalWatchReadings, recordPersonalWatch, themeSealedCounts, type WatchEvent, type WatchRecord, type WatchRound } from "./personal_watch_readings.ts";
import { beijingMs } from "./settle_clock.ts";
import { symbolOf } from "./theme_calc.ts";
import { latestUniverse, type Universe } from "./theme_universe.ts";

const PLANS = "personal-watch-plans";
const DAYS = "personal-watch-days";
const LOCK = "personal-watch-write";
const MAX_PLANS = 10;
const MAX_CODES = 50;
// 盘后常备进程约一分钟一轮。最后两分钟都能定稿，避免唤醒时间漂移漏掉最后一次核对。
const CLOSE_WINDOWS = ["15:01", "15:03", "15:05", "15:08"];
const FINAL_CLOSE = CLOSE_WINDOWS.at(-1)!;
/** 交易时段里，扫描在这么久以内算「此刻」的读数 */
const LIVE_FRESH_MS = 90_000;
/** 节拍快照：每核对完一轮 / 有规则状态变了的那一轮 */
export const PERSONAL_BEAT = "watch/personal-beat";
export const PERSONAL_EVENTS = "watch/personal-events";

declareDocKind(PLANS, { sealed: true });
declareDocKind(DAYS, { sealed: true, maxBytes: 16 * 1024 * 1024 });

function invalid(message: string): never { throw new ServiceError("bad_request", message); }

async function plansAt(ctx: ServiceContext): Promise<PersonalWatchPlan[]> {
  const doc = await userStore(ctx.dataRoot).docs.get(PLANS, "active");
  return doc ? JSON.parse(doc.body) : [];
}

async function dayAt(ctx: ServiceContext, day: string): Promise<WatchRecord[]> {
  const doc = await userStore(ctx.dataRoot).docs.get(DAYS, day);
  return doc ? JSON.parse(doc.body) : [];
}

async function datesAt(ctx: ServiceContext) {
  return (await userStore(ctx.dataRoot).docs.list(DAYS)).reverse().map(r => r.id);
}

const themeCatalog = (ctx: ServiceContext, day: string) => latestUniverse(ctx.dataRoot, day);
const inSession = (hm: string) => (hm >= "09:30" && hm < "11:30") || (hm >= "13:00" && hm < "15:00");

/** 页面现算用的一轮：最近一次扫描留下的全部报价，配最新的题材成分表 */
function referenceRound(ctx: ServiceContext, now: Date, universe: Universe | null): WatchRound {
  return { now, close: false, reference: true, previousDay: clockOf(now).day, universe, scannedAt: marketScanMeta(ctx).completed_at, quotes: marketQuotes(ctx) };
}

function nameMap(universe: Universe | null, codes: Iterable<string>, quotes?: WatchRound["quotes"]): Record<string, string> {
  const out: Record<string, string> = {};
  let bySymbol: Map<string, string> | null = null;
  for (const code of new Set(codes)) {
    const sym = symbolOf(code);
    if (!sym) continue;
    let name = universe?.stocks[sym]?.[0];
    if (!name && quotes) { bySymbol ??= new Map(quotes.map(q => [q.symbol, q.name])); name = bySymbol.get(sym); }
    if (name) out[code] = name;
  }
  return out;
}

function members(universe: Universe | null, code: string): PersonalWatchMembers {
  const t = universe?.themes.find(x => x.code === code);
  if (!universe || !t?.members.length) invalid("现在的名单里没有这个题材，请重新选");
  const stocks = [...new Set(t.members)].flatMap(sym => {
    const code = sym.slice(2);
    return symbolOf(code) === sym ? [{ code, name: universe.stocks[sym]?.[0] || code }] : [];
  });
  return { theme: t.code, name: t.name, date: universe.date, stocks };
}

function codesOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_CODES) invalid(`名单需要 1 到 ${MAX_CODES} 只 A 股`);
  const codes = value.map(c => typeof c === "string" ? c.trim() : "");
  if (codes.some(c => !symbolOf(c))) invalid("名单只支持 6 位 A 股股票代码");
  if (new Set(codes).size !== codes.length) invalid("名单里有重复的股票代码，请先去重");
  return codes;
}

/** 名单里的票怎样才算数；不写就是高于昨收 */
function barOf(value: unknown): PersonalWatchBar {
  if (value === undefined || value === null || value === "") return "up";
  if (typeof value !== "string" || !WATCH_BARS.includes(value as PersonalWatchBar)) invalid("名单里的票怎样算数，请从高于昨收、涨 3% 以上、涨 5% 以上、涨停里选一个");
  return value as PersonalWatchBar;
}

function planRule(ctx: ServiceContext, body: Record<string, unknown>, universe: Universe | null): PersonalWatchRule & { theme_name: string } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) invalid("名称请写 1 到 40 个字");
  const codes = codesOf(body.codes);
  if (!universe) invalid("题材名单还没准备好，暂时不能保存");
  const theme = members(universe, typeof body.theme === "string" ? body.theme : "");
  const unknown = codes.filter(c => !Object.hasOwn(universe.stocks, symbolOf(c)!));
  if (unknown.length) {
    const listed = new Set(marketQuotes(ctx).map(q => q.symbol));
    const missing = unknown.filter(c => !listed.has(symbolOf(c)!));
    if (missing.length) invalid(`没在 A 股名单或最近的行情里找到：${missing.slice(0, 5).join("、")}`);
  }
  function count(value: unknown, max: number, text: string) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) invalid(`${text}请填 1 到 ${max} 的整数`);
    return value;
  }
  const bar = barOf(body.bar);
  return { name, codes, theme: theme.theme, theme_name: theme.name, min_sealed: count(body.min_sealed, theme.stocks.length, "题材涨停家数"),
    min_up: count(body.min_up, codes.length, "名单只数"), ...(bar === "up" ? {} : { bar }) };
}

function project(row: WatchRecord, now: Date): PersonalWatchDay {
  const { pending: _pending, lastKnown: _lastKnown, ...publicRow } = row;
  if (!row.close && !row.plan.stopped_at) {
    const gaps = missingSpans(row.date, row.latest.at, now.toISOString());
    if (gaps.length) publicRow.gaps = [...row.gaps, ...gaps];
  }
  return publicRow;
}

function validateDay(date: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date > today) invalid("请选择不晚于今天的日期");
}

const sealedCodes = (rows: readonly PersonalWatchDay[]) => rows.flatMap(r => [r.latest, r.first, r.lost, r.close, ...(r.transitions ?? [])].flatMap(s => s?.sealed_codes ?? []));

export async function personalWatchView(ctx: ServiceContext, query: Record<string, string>, now = new Date()): Promise<PersonalWatchView> {
  const { day: today, hm } = clockOf(now);
  const date = query.date || today;
  validateDay(date, today);
  const universe = themeCatalog(ctx, today);
  const [plans, dates, rows] = await Promise.all([plansAt(ctx), datesAt(ctx), dayAt(ctx, date)]);
  const records = rows.map(row => project(row, now));
  const live: Record<string, PersonalWatchSnapshot> = {};
  let live_fresh = false;
  let quotes: WatchRound["quotes"] | undefined;
  if (date === today && plans.length) {
    const round = referenceRound(ctx, now, universe);
    if (round.scannedAt) {
      const read = personalWatchReadings(round);
      for (const p of plans) live[p.id] = read(p);
      live_fresh = inSession(hm) && now.getTime() - Date.parse(round.scannedAt) <= LIVE_FRESH_MS;
      quotes = round.quotes;
    }
  }
  const notes: string[] = [];
  if (!universe) notes.push("题材名单还没准备好，暂时不能新建");
  if (date !== today && !rows.length) notes.push("这一天没有记录");
  if (rows.some(r => !r.close && !r.plan.stopped_at)) {
    if (date < today || hm >= "15:10") notes.push("这一天没有核对到收盘，下面的结果是盘中最后一次读到的");
    else if (hm >= "15:00") notes.push("正在核对收盘读数");
  }
  return { today, date, dates, plans, records, live, live_fresh,
    names: nameMap(universe, [...sealedCodes(records), ...Object.values(live).flatMap(s => s.sealed_codes)], quotes),
    universe_date: universe?.date ?? null, notice: notes.join("。") || null, max_plans: MAX_PLANS, max_codes: MAX_CODES };
}

/** 新建时挑题材：全部题材和各自此刻在涨停价上的家数。 */
export function personalWatchCatalog(ctx: ServiceContext, now = new Date()): PersonalWatchCatalog {
  const universe = themeCatalog(ctx, clockOf(now).day);
  const scannedAt = marketScanMeta(ctx).completed_at;
  const counts = themeSealedCounts({ quotes: marketQuotes(ctx), universe, scannedAt });
  return { date: universe?.date ?? null, as_of: scannedAt ?? null,
    themes: (universe?.themes ?? []).filter(t => t.members.length).map(t => ({ code: t.code, name: t.name, members: t.members.length, sealed: counts.get(t.code) ?? null })) };
}

/** 草稿按最近一轮扫描现算一次（不保存）：名单逐只读数、所选题材的涨停家数、名单落在哪些题材里 */
export function personalWatchProbe(ctx: ServiceContext, body: Record<string, unknown>, now = new Date()): PersonalWatchProbe {
  const codes = codesOf(body.codes);
  const universe = themeCatalog(ctx, clockOf(now).day);
  const theme = typeof body.theme === "string" && body.theme ? universe?.themes.find(t => t.code === body.theme) : undefined;
  const round = referenceRound(ctx, now, universe);
  const draft: PersonalWatchPlan = { id: "draft", version: 0, previous: null, name: "", codes, theme: theme?.code ?? "", theme_name: theme?.name ?? "",
    min_sealed: 1, min_up: 1, bar: barOf(body.bar), created_at: now.toISOString(), stopped_at: null };
  const snapshot = personalWatchReadings(round)(draft);
  const mine = new Set(codes.map(c => symbolOf(c)!));
  const counts = themeSealedCounts(round);
  const overlap = (universe?.themes ?? []).flatMap(t => {
    let hit = 0;
    for (const sym of t.members) if (mine.has(sym)) hit++;
    return hit ? [{ code: t.code, name: t.name, members: t.members.length, hit, sealed: counts.get(t.code) ?? null }] : [];
  }).sort((a, b) => b.hit - a.hit || a.members - b.members || a.code.localeCompare(b.code)).slice(0, 8);
  return { snapshot, overlap, names: nameMap(universe, snapshot.sealed_codes, round.quotes) };
}

/** 一批代码的名称（自选里只存了代码，挑名单时要显示名字）。查不到的不返回；不保存任何东西 */
const MAX_NAMES = 500;
export function personalWatchNames(ctx: ServiceContext, body: Record<string, unknown>, now = new Date()): PersonalWatchNames {
  const value = body.codes;
  if (!Array.isArray(value) || value.length > MAX_NAMES) invalid(`一次最多查 ${MAX_NAMES} 只`);
  const codes = value.filter((c): c is string => typeof c === "string" && !!symbolOf(c));
  return { names: nameMap(themeCatalog(ctx, clockOf(now).day), codes, marketQuotes(ctx)) };
}

export async function personalWatchAction(ctx: ServiceContext, body: Record<string, unknown>, now = new Date()): Promise<PersonalWatchView> {
  if (body.action !== "save" && body.action !== "stop") invalid("请选择保存或停止");
  if ((body.action === "stop" || body.id !== undefined) && (typeof body.id !== "string" || !body.id)) invalid("请选择要修改的规则");
  const { day } = clockOf(now);
  const rule = body.action === "save" ? planRule(ctx, body, themeCatalog(ctx, day)) : null;
  const write = async () => {
    const docs = userStore(ctx.dataRoot).docs;
    const plans = await plansAt(ctx);
    const old = plans.find(p => p.id === body.id);
    if (body.id && !old) throw new ServiceError("version_conflict", "这条规则已停止或已改过，请刷新");
    const active = plans.filter(p => p !== old);
    if (rule) {
      if (active.length >= MAX_PLANS) invalid(`最多同时开 ${MAX_PLANS} 条规则，请先停掉不用的`);
      if (active.some(p => p.theme === rule.theme && p.min_up === rule.min_up && p.min_sealed === rule.min_sealed && (p.bar ?? "up") === (rule.bar ?? "up") &&
          p.codes.length === rule.codes.length && p.codes.every(c => rule.codes.includes(c)))) invalid("已有一条名单和条件都相同的规则，重复保存会收到重复提醒");
      active.unshift({ ...rule, id: randomUUID(), version: (old?.version ?? 0) + 1, previous: old?.id ?? null,
        created_at: now.toISOString(), stopped_at: null });
    }
    if (old) {
      const rows = await dayAt(ctx, day);
      const row = rows.find(r => r.plan.id === old.id);
      if (row && !row.close) {
        row.gaps.push(...missingSpans(day, row.latest.at, now.toISOString()));
        row.plan.stopped_at = now.toISOString();
        row.pending = [];
        await docs.put(DAYS, day, JSON.stringify(rows));
      }
    }
    if (active.length) await docs.put(PLANS, "active", JSON.stringify(active));
    else {
      await docs.remove(PLANS, "active");
      await docs.remove(PLANS, "closing");
    }
  };
  // 与后台采样共用跨进程锁，旧版停用日期和新版配置一起提交。
  const done = await runHolding(coordination(ctx.dataRoot), LOCK, write);
  if (!done.ran) throw new ServiceError("version_conflict", "这条规则正在核对，请稍后再试");
  return personalWatchView(ctx, {}, now);
}

const eventOf = (kind: WatchEvent, s: PersonalWatchSnapshot | null | undefined): PersonalWatchEvent[] =>
  s ? [{ kind, ...(s.auction && kind === "first" ? { auction: true as const } : {}), at: s.at, met: s.met, sealed: s.sealed, up: s.up }] : [];
/** 这一天提醒过的事，和发出去的一致：收盘那一轮才满足（或才不再满足）的，收盘结果里已经说了，不另算一件 */
const eventsOf = (row: WatchRecord) => (["first", "lost", "close"] as const).flatMap((kind) =>
  kind !== "close" && row.close && row[kind]?.at === row.close.at ? [] : eventOf(kind, row[kind]));

/** 首次满足之后最近的一次变化：只写「首次满足、不再满足」的话，后来又满足了的那条会和此刻的状态对不上 */
function lastChange(row: WatchRecord): { at: string; met: boolean } | null {
  const last = (row.transitions ?? (row.lost ? [row.lost] : [])).filter(s => s.at !== row.close?.at).at(-1);
  return last && last.at !== row.first?.at ? { at: last.at, met: last.met === true } : null;
}

export async function personalWatchSummary(ctx: ServiceContext, now = new Date(), date?: string): Promise<PersonalWatchSummary> {
  const { day: today } = clockOf(now);
  const detail = (row: WatchRecord | undefined, plan: PersonalWatchPlan) => ({
    theme_name: plan.theme_name, total: plan.codes.length, min_sealed: plan.min_sealed, min_up: plan.min_up, ...(plan.bar ? { bar: plan.bar } : {}),
    at: row?.latest.at ?? null, met: row?.latest.met ?? null, closed: !!row?.close, ...(row?.plan.stopped_at && !row.close ? { stopped: true } : {}),
    sealed: row?.latest.sealed ?? null, up: row?.latest.up ?? null,
    first: row?.first?.at ?? null, lost: row?.lost?.at ?? null, changed: row ? lastChange(row) : null,
    events: row ? eventsOf(row) : [],
  });
  if (date) {
    validateDay(date, today);
    return { today, date, now: now.toISOString(), rows: (await dayAt(ctx, date)).map(row => ({ id: row.plan.id, name: row.plan.name, version: row.plan.version, ...detail(row, row.plan) })) };
  }
  const plans = await plansAt(ctx);
  const rows = plans.length ? await dayAt(ctx, today) : [];
  return { today, date: today, now: now.toISOString(), rows: plans.map(plan => ({ id: plan.id, name: plan.name, ...detail(rows.find(r => r.plan.id === plan.id), plan) })) };
}

/** 节拍快照的指纹：本进程还没跟过就先跟上（重复调用无害） */
function beatStamp(ctx: ServiceContext, name: string): string | null {
  const snap = snapshots(ctx.dataRoot);
  snap.track(name);
  return snap.stamp(name);
}

registerView({
  id: "personal_watch", label: "专属盯盘", maxActionBytes: 8 * 1024,
  run: async (ctx, query) => query.summary === "1" ? personalWatchSummary(ctx, new Date(), query.date)
    : query.catalog === "1" ? personalWatchCatalog(ctx)
    : query.theme ? members(themeCatalog(ctx, clockOf(new Date()).day), query.theme)
    : personalWatchView(ctx, query),
  act: async (ctx, body) => body.action === "probe" ? personalWatchProbe(ctx, body) : body.action === "names" ? personalWatchNames(ctx, body) : personalWatchAction(ctx, body),
  stamp: (ctx) => beatStamp(ctx, PERSONAL_BEAT),
  stampFor: (ctx, arg) => arg === "events" ? beatStamp(ctx, PERSONAL_EVENTS) : null,
});

const eventTitle = (event: WatchEvent, met: boolean | null) => event === "first" ? "条件满足" : event === "lost" ? "条件不再满足"
  : met === null ? "收盘读数不全" : met ? "收盘时满足" : "收盘时未满足";

const DISCLAIMER = "按你设的条件核对行情，不构成投资建议。";
const readingText = (plan: PersonalWatchPlan, s: PersonalWatchSnapshot) =>
  `题材内涨停 ${s.sealed} 家（要 ${plan.min_sealed} 家），名单里 ${s.up} 只${BAR_TEXT[plan.bar ?? "up"]}（要 ${plan.min_up} 只）${s.reason ? "，只算取到报价的" : ""}`;

/** 一条规则那一刻的样子，一行写完：几条合成一条的提醒、微信里的回执都用它 */
const ruleLine = (plan: PersonalWatchPlan, s: PersonalWatchSnapshot, when = "") =>
  `${plan.theme_name}：${when}${s.met === null ? "读数不全" : `${s.met ? "满足" : "未满足"}，${readingText(plan, s)}`}`;
/** 竞价那一轮核对的时刻在 09:25 之后一点，说的是 09:25 撮合出来的结果 */
const momentOf = (s: PersonalWatchSnapshot) => s.auction ? `${AUCTION_FROM} 竞价结果` : clockOf(new Date(s.at)).hm;

/** 一条规则刚出的一件事 */
interface Due { row: WatchRecord; event: WatchEvent; snap: PersonalWatchSnapshot }

function noticeOf({ row, event, snap }: Due): NoticeItem {
  const detail = snap.met === null ? snap.reason ?? "读数不全，判断不了" : readingText(row.plan, snap);
  return {
    id: `pw-${row.plan.id}-${row.date}-${event}`, job: "personal_watch", job_label: "专属盯盘",
    title: `${row.plan.theme_name} · ${snap.auction ? "竞价结果就满足" : eventTitle(event, snap.met)}`, lines: [`${row.date} ${momentOf(snap)} · ${detail}`, DISCLAIMER],
    link: `/watch/personal?plan=${row.plan.id}&day=${row.date}&event=${event}`,
  };
}

/** 几条规则的同一件事写成一条：满足的排前面，每条规则一行，点开选中第一行那条。编号按是哪几条规则来定，重试时不会变 */
function groupNotice(group: Due[]): NoticeItem {
  const { row: { date }, event } = group[0]!;
  const snap = group.map((d) => d.snap).reduce((a, b) => b.at > a.at ? b : a);
  const sorted = [true, false, null].flatMap((met) => group.filter((d) => d.snap.met === met));
  const n = group.length, met = group.filter((d) => d.snap.met === true).length, blind = group.filter((d) => d.snap.met === null).length;
  const unmet = n - met - blind;
  const tally = met === n ? `${n} 条规则都满足` : unmet === n ? `${n} 条规则都未满足` : blind === n ? `${n} 条规则都读数不全`
    : [`${n} 条规则`, met ? `${met} 条满足` : `${unmet} 条未满足`, blind && `${blind} 条读数不全`].filter(Boolean).join("，");
  return {
    id: `pw-${createHash("sha256").update(group.map((d) => d.row.plan.id).sort().join()).digest("hex").slice(0, 16)}-${date}-${event}`,
    job: "personal_watch", job_label: "专属盯盘",
    title: event === "close" ? `收盘 · ${tally}` : `${n} 条规则${snap.auction ? "竞价结果就满足" : eventTitle(event, snap.met)}`,
    lines: [`${date} ${momentOf(snap)}`,
      ...sorted.map((d) => d.snap.met === null ? `${d.row.plan.theme_name}：${d.snap.reason ?? "读数不全，判断不了"}` : ruleLine(d.row.plan, d.snap)), DISCLAIMER],
    link: `/watch/personal?plan=${sorted[0]!.row.plan.id}&day=${date}`,
  };
}

/**
 * 同一交易日、规则版本的三种提醒各有稳定编号，重复投递由提醒列表去重；新放进去的才往外发（微信、群机器人），所以不会重发。
 * 同一轮里有几条规则出了同一件事（最常见的是收盘），合成一条：微信每一轮只能发 10 条，手机也不该连着响。
 * 外发的去处不归本机管，所以不写规则名和股票代码。
 */
async function deliver(ctx: ServiceContext, rows: WatchRecord[]) {
  const groups = new Map<string, Due[]>();
  for (const row of rows) for (const event of row.pending) {
    const snap = row[event]!;
    // 收盘那一次，读数不全的规则可能留的是前一轮的证据，时刻不一样，也算同一件事
    const key = event === "close" ? event : `${event} ${snap.at}`;
    groups.set(key, [...groups.get(key) ?? [], { row, event, snap }]);
  }
  await alertNotices(ctx, [...groups.values()].map((group) => group.length > 1 ? groupNotice(group) : noticeOf(group[0]!)));
  for (const row of rows) row.pending = [];
}

// 部分报价也可能足以判定。后续扫描若退化，保留更完整的单轮证据，不拼接不同时刻的数据。
interface ClosingDraft { day: string; snapshots: Record<string, PersonalWatchSnapshot> }
function bestClose(current: PersonalWatchSnapshot, saved?: PersonalWatchSnapshot) {
  if (!saved || !current.reason) return current;
  if ((saved.met === null) !== (current.met === null)) return saved.met === null ? current : saved;
  const covered = (s: PersonalWatchSnapshot) => s.theme_valid + s.stocks.filter(x => x.up !== null).length;
  const delta = covered(current) - covered(saved);
  return delta > 0 || (!delta && (current.scanned_at ?? "") > (saved.scanned_at ?? "")) ? current : saved;
}

interface Sampled { incomplete: boolean; delivered: boolean }

/** 写入证据和待投递标记后才投递。发送失败由下一轮按同一编号重试。 */
async function sampleRules(ctx: ServiceContext, round: WatchRound, finalize: boolean): Promise<Sampled> {
  const { day } = clockOf(round.now);
  const read = personalWatchReadings(round);
  const result = await runHolding(coordination(ctx.dataRoot), LOCK, async (): Promise<Sampled> => {
    const plans = await plansAt(ctx);
    if (!plans.length) return { incomplete: false, delivered: false };
    const rows = await dayAt(ctx, day);
    const docs = userStore(ctx.dataRoot).docs;
    const draft = round.close ? await docs.get(PLANS, "closing") : null;
    const prior: ClosingDraft | null = draft ? JSON.parse(draft.body) : null;
    const next: ClosingDraft = { day, snapshots: {} };
    let incomplete = false;
    let changed = false;
    const pending: WatchRecord[] = [];
    for (const plan of plans) {
      if (Date.parse(plan.created_at) >= (round.close ? beijingMs(day, "15:00") : round.now.getTime())) continue;
      const i = rows.findIndex(r => r.plan.id === plan.id);
      const previous = rows[i];
      let row = previous;
      if (!previous?.close) {
        const current = read(plan);
        const snapshot = round.close ? bestClose(current, prior?.day === day ? prior.snapshots[plan.id] : undefined) : current;
        if (round.close && !finalize && snapshot.reason) {
          incomplete = true;
          if (snapshot.theme_valid || snapshot.up !== null) next.snapshots[plan.id] = snapshot;
        } else {
          row = recordPersonalWatch(plan, day, snapshot, round.close, previous);
          if (row !== previous) {
            changed = true;
            if (i < 0) rows.push(row);
            else rows[i] = row;
          }
        }
      }
      if (row?.pending.length) pending.push(row);
    }
    const save = () => docs.put(DAYS, day, JSON.stringify(rows));
    if (changed) await save();
    if (Object.keys(next.snapshots).length) {
      const body = JSON.stringify(next);
      if (body !== draft?.body) await docs.put(PLANS, "closing", body);
    } else if (draft) await docs.remove(PLANS, "closing");
    if (pending.length) {
      await deliver(ctx, pending);
      await save();
    }
    return { incomplete, delivered: pending.length > 0 };
  });
  return result.ran ? result.value : { incomplete: false, delivered: false };
}

/**
 * 在微信里跟提醒机器人说话时，回执里附上几条规则今天最近一次核对的结果（notify_wechat.ts）。
 * 只读后台已经记下的记录，不现算、不调模型；和提醒一样不带规则名和股票代码。今天还没核对过就不附。
 */
export async function personalWatchDigest(ctx: ServiceContext, now = new Date()): Promise<string[]> {
  const plans = await plansAt(ctx);
  if (!plans.length) return [];
  const rows = await dayAt(ctx, clockOf(now).day);
  const lines = plans.flatMap((plan) => {
    const row = rows.find((r) => r.plan.id === plan.id);
    if (!row) return [];
    const s = row.close ?? row.latest;
    const when = row.close ? "收盘" : s.auction ? `${AUCTION_FROM} 竞价结果` : `${clockOf(new Date(s.at)).hm} `;
    return [ruleLine(plan, s, when)];
  });
  return lines.length ? ["专属盯盘今天最近一次核对：", ...lines, DISCLAIMER] : [];
}
registerWechatDigest("personal_watch", (ctx) => personalWatchDigest(ctx));

/** 这一轮核对完了：让开着的页面来取。内容只有时间；发布失败不影响核对和提醒（页面照常轮询）。 */
async function beat(ctx: ServiceContext, round: WatchRound, delivered: boolean) {
  const snap = snapshots(ctx.dataRoot);
  const mark = JSON.stringify({ scanned_at: round.scannedAt, at: round.now.toISOString() });
  await snap.publish(PERSONAL_BEAT, mark).catch(() => {});
  if (delivered) await snap.publish(PERSONAL_EVENTS, mark).catch(() => {});
}

/** 核对一轮。没有开着的规则就不核对；返回还有没有读数不全、收盘后要再补一次的。 */
export async function samplePersonalWatches(ctx: ServiceContext, round: WatchRound, signal: AbortSignal,
  finalize = clockOf(round.now).hm >= FINAL_CLOSE) {
  if (signal.aborted || !(await plansAt(ctx)).length) return false;
  const done = await sampleRules(ctx, round, finalize);
  await beat(ctx, round, done.delivered);
  return done.incomplete;
}

/** 这一刻后台不核对：09:25 之前、午休、收盘核对窗口之外 */
const idleAt = (hm: string) => hm < AUCTION_FROM || (hm >= "11:30" && hm < "13:00") || hm >= "15:10";

/**
 * 盘中沿用后台的全市场扫描。09:25–09:30 核对竞价结果（那几分钟全市场扫描照常在跑，只认 09:25 撮合之后的报价）。
 * 收盘仅在有未完成规则时补扫，completed_at 不代表拿到了收盘报价。
 */
export async function samplePersonalMarket(ctx: ServiceContext, signal: AbortSignal, clock = () => new Date(), scan = tickMarket) {
  let now = clock();
  const { day, hm } = clockOf(now);
  const close = hm >= "15:00";
  const auction = inAuctionCheck(hm);
  if (idleAt(hm) || (close && hm < "15:01")) return;
  const cal = cachedCalendar(ctx.dataRoot, day, hm)?.facts;
  if (!cal?.is_today_trading_day || cal.last_trading_day !== day || !cal.previous_trading_day || cal.previous_trading_day >= day) return;
  const previousDay = cal.previous_trading_day;
  const round = (): WatchRound => ({ now, close, ...(auction ? { auction } : {}), previousDay, universe: themeCatalog(ctx, previousDay),
    scannedAt: marketScanMeta(ctx).completed_at, quotes: marketQuotes(ctx) });
  if (!close) {
    await samplePersonalWatches(ctx, round(), signal);
    return;
  }
  const coord = coordination(ctx.dataRoot);
  await runHolding(coord, "personal-watch-close", async () => {
    const window = day + CLOSE_WINDOWS.filter(t => t <= hm).at(-1);
    const attempted = await coord.getFlag("personal-watch-scan") === window;
    // 先用已有行情核对。只要有一套缺项，每个窗口至多追加一轮扫描，重启后仍可继续。
    const missing = await samplePersonalWatches(ctx, round(), signal, attempted && hm >= FINAL_CLOSE);
    if (!missing || attempted || signal.aborted) return;
    await scan(ctx, signal, true);
    now = clock();
    if (clockOf(now).day !== day || signal.aborted) return;
    await coord.setFlag("personal-watch-scan", window, 60 * 60_000);
    await samplePersonalWatches(ctx, round(), signal);
  });
}

/** 只跟随后台进程的盯盘常备（watch_warm）。页面请求不触发扫描和写入，核对慢也不挡下一轮盯盘读数。 */
const running = new Map<string, { key: string; busy: boolean }>();
export function schedulePersonalWatches(ctx: ServiceContext, signal: AbortSignal) {
  const root = ctx.dataRoot;
  const { day, hm } = clockOf(new Date());
  if (idleAt(hm)) return;
  const state = running.get(root);
  if (signal.aborted || state?.busy) return;
  // 常备进程每几秒唤醒，按扫描去重。收盘窗口内每分钟重试未完成项。
  const key = hm >= "15:00" ? day + hm : marketScanMeta(ctx).completed_at ?? day + hm;
  if (state?.key === key) return;
  const entry = { key, busy: true };
  running.set(root, entry);
  void samplePersonalMarket(ctx, signal).catch(() => {
    if (!signal.aborted) console.error("[personal-watch] 本轮专属盯盘未完成，下一轮继续核对");
  }).finally(() => { entry.busy = false; });
}
