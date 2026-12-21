/**
 * 专属盯盘：自己定一个题材加一份固定名单的条件，盘中按后台这一轮全市场报价和上一交易日收盘的题材名单核对，
 * 记下首次满足、首次失效和收盘读数，发到本机提醒。规则和每天的记录只存在本机数据目录；
 * 不读取持仓、成交，不给模型或外部渠道发内容。
 */
import { randomUUID } from "node:crypto";
import { coordination, runHolding } from "../../coordination.ts";
import { localNotice } from "../../notify.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import { registerView } from "../../views.ts";
import type { PersonalWatchDay, PersonalWatchMembers, PersonalWatchPlan, PersonalWatchRule, PersonalWatchSnapshot, PersonalWatchSummary, PersonalWatchView } from "../contract/personal_watch.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { clockOf } from "./intraday.ts";
import { marketQuotes, marketScanMeta, tickMarket } from "./market_scan.ts";
import { missingSpans, personalWatchReadings, recordPersonalWatch, type WatchRecord, type WatchRound } from "./personal_watch_readings.ts";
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

function members(universe: Universe | null, code: string): PersonalWatchMembers {
  const t = universe?.themes.find(x => x.code === code);
  if (!universe || !t?.members.length) invalid("当前名单里没有这个题材，请刷新选择");
  const stocks = [...new Set(t.members)].flatMap(sym => {
    const code = sym.slice(2);
    return symbolOf(code) === sym ? [{ code, name: universe.stocks[sym]?.[0] || code }] : [];
  });
  return { theme: t.code, name: t.name, date: universe.date, stocks };
}

function planRule(ctx: ServiceContext, body: Record<string, unknown>, universe: Universe | null): PersonalWatchRule & { theme_name: string } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) invalid("计划名称请写 1 到 40 个字");
  if (!Array.isArray(body.codes) || !body.codes.length || body.codes.length > MAX_CODES) invalid(`名单需要 1 到 ${MAX_CODES} 只 A 股`);
  const codes = body.codes.map(c => typeof c === "string" ? c.trim() : "");
  if (codes.some(c => !symbolOf(c))) invalid("名单仅支持 6 位 A 股股票代码");
  if (new Set(codes).size !== codes.length) invalid("名单里有重复的股票代码，请先去重");
  if (!universe) invalid("题材名单未就绪，暂时不能保存");
  const theme = members(universe, typeof body.theme === "string" ? body.theme : "");
  const unknown = codes.filter(c => !Object.hasOwn(universe.stocks, symbolOf(c)!));
  if (unknown.length) {
    const listed = new Set(marketQuotes(ctx).map(q => q.symbol));
    const missing = unknown.filter(c => !listed.has(symbolOf(c)!));
    if (missing.length) invalid(`未在 A 股名单或最近扫描中核实：${missing.slice(0, 5).join("、")}`);
  }
  function count(value: unknown, max: number, text: string) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) invalid(`${text}请填 1 到 ${max} 的整数`);
    return value;
  }
  return { name, codes, theme: theme.theme, theme_name: theme.name, min_sealed: count(body.min_sealed, theme.stocks.length, "题材涨停家数"),
    min_up: count(body.min_up, codes.length, "名单上涨家数") };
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
      new Date(date).toISOString().slice(0, 10) !== date || date > today) invalid("请选择不晚于今天的存档日期");
}

export async function personalWatchView(ctx: ServiceContext, query: Record<string, string>, now = new Date()): Promise<PersonalWatchView> {
  const { day: today, hm } = clockOf(now);
  const date = query.date || today;
  validateDay(date, today);
  const universe = themeCatalog(ctx, today);
  const [plans, dates, rows] = await Promise.all([plansAt(ctx), datesAt(ctx), dayAt(ctx, date)]);
  const records = rows.map(row => project(row, now));
  const notes: string[] = [];
  if (!universe) notes.push("题材名单暂未就绪，准备好后可以建立计划");
  if (date !== today && !rows.length) notes.push("所选日期没有核对记录");
  if (rows.some(r => !r.close && !r.plan.stopped_at)) {
    if (date < today || hm >= "15:10") notes.push("缺少收盘核对，不能用最后一次盘中读数代替");
    else if (hm >= "15:00") notes.push("等待收盘核对");
    else if (rows.some(r => !r.plan.stopped_at && missingSpans(date, r.latest.at, now.toISOString()).length)) notes.push("核对有中断，以下为最后留存的读数");
  }
  if (date === today && plans.length && !rows.length) notes.push("今天还没有核对记录，仅在交易时段采样");
  return { today, date, dates, plans, records, universe_date: universe?.date ?? null, notice: notes.join("。") || null,
    themes: (universe?.themes ?? []).filter(t => t.members.length).map(t => ({ code: t.code, name: t.name, members: t.members.length })),
    max_plans: MAX_PLANS, max_codes: MAX_CODES };
}

export async function personalWatchAction(ctx: ServiceContext, body: Record<string, unknown>, now = new Date()): Promise<PersonalWatchView> {
  if (body.action !== "save" && body.action !== "stop") invalid("请选择保存或停止计划");
  if ((body.action === "stop" || body.id !== undefined) && (typeof body.id !== "string" || !body.id)) invalid("请选择要修改的计划");
  const { day } = clockOf(now);
  const rule = body.action === "save" ? planRule(ctx, body, themeCatalog(ctx, day)) : null;
  const write = async () => {
    const docs = userStore(ctx.dataRoot).docs;
    const plans = await plansAt(ctx);
    const old = plans.find(p => p.id === body.id);
    if (body.id && !old) throw new ServiceError("version_conflict", "计划已停用或版本已更新，请刷新");
    const active = plans.filter(p => p !== old);
    if (rule) {
      if (active.length >= MAX_PLANS) invalid(`最多同时开启 ${MAX_PLANS} 个计划，请先停止不用的计划`);
      if (active.some(p => p.theme === rule.theme && p.min_up === rule.min_up && p.min_sealed === rule.min_sealed &&
          p.codes.length === rule.codes.length && p.codes.every(c => rule.codes.includes(c)))) invalid("已有相同名单与条件的计划，重复保存会产生重复提醒");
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
  if (!done.ran) throw new ServiceError("version_conflict", "计划正在核对，请稍后重试");
  return personalWatchView(ctx, {}, now);
}

export async function personalWatchSummary(ctx: ServiceContext, now = new Date(), date?: string): Promise<PersonalWatchSummary> {
  const { day: today } = clockOf(now);
  if (date) {
    validateDay(date, today);
    return { today, date, rows: (await dayAt(ctx, date)).map(row => ({
      id: row.plan.id, name: row.plan.name, version: row.plan.version,
      at: row.latest.at, met: row.latest.met, closed: !!row.close,
      first: row.first?.at ?? null, lost: row.lost?.at ?? null,
    })) };
  }
  const plans = await plansAt(ctx);
  const rows = plans.length ? await dayAt(ctx, today) : [];
  return { today, date: today, rows: plans.map(({ id, name }) => {
    const row = rows.find(r => r.plan.id === id);
    return { id, name, at: row?.latest.at ?? null, met: row?.latest.met ?? null, closed: !!row?.close };
  }) };
}

registerView({
  id: "personal_watch", label: "专属盯盘", maxActionBytes: 8 * 1024,
  run: async (ctx, query) => query.summary === "1" ? personalWatchSummary(ctx, new Date(), query.date) : query.theme
    ? members(themeCatalog(ctx, clockOf(new Date()).day), query.theme)
    : personalWatchView(ctx, query),
  act: (ctx, body) => personalWatchAction(ctx, body),
});

/** 同一交易日、规则版本的三种提醒各有稳定编号，重复投递由收件箱再去重。 */
async function deliver(ctx: ServiceContext, row: WatchRecord) {
  for (const event of row.pending) {
    const snap = row[event]!;
    const when = clockOf(new Date(snap.at)).hms;
    const mark = event === "first" ? "首次满足" : event === "lost" ? "条件失效"
      : snap.met === null ? "收盘缺数据" : snap.met ? "收盘满足" : "收盘未满足";
    const detail = snap.met === null ? snap.reason ?? "缺数据，无法核对" :
      `题材涨停 ${snap.sealed} 家，名单中高于昨收 ${snap.up} 只${snap.reason ? "（仅计有效报价）" : ""}`;
    await localNotice(ctx.dataRoot, {
      id: `pw-${row.plan.id}-${row.date}-${event}`, job: "personal_watch", job_label: "专属盯盘",
      title: `${row.plan.theme_name} · ${mark}`, lines: [`${row.date} ${when} 核对 · ${detail}`, "按已留存行情核对自定条件，仅供复盘。"],
      link: `/watch/personal?plan=${row.plan.id}&day=${row.date}&event=${event}`,
    });
  }
  row.pending = [];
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

/** 写入证据和待投递标记后才投递。发送失败由下一轮按同一编号重试。 */
async function sampleUser(ctx: ServiceContext, round: WatchRound, read: ReturnType<typeof personalWatchReadings>, finalize: boolean) {
  const { day } = clockOf(round.now);
  const result = await runHolding(coordination(ctx.dataRoot), LOCK, async () => {
    const plans = await plansAt(ctx);
    if (!plans.length) return false;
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
      for (const row of pending) await deliver(ctx, row);
      await save();
    }
    return incomplete;
  });
  return result.ran && result.value;
}

/** 本机只有一份计划：没开着的计划就不核对。 */
export async function samplePersonalWatches(ctx: ServiceContext, round: WatchRound, signal: AbortSignal,
  finalize = clockOf(round.now).hm >= FINAL_CLOSE) {
  if (signal.aborted || !(await plansAt(ctx)).length) return false;
  return sampleUser(ctx, round, personalWatchReadings(round), finalize);
}

/** 盘中沿用后台的全市场扫描。收盘仅在有未完成计划时补扫，completed_at 不代表拿到了收盘报价。 */
export async function samplePersonalMarket(ctx: ServiceContext, signal: AbortSignal, clock = () => new Date(), scan = tickMarket) {
  let now = clock();
  const { day, hm } = clockOf(now);
  const close = hm >= "15:00";
  if (hm < "09:30" || (hm >= "11:30" && hm < "13:00") || (close && (hm < "15:01" || hm >= "15:10"))) return;
  const cal = cachedCalendar(ctx.dataRoot, day, hm)?.facts;
  if (!cal?.is_today_trading_day || cal.last_trading_day !== day || !cal.previous_trading_day || cal.previous_trading_day >= day) return;
  const previousDay = cal.previous_trading_day;
  const round = (): WatchRound => ({ now, close, previousDay, universe: themeCatalog(ctx, previousDay),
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
  if (hm < "09:30" || (hm >= "11:30" && hm < "13:00") || hm >= "15:10") return;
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
