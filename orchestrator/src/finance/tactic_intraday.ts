/**
 * 分时模式。仅通过交易模式页触发，Python 只收到虚拟参数。独立保存最近一次
 * 完整组合、单组试算和盘中模拟。取消、失败或服务重启不覆盖旧结果。
 */
import type { Release } from "../coordination.ts";
import type { ServiceContext } from "../service.ts";
import { redact } from "../service_redact.ts";
import { userStore } from "../user_store.ts";
import {
  DAY_RE, INTERRUPTED, QUICK_TIMEOUT_MS, SLOTS_FULL, acquireRunSlot, fail, heldRunId, holdRun, inFlight,
  newRunId, panelStamp, requestCancel, sharedCoord, tacticsCodeStamp, tacticsDeps, tacticsLimits, userCoord, watchCancel, why,
} from "./tactics.ts";

type Json = Record<string, unknown>;
type Kind = "run" | "live" | "solo" | "prepare";
type Progress = { day: string; done: number; total: number };
interface Pending {
  run_id: string; version: number; kind: Kind; started_at: string;
  solo?: number; progress?: Progress;
}
interface AccountView {
  ok: true; running: Pending | null; version: number; settings: Settings | null; error: string | null; errorKind?: Kind;
  last_run: Json | null; last_live: Json | null; last_solo: Json | null;
}
interface Account {
  schema: 1; version: number; settings: Settings | null; running: Pending | null; error: string | null; errorKind?: Kind;
  reports: Partial<Record<"run" | "live" | "solo", string>>;
}
type Settings = ReturnType<typeof checkSettings>;

const DOC = "tactic-intraday";
const HOLD = "tactics/intraday-job";
const cancelFlag = (id: string) => `tactics/intraday-cancel/${id}`;
const progressFlag = (id: string) => `tactics/intraday-progress/${id}`;
/** 单组补齐沿用组合的取数流程，结果和失败提示始终留在单组页。 */
const resultKind = (pending: Pending): Kind => pending.solo === undefined ? pending.kind : "solo";
const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const day = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

function checkSettings(s: unknown) {
  if (!object(s)) fail("请提供分时模式设置");
  if (!day(s.start) || !day(s.end) || s.start > s.end) fail("请检查起止交易日和日期顺序");
  if (s.end > today()) fail("不能选择未来日期");
  const bounded = (v: unknown, lo: number, hi: number, label: string, integer = false) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v))) {
      fail(`${label}要在 ${lo} 到 ${hi} 之间${integer ? "，请填整数" : ""}`);
    }
    return v;
  };
  if (!Array.isArray(s.scales) || s.scales.length !== 4) fail("请填四组战法的资金倍率");
  const scales = s.scales.map(v => v === 0 ? 0 : bounded(v, 0.5, 1.5, "战法倍率"));
  if (!scales.some(Boolean)) fail("请至少启用一组战法");
  if (typeof s.add !== "boolean") fail("请确认是否允许加仓");
  if (s.addTypes !== undefined && (!Array.isArray(s.addTypes) || s.addTypes.length !== 3 ||
    s.addTypes.some(v => typeof v !== "boolean") || !s.addTypes.some(Boolean))) fail("请检查三类加仓开关");
  if (s.slippageBps !== undefined && bounded(s.slippageBps, 5, 30, "单边滑点", true) % 5 !== 0) {
    fail("单边滑点每档 5 个基点");
  }
  const target = bounded(s.target, 30, 65, "晋级目标（%）");
  return {
    start: s.start, end: s.end, capital: bounded(s.capital, 10_000, 100_000_000, "模拟资金（元）"), scales,
    cap: bounded(s.cap, 30, 65, "建仓上限（%）"), target,
    addCap: bounded(s.addCap, Math.max(45, target), 75, "加仓上限（%）"), add: s.add,
    review: bounded(s.review, 945, 955, "复核时间", true), slots: bounded(s.slots, 1, 5, "持仓只数", true),
    ...(s.addTypes !== undefined && { addTypes: s.addTypes }),
    ...(s.slippageBps !== undefined && { slippageBps: s.slippageBps }),
  };
}

function parse(body: string | null): Account {
  if (body === null) return { schema: 1, version: 0, settings: null, running: null, error: null, reports: {} };
  const v = JSON.parse(body);
  if (v?.schema !== 1 || !Number.isInteger(v.version) || !object(v.reports)) fail("分时模式存档无法识别，请先检查存档");
  return v;
}
const read = async (ctx: ServiceContext) => parse((await userStore(ctx.dataRoot).docs.get(DOC, "account"))?.body ?? null);
/** 自己存过的分时设置（模式页「规矩」照它说）；没存过、读不了是 null */
export async function intradaySettingsOf(ctx: ServiceContext): Promise<Record<string, unknown> | null> {
  try { const s = (await read(ctx)).settings; return s && typeof s === "object" ? s as unknown as Record<string, unknown> : null; } catch { return null; }
}
function update<T>(ctx: ServiceContext, fn: (account: Account) => T) {
  return userStore(ctx.dataRoot).docs.update(DOC, "account", body => {
    const account = parse(body);
    const result = fn(account);
    return { body: JSON.stringify(account), result };
  });
}

function progress(raw: string | null): Progress | undefined {
  if (!raw || raw.length > 1024) return;
  try {
    const item = JSON.parse(raw);
    if (day(item?.day) && Number.isInteger(item.done) && Number.isInteger(item.total)
      && item.done >= 0 && item.done <= item.total && item.total > 0) return { day: item.day, done: item.done, total: item.total };
  } catch { /* stderr 的其他行不作为进度 */ }
}

async function accountView(ctx: ServiceContext, poll = false, retry = true): Promise<AccountView | { ok: true; running: Pending }> {
  const coord = userCoord(ctx);
  let account = await read(ctx);
  if (account.running && (await heldRunId(coord, HOLD)) !== account.running.run_id) {
    // 可能在查询占位时刚好完成。再读一次，不能用上一轮任务的失联状态替代新任务。
    const fresh = await read(ctx);
    if (fresh.running?.run_id === account.running.run_id) {
      fresh.errorKind = resultKind(fresh.running);
      fresh.running = null;
      fresh.error = INTERRUPTED;
    }
    account = fresh;
  }
  const { running, version, settings, reports } = account;
  if (running?.kind === "prepare") running.progress = progress(await coord.getFlag(progressFlag(running.run_id)));
  if (poll && running) return { ok: true, running };
  const report = async (id?: string): Promise<Json | null> => {
    if (!id) return null;
    const row = await userStore(ctx.dataRoot).docs.get(DOC, id);
    if (row) {
      try {
        const saved = JSON.parse(row.body);
        if (saved?.run_id === id && object(saved.result)) return saved;
      } catch { /* 缺损的报告不应阻塞其余两份读取或重跑 */ }
    }
    return null;
  };
  const [last_run, last_live, last_solo] = await Promise.all([report(reports.run), report(reports.live), report(reports.solo)]);
  let error = account.error;
  if ((reports.run && !last_run) || (reports.live && !last_live) || (reports.solo && !last_solo)) {
    // 可能刚好有一份旧报告被新结果替换，重读索引并保留可用的报告。
    if (retry) return accountView(ctx, poll, false);
    error ??= "上次分时结果缺失，请重新计算";
  }
  return { ok: true, version, settings, running, last_run, last_live, last_solo, error,
    ...(account.errorKind ? { errorKind: account.errorKind } : {}) };
}

function verify(result: Json, settings: Settings, live: boolean) {
  const { summary, curve } = result;
  if (typeof result.version !== "string" || !object(summary) ||
    !["ret", "dd", "final", "entries", "avg", "fees", "missing"].every(k => Number.isFinite(summary[k])) ||
    !["signals", "trades", "skips", "coverage", "warnings"].every(k => Array.isArray(result[k])) ||
    !Array.isArray(curve) || !curve.length || curve.some((row, i) => !day(row?.date) || (i && row.date <= curve[i-1].date)
      || !Number.isFinite(row.equity) || !object(row.holdings) || Object.keys(row.holdings).length > settings.slots)) {
    fail("分时结果不完整，请检查行情后重试");
  }
  if (live && (curve.at(-1).date !== today() || typeof result.asOf !== "string" || !result.asOf.startsWith(today()))) {
    fail("未取得当日行情，保留上次盘中模拟");
  }
  if (curve[0].date !== settings.start || (!live && curve.at(-1).date !== settings.end)) fail("返回的交易日与所选区间不符");
  if (summary.final !== curve.at(-1).equity || Math.abs(100 * (Number(summary.final) / settings.capital - 1) - Number(summary.ret)) > 0.01) {
    fail("分时账户和收益曲线不一致，本次结果未保存");
  }
}

async function compute(ctx: ServiceContext, pending: Pending, settings: Settings) {
  const { run_id: id, kind } = pending;
  const coord = userCoord(ctx);
  const cancel = watchCancel(coord, id, cancelFlag(id));
  let writes = Promise.resolve();
  let previous = 0;
  const onLine = (line: string) => {
    const tick = progress(line);
    if (!tick || (tick.done !== tick.total && Date.now() - previous < 500)) return;
    previous = Date.now();
    writes = writes.then(() => coord.setFlag(progressFlag(id), JSON.stringify(tick), 3_660_000)).catch(() => {});
  };
  try {
    const panel = await panelStamp(ctx);
    if (!panel) fail("历史行情正在更新，等更新结束后再计算");
    const engine = tacticsCodeStamp(ctx.repoRoot);
    const action = kind === "live" || kind === "prepare" ? kind : "backtest";
    const reply = await tacticsDeps.intraday(ctx, { action, ...settings }, {
      timeoutMs: kind === "prepare" ? 3_600_000 : tacticsLimits.minuteRunTimeoutMs, signal: cancel.signal,
      ...(kind === "prepare" ? { onLine } : {}),
    });
    if (!reply.ok) fail(why(reply));
    verify(reply.result, settings, kind === "live");
    if (await panelStamp(ctx) !== panel || tacticsCodeStamp(ctx.repoRoot) !== engine) fail("计算期间行情或规则已变化，请重新运行");
    if (cancel.signal.aborted || await coord.getFlag(cancelFlag(id)) !== null) fail("本次计算已取消");
    const report = { ...pending, kind: resultKind(pending), settings, finished_at: new Date().toISOString(), result: reply.result, panel, engine };
    const docs = userStore(ctx.dataRoot).docs;
    await docs.put(DOC, id, JSON.stringify(report));
    const previousId = await update(ctx, acc => {
      if (acc.running?.run_id !== id) return id;
      const slot = report.kind === "prepare" ? "run" : report.kind;
      const older = acc.reports[slot];
      acc.reports[slot] = id;
      acc.running = null;
      return older;
    });
    if (previousId) await docs.remove(DOC, previousId).catch(() => {});
  } catch (e) {
    await update(ctx, acc => {
      if (acc.running?.run_id !== id) return;
      acc.running = null;
      acc.error = cancel.signal.aborted ? "本次计算已取消" : e instanceof Error ? redact(e.message, 300) : "分时计算未完成";
      acc.errorKind = resultKind(pending);
    });
  } finally {
    await cancel.stop();
    await writes;
    if (kind === "prepare") await coord.clearFlag(progressFlag(id)).catch(() => {});
  }
}

async function start(ctx: ServiceContext, body: Json, kind: Kind | "save") {
  const settings = checkSettings(body.settings);
  const solo = kind === "solo" || kind === "prepare" ? body.solo : undefined;
  if (kind === "solo" || solo !== undefined) {
    if (typeof solo !== "number" || !Number.isInteger(solo) || !settings.scales[solo]) fail("请选择一组已启用的战法");
    settings.scales = settings.scales.map((n, i) => i === solo ? n : 0);
  }
  const now = new Date(), id = newRunId(now);
  const hold = await holdRun(userCoord(ctx), HOLD, id);
  if (!hold) fail("分时模式正在计算，请稍后再试", "tactic_busy");
  const locks: Release[] = [hold];
  const release = () => Promise.allSettled(locks.map(unlock => unlock()));
  let pending: Pending | null;
  try {
    if (kind !== "save") {
      const slot = await acquireRunSlot(ctx);
      if (!slot) fail(SLOTS_FULL, "tactic_busy");
      locks.push(slot);
    }
    if (kind === "prepare") {
      const writer = await sharedCoord(ctx).tryHold("tactics/intraday-prepare");
      if (!writer) fail("分时行情正在补齐，请稍后再试", "tactic_busy");
      locks.push(writer);
    }
    pending = await update(ctx, acc => {
      if (acc.version !== body.base_version) fail("分时模式已在别处更新，请刷新后重试", "tactic_conflict");
      if (solo === undefined && JSON.stringify(acc.settings) !== JSON.stringify(settings)) {
        acc.settings = settings;
        acc.version++;
      }
      acc.error = null;
      delete acc.errorKind;
      acc.running = kind === "save" ? null : { run_id: id, kind, version: acc.version, started_at: now.toISOString(),
        ...(typeof solo === "number" ? { solo } : {}) };
      return acc.running;
    });
  } catch (e) { await release(); throw e; }
  if (!pending) await release();
  else {
    // 页面切换不取消任务。落盘失败时读状态会根据占位标记显示中断，不生成虚假的成功状态。
    const job = compute(ctx, pending, settings).catch(() => {}).finally(async () => {
      await release();
      inFlight.delete(id);
    });
    inFlight.set(id, job);
  }
  return accountView(ctx);
}

export async function intradayAction(ctx: ServiceContext, body: Json, signal: AbortSignal) {
  switch (body.action) {
    case "intraday_get": return accountView(ctx, body.poll === true);
    case "intraday_save": return start(ctx, body, "save");
    case "intraday_run": return start(ctx, body, "run");
    case "intraday_live": return start(ctx, body, "live");
    case "intraday_solo": return start(ctx, body, "solo");
    case "intraday_prepare": return start(ctx, body, "prepare");
    case "intraday_status": {
      const reply = await tacticsDeps.intraday(ctx, { action: "status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
      if (!reply.ok) fail(why(reply), "tactics_unavailable");
      if (typeof reply.result.version !== "string" || !Array.isArray(reply.result.warnings) ||
        !Array.isArray(reply.result.days) || !reply.result.days.every(day)) fail("分时行情日期读取失败，请更新历史行情", "tactics_unavailable");
      return reply;
    }
    case "intraday_cancel": {
      const id = (await read(ctx)).running?.run_id;
      if (id && id === body.run_id && await heldRunId(userCoord(ctx), HOLD) === id) {
        await requestCancel(userCoord(ctx), id, cancelFlag(id), HOLD);
      }
      return accountView(ctx);
    }
    default: return fail("不支持的分时模式操作");
  }
}
