/** 只读两套个人模式的现行模拟账。流水属于交易日当天，收盘后生成的候选单独比较，不把两者配成因果。 */
import { ServiceError } from "../service.ts";
import type { BookFile } from "./tactic_modes.ts";

type Json = Record<string, unknown>;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const onDay = (book: BookFile, date: string) => {
  const step = book.steps?.[date];
  return step?.date === date ? step : null;
};
function planOn(book: BookFile, date: string) {
  const day = book.days[date];
  return day?.as_of === date && object(day.plan) && day.plan.based_on === date ? day.plan : null;
}

type Entries = Map<string, { name: string; details: string[] }>;
interface ComparedRow {
  code: string; name: string; left: string | null; right: string | null; different: boolean;
}
interface PriorCheck {
  note: string; rows: ComparedRow[] | null;
}

/**
 * 上一交易日收盘后留存的计划，和这一天当时记下的流水：两份都是当时的，规则、设置和记账程序也相同，就拿这一对核对。
 * 以后改规则、行情更正、记账程序更新让账本重算，都不影响它。缺一份、或不是同一套规则记的，返回 null。
 */
export function keptPair(book: BookFile, date: string, previous: string): { plan: Json; step: Json } | null {
  const plan = book.originals?.[previous], flow = book.kept?.[date];
  return plan && flow && object(plan.plan) && object(flow.step) && plan.source === "latest" && plan.engine && plan.engine === flow.engine
    && plan.version === flow.version && plan.fingerprint === flow.fingerprint ? { plan: plan.plan, step: flow.step } : null;
}

/** 与原账的次日复核相同，只认相邻交易日，逐笔按战法编号和信号日匹配。没有当时的那一对时，原计划、规则都没变才核对。 */
function priorSettlement(book: BookFile, date: string, previous: string) {
  const frozen = book.originals?.[previous];
  const pair = keptPair(book, date, previous);
  const plan = pair ? pair.plan : planOn(book, previous);
  const step = pair ? pair.step : onDay(book, date);
  if (!frozen || !plan || !step || (!pair && (frozen.source === "legacy" || frozen.version !== book.mode_version ||
      frozen.fingerprint !== book.fingerprint || frozen.engine !== book.engine ||
      JSON.stringify(frozen.plan) !== JSON.stringify(plan))) || !Array.isArray(plan.candidates) ||
      !Array.isArray(step.buys_list) || !Array.isArray(step.skipped_list)) return null;
  const pending = (pair ? book.originals?.[date]?.plan : planOn(book, date))?.candidates;
  const rows: Entries = new Map();
  for (const c of plan.candidates) {
    if (!object(c) || !text(c.code) || !finite(c.strategy) || !text(c.event_date)) return null;
    const matches = (item: unknown): item is Json => object(item) && item.code === c.code &&
      item.strategy === c.strategy && item.event_date === c.event_date;
    const buy = step.buys_list.find(matches);
    const skip = step.skipped_list.find(matches);
    const deferred = Array.isArray(pending) && pending.some(item => matches(item) && item.deferred === true);
    const status = buy ? ["已模拟成交", text(buy.at), buy.capacity_limited && "成交额限制"]
      : skip ? ["未成交", text(skip.reason) || "原因未留存"] : [deferred ? "顺延" : "无匹配流水，待核实"];
    const code = text(c.code);
    const row = rows.get(code) ?? { name: text(c.name), details: [] as string[] };
    row.details.push([...status, text(c.strategy_name)].filter(Boolean).join(" · "));
    rows.set(code, row);
  }
  return { rows, replay: frozen.source === "replay" };
}

function priorCheck(a: BookFile, b: BookFile, date: string): PriorCheck {
  const previous = (book: BookFile) => {
    const index = book.calendar?.indexOf(date) ?? -1;
    const day = index > 0 ? book.calendar[index - 1] : null;
    return day && day < date ? day : null;
  };
  const day = previous(a);
  if (!day || day !== previous(b)) return { note: "上一交易日缺失或两边交易日历不一致，无法衔接。", rows: null };
  const left = priorSettlement(a, date, day), right = priorSettlement(b, date, day);
  if (!left || !right) return { note: "原计划、规则或流水不完整或有变动，无法核对上日候选。", rows: null };
  const rows: ComparedRow[] = [];
  for (const [code, entry] of left.rows) {
    const match = right.rows.get(code);
    if (!match) continue;
    const l = entry.details.join(" / "), r = match.details.join(" / ");
    rows.push({ code, name: entry.name || match.name || code, left: l, right: r, different: l !== r });
  }
  return { rows, note: day + " 收盘后的共同候选 · " + (left.replay || right.replay ? "含事后回放" : "按当时留存的计划核对") };
}

function entries(book: BookFile, day: string, plans: boolean): Entries | null {
  const rows: Entries = new Map();
  const step = onDay(book, day);
  const groups: [string, unknown][] = plans ? [["候选", planOn(book, day)?.candidates]]
    : [["买入", step?.buys_list], ["卖出", step?.sells_list], ["未成交", step?.skipped_list]];
  for (const [kind, list] of groups) {
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      if (!object(item) || !text(item.code)) return null;
      const code = text(item.code);
      const row = rows.get(code) ?? { name: text(item.name), details: [] as string[] };
      const strategy = text(item.strategy_name) + (finite(item.strategy_version) ? " v" + item.strategy_version : "");
      // 在缺行情时，原账可能只有结算记录，不把这类无价格的记录说成真实可成交的卖出。
      const trade = kind === "卖出" && !finite(item.price) ? "结算（缺卖价）" : kind;
      const parts = plans
        ? [finite(item.order) ? "第 " + item.order + " 位" : "候选", text(item.buy_at), item.deferred && "顺延",
           finite(item.planned_amount) ? "计划 " + item.planned_amount.toFixed(2) + " 元" : "计划金额未留存", strategy]
        : [trade, text(item.at), finite(item.price) && item.price + " 元", finite(item.shares) && item.shares + " 股",
           text(item.reason) || (kind === "未成交" && "原因未留存"), item.capacity_limited && "成交额限制", strategy];
      row.details.push(parts.filter(Boolean).join(" · "));
      rows.set(code, row);
    }
  }
  return rows;
}

function pair(a: BookFile, b: BookFile, day: string, plans: boolean): ComparedRow[] | null {
  const left = entries(a, day, plans), right = entries(b, day, plans);
  if (!left || !right) return null;
  return Array.from(new Set([...left.keys(), ...right.keys()]), code => {
    const l = left.get(code), r = right.get(code);
    const before = l?.details.join(" / ") ?? null, after = r?.details.join(" / ") ?? null;
    return { code, name: l?.name || r?.name || code, left: before, right: after, different: before !== after };
  });
}

/** 区间从首个交易日开盘前算起。使用逐日权益在窗口内重新找峰值，不能用账本全期回撤代替。 */
function metrics(book: BookFile, dates: string[]) {
  const first = onDay(book, dates[0]);
  if (!first || !finite(first.equity) || !finite(first.day_pnl)) return null;
  const base = first.equity - first.day_pnl;
  if (base <= 0) return null;
  let peak = base, equity = base, drawdown = 0;
  for (const date of dates) {
    const value = onDay(book, date)?.equity;
    if (!finite(value)) return null;
    equity = value;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak);
  }
  return { gain: (equity / base - 1) * 100, drawdown: drawdown * 100 };
}

function side(book: BookFile, days: string[], date: string) {
  const plan = planOn(book, date);
  const saved = book.originals?.[date];
  const source = !saved ? "没有留存当时的计划" : "留存 v" + saved.version + " · " +
    (saved.source === "replay" ? "事后回放" : saved.source === "latest" ? "按当时最新行情生成" : "留存时间不明");
  const revised = saved && plan && (saved.version !== book.mode_version || saved.fingerprint !== book.fingerprint ||
    saved.engine !== book.engine || JSON.stringify(saved.plan) !== JSON.stringify(plan));
  const screening = Array.isArray(plan?.screening) ? plan.screening.filter(object) : [];
  return {
    version: book.mode_version, asOf: book.as_of, start: book.start, metrics: metrics(book, days),
    source: source + (revised ? " · 当前展示重算结果" : ""),
    reason: text(plan?.open_reason) || null,
    screening: screening.filter(row => text(row.reason) && (row.taken === 0 || Number(row.missing) > 0))
      .map(row => [text(row.name), text(row.reason)].filter(Boolean).join(" · ")),
  };
}

function datesOf(book: BookFile) {
  return [...new Set([...Object.keys(book.steps ?? {}), ...Object.keys(book.days)])]
    .filter(d => d >= book.start && !!book.as_of && d <= book.as_of && (onDay(book, d) || planOn(book, d))).sort();
}

export function compareBooks(a: BookFile, b: BookFile, end: string | undefined, limit: number) {
  const leftDates = datesOf(a), rightDates = new Set(datesOf(b));
  const dates = leftDates.filter(d => rightDates.has(d));
  if (!dates.length) throw new ServiceError("not_found", "两本账还没有共同交易日，请核对记账起点和更新进度。");
  const date = end ?? dates.at(-1)!;
  if (!dates.includes(date)) throw new ServiceError("not_found", "这天未在两本账中同时留存，请改看最新共同交易日。");
  // 补上任一账本日历里应有的中间日，防止把丢了一天的流水算成完整区间。
  const days = [...new Set([...leftDates, ...rightDates, ...(a.calendar ?? []), ...(b.calendar ?? [])])]
    .filter(d => d >= dates[0] && d <= date).sort().slice(-limit);
  const left = side(a, days, date), right = side(b, days, date);
  const warnings: string[] = [];
  const mismatch: string[] = [];
  if (a.start !== b.start) mismatch.push("记账起点");
  if (a.capital !== b.capital) mismatch.push("初始资金");
  if (a.commission_bps !== b.commission_bps || a.slippage_pct !== b.slippage_pct) mismatch.push("交易成本");
  if (a.engine !== b.engine) mismatch.push("计算版本");
  if (!a.snapshot || !b.snapshot || a.snapshot.startsWith("legacy-") || b.snapshot.startsWith("legacy-")) {
    warnings.push("行情快照不完整，无法确认同一口径。");
  } else if (a.snapshot !== b.snapshot) mismatch.push("行情快照");
  if (mismatch.length) warnings.push(mismatch.join("、") + "不同，差异不能只归因于规则。");
  if (a.as_of !== b.as_of) warnings.push("两本账更新进度不同，默认显示最近共同交易日。");
  if (!left.metrics || !right.metrics) warnings.push("区间内缺少逐日权益或起始净值，相关收益与回撤暂不计算。");

  let first: { date: string; scope: string; row: ComparedRow } | null = null;
  let missingTrades = 0, missingPlans = 0, replays = 0;
  const changes: { date: string; trades: number | null; candidates: number | null }[] = [];
  let candidates: ComparedRow[] | null = null, trades: ComparedRow[] | null = null;
  for (const day of days) {
    trades = pair(a, b, day, false);
    candidates = pair(a, b, day, true);
    if (!trades) missingTrades++;
    if (!candidates) missingPlans++;
    if (a.originals?.[day]?.source === "replay" || b.originals?.[day]?.source === "replay") replays++;
    const tradeChanges = trades?.filter(r => r.different).length ?? null;
    const planChanges = candidates?.filter(r => r.different).length ?? null;
    if (tradeChanges || planChanges) changes.push({ date: day, trades: tradeChanges, candidates: planChanges });
    const trade = trades?.find(r => r.different);
    const row = trade ?? candidates?.find(r => r.different);
    if (row && !first) first = { date: day, scope: trade ? "当日模拟流水" : "收盘后候选", row };
  }
  if (missingTrades) warnings.push(missingTrades + " 天流水明细不全，无法核对当日成交。");
  if (missingPlans) warnings.push(missingPlans + " 天未同时留存完整计划，候选差异只核对有记录的日期。");
  if (replays) warnings.push(replays + " 天至少一边留存的计划来自事后回放。");
  return { date, dates, start: days[0], count: days.length, left, right, trades, candidates, first, warnings,
    prior: priorCheck(a, b, date), changes, comparedTrades: days.length - missingTrades, comparedPlans: days.length - missingPlans };
}
