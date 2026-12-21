/**
 * 真实持仓「按我的模式」的卖法（`GET /view/mode_holdings`）：对还拿着的、买入时挂了我的模式的那几轮，
 * 按那个模式的卖法算出止损价、已拿几天 / 最多拿几天、今天触发了哪条卖法。
 *
 * 口径照回测引擎（backtest/tactics/engine.py，模式一律严格成交 strict）：
 * - 已拿几天 = 买入日之后有日线的交易日数（买入当天是 0，第二天是 1）；拿满「最多拿几天」那天按开盘 / 收盘到期卖。
 * - 止损线 = 成本 ×（1 − 亏多少卖%），止盈线 = 成本 ×（1 + 赚多少卖%），移动止损线 = 买入后最高价 ×（1 − 回落%）。
 *   引擎拿最低价 / 最高价和这条线的原值比（不先取整），价格又只到分，所以真正会触发的价位是：
 *   止损、移动止损向下取到分（6.91 亏 6% 的线是 6.4954，跌到 6.50 不触发、6.49 才触发），止盈向上取到分。
 * - 断板 = 收盘没封住涨停（涨停价按前一天收盘和板块涨跌幅限制算）；炸板 = 碰到涨停价没封住。
 *   严格成交下收盘后才确认的信号不按当天收盘价卖：断板（不管 same_day / observe）、炸板、断板观察期满，都是下一个交易日开盘卖。
 * - 买入当天不能卖（T+1）：当天收盘就断板 / 炸板的也是下一个交易日开盘卖，价位类卖法从第二天起才核对。
 * - 交易时段（北京时间 15:00 收盘前）当天的日线还没走完，不用它，按上一个已收盘交易日的日线算；收盘后才用当天的。
 * - 卖点的说法都带日期（按哪天的日线），不写「今天 / 明天」。
 * - 要分时、题材或自定义指标的卖法（跌破分时均价、题材退潮、自定义条件）这里不核对，照实列出来。
 *
 * 纯程序计算、不调用模型。🔴 成本、止损价都是个人数据：只在本人请求里由服务端算出、回给本人，不进 AI、不登记页面上下文，
 * 页面隐私模式下遮价位。
 */
import type { ServiceContext } from "../../service.ts";
import { dateFormat } from "../../intl_cache.ts";
import { limitRate } from "../shortline/theme_calc.ts";
import { stockDaily } from "../shortline/stock_dossier.ts";
import type { DailyBar } from "../contract/stock.ts";
import { NO_AI, STATEMENT } from "../mode_plain.ts";
import type { StoredMode } from "../tactic_modes.ts";
import { loadPresets, readStore as readTactics } from "../tactics.ts";
import { loadJournalData, computeJournal } from "./view.ts";
import { DEFAULT_FEES } from "./fees.ts";
import { planBefore, six, type ModeSource } from "./mode_check.ts";
import type { ModeSellItem, ModeSellView, SellReading } from "./mode_check_contract.ts";
export type { ModeSellItem, ModeSellView, SellReading } from "./mode_check_contract.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round2 = (v: number) => Math.round(v * 100 + 1e-9) / 100;
const EPS = 1e-6;
/** 向下线（止损、移动止损）真正会触发的价位：向下取到分；向上线（止盈）向上取到分 */
const floorCent = (v: number) => Math.floor(v * 100 + EPS * 100) / 100;
const ceilCent = (v: number) => Math.ceil(v * 100 - EPS * 100) / 100;
/** 12-21 */
const md = (day: string) => day.slice(5);

/** 北京时间此刻的日期和时分 */
export function beijingClock(now: Date): { day: string; hm: string } {
  const p = Object.fromEntries(dateFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}
/** 收盘前当天的日线没走完：去掉北京时间今天（及以后）的那根，按上一个已收盘交易日算 */
export function closedBars(bars: readonly DailyBar[], now: Date): DailyBar[] {
  const { day, hm } = beijingClock(now);
  return bars.filter((b) => b.date < day || (b.date === day && hm >= "15:00"));
}

/** 一条打法的卖法：AST 里的 exits、最多拿几天、到期按开盘还是收盘卖 */
export interface SellRules { exits: Json[]; max_hold: number | null; expire_open: boolean }
export function sellRulesOf(tactic: Json | null): SellRules {
  const exits = (Array.isArray(tactic?.exits) ? tactic.exits : []).filter(isObj);
  const hold = num(tactic?.default_hold) ?? (Array.isArray(tactic?.hold_days) && tactic.hold_days.length ? Math.max(...(tactic.hold_days as number[])) : null);
  return { exits, max_hold: hold, expire_open: tactic?.expire_at === "open" };
}

/** 收盘封没封住涨停、盘中碰没碰到涨停价（前一天收盘没有就不知道） */
function limitOf(bars: readonly DailyBar[], i: number, code: string, name: string): { zt: boolean; touched: boolean } | null {
  const prev = bars[i - 1];
  const bar = bars[i];
  if (!prev || !bar) return null;
  const up = round2(prev.close * (1 + limitRate(code, name)));
  return { zt: bar.close >= up - EPS, touched: bar.high >= up - EPS };
}

/**
 * 算一只真实持仓按模式的卖法。`bars` 是日线（老 → 新）；`cost` 是每股成本；`now` 决定当天的日线算不算数（收盘前不算）。
 */
export function sellReading(input: { code: string; name: string; cost: number; buy_day: string; bars: readonly DailyBar[]; rules: SellRules; now?: Date }): SellReading {
  const { code, name, cost, buy_day, rules } = input;
  const bars = closedBars(input.bars, input.now ?? new Date()).sort((a, b) => a.date.localeCompare(b.date));
  const exit = (t: string) => rules.exits.find((e) => e.type === t);
  const pct = (t: string) => num(exit(t)?.pct);
  const sl = pct("stop_loss"), tp = pct("take_profit"), tr = pct("trailing");
  // 引擎拿原值比；显示的是真正会触发的那个价位
  const stopLine = sl !== null && cost > 0 ? cost * (1 - sl / 100) : null;
  const targetLine = tp !== null && cost > 0 ? cost * (1 + tp / 100) : null;
  const stop_price = stopLine === null ? null : floorCent(stopLine);
  const target_price = targetLine === null ? null : ceilCent(targetLine);
  const unchecked = rules.exits.flatMap((e) => (e.type === "below_vwap" ? ["跌破分时均价卖（要当天分时，这里不核对）"]
    : e.type === "theme_fade" ? ["题材退潮卖（要题材数据，这里不核对）"]
    : e.type === "custom" ? ["自定义条件卖（这里不核对）"] : []));
  const lastIdx = bars.length - 1;
  const last = bars[lastIdx];
  const base = { stop_price, target_price, trail_price: null as number | null, max_hold: rules.max_hold, unchecked };
  if (!last || last.date < buy_day) {
    return { ...base, hold_days: last && last.date < buy_day ? 0 : null, fired: [], state: last ? "买入那天还没收盘，卖点从收盘后开始算" : "日线没取到，卖点算不了", as_of: last?.date ?? null };
  }
  const d = md(last.date);
  const NEXT_OPEN = "按规矩下一个交易日开盘卖";
  const after = bars.filter((b) => b.date > buy_day);
  const hold_days = after.length;
  // 移动止损：买入后（含买入当天）到前一天的最高价，不低于成本
  const peakBars = bars.filter((b) => b.date >= buy_day && b.date < last.date);
  const peak = Math.max(cost, ...peakBars.map((b) => b.high));
  const trailLine = tr !== null && cost > 0 ? peak * (1 - tr / 100) : null;
  const trail_price = trailLine === null ? null : floorCent(trailLine);
  const fired: string[] = [];
  const lim = limitOf(bars, lastIdx, code, name);
  const bb = exit("board_break");
  const broken = exit("limit_broken") && lim?.touched && !lim.zt ? `炸板：${d} 碰到涨停没封住，${NEXT_OPEN}` : null;
  if (last.date === buy_day) {
    // 买入当天不能卖：当天收盘就断板 / 炸板的，下一个交易日开盘卖（观察型断板从这天起开始数）
    if (bb && lim && !lim.zt && bb.when !== "watch") fired.push(`断板：${d} 收盘没封住涨停，${NEXT_OPEN}`);
    else if (broken) fired.push(broken);
  } else {
    if (stopLine !== null && last.low <= stopLine + EPS) fired.push(`亏 ${sl}% 卖：${d} 最低价跌到止损价`);
    if (trailLine !== null && last.low <= trailLine + EPS) fired.push(`从买入后最高价回落 ${tr}% 卖：${d} 最低价跌到移动止损价`);
    if (targetLine !== null && last.high >= targetLine - EPS) fired.push(`赚 ${tp}% 卖：${d} 最高价涨到止盈价`);
    let bbHit = false;
    if (bb && lim) {
      if (bb.when === "watch") {
        // 引擎：断板那天起开始观察，之后 days 个交易日都没重新涨停才卖；中间涨停就取消
        const days = num(bb.days) ?? 1;
        let run = 0;
        for (let i = lastIdx; i >= 0 && bars[i]!.date >= buy_day; i--) { const l = limitOf(bars, i, code, name); if (!l || l.zt) break; run++; }
        if (!lim.zt && run > days) { bbHit = true; fired.push(`断板：之后连续 ${days} 个交易日没重新涨停（到 ${d}），${NEXT_OPEN}`); }
      } else if (!lim.zt) {
        bbHit = true;
        fired.push(`断板：${d} 收盘没封住涨停，${NEXT_OPEN}`);
      }
    }
    if (!bbHit && broken) fired.push(broken);
    if (rules.max_hold !== null && hold_days >= rules.max_hold) {
      const at = rules.expire_open ? "开盘" : "收盘";
      fired.push(hold_days > rules.max_hold ? `到期：到 ${d} 已经超过最多拿的 ${rules.max_hold} 天` : `到期：${d} 拿满 ${rules.max_hold} 天，按${at}价卖`);
    }
  }
  if ((bb || exit("limit_broken")) && !lim) unchecked.push("断板 / 炸板（缺前一天收盘，这里没核对）");
  return { ...base, trail_price, hold_days, fired, state: fired.length ? fired.join("；") : "没到卖点", as_of: last.date };
}

/* ---------------- 视图 ---------------- */

/** 可换（测试）：日线 */
export const modeSellDeps = {
  async bars(ctx: ServiceContext, code: string, signal: AbortSignal): Promise<DailyBar[]> {
    const r = await stockDaily(ctx, { symbol: code }, signal);
    return r.bars;
  },
  /** 一条打法引用 → 战法规则（我的战法读战法库那一版，预设读预设） */
  async tactic(ctx: ServiceContext, ref: Json, signal: AbortSignal): Promise<{ name: string; tactic: Json | null }> {
    if (ref.kind === "preset") {
      const presets = await loadPresets(ctx, signal);
      const p = "error" in presets ? undefined : presets.presets.find((x) => x.id === ref.id);
      return { name: typeof p?.tactic?.name === "string" ? p.tactic.name : String(ref.id), tactic: (p?.tactic as Json | undefined) ?? null };
    }
    const store = await readTactics(ctx);
    const v = store.tactics.find((t) => t.id === ref.id)?.versions.find((x) => x.version === ref.version);
    return { name: v?.name ?? "已删除的战法", tactic: (v?.tactic as Json | undefined) ?? null };
  },
};

/** 选哪条打法的卖法：买入前一天符合名单里这只来自哪条就用哪条；不在名单里、各条卖法又不一样时用第一条并写明 */
async function rulesFor(ctx: ServiceContext, mode: StoredMode, src: ModeSource, code: string, buyDay: string, signal: AbortSignal):
Promise<{ version: number; name: string; strategy: string | null; rules: SellRules | null; note: string | null }> {
  const plan = planBefore(buyDay, src.records.get(mode.id) ?? [], src.books.get(mode.id) ?? null);
  const v = ("version" in plan ? mode.versions.find((x) => x.version === plan.version) : undefined) ?? mode.versions.at(-1)!;
  const strategies = v.spec.strategies.filter((s) => s.enabled !== false);
  if (!strategies.length) return { version: v.version, name: v.name, strategy: null, rules: null, note: "这个模式没有启用的打法" };
  const hit = "plan" in plan ? (Array.isArray(plan.plan.candidates) ? plan.plan.candidates : []).filter(isObj).find((c) => six(String(c.code ?? "")) === six(code)) : undefined;
  const loaded = await Promise.all(strategies.map((s) => modeSellDeps.tactic(ctx, s.ref as Json, signal)));
  const idx = hit ? num(hit.strategy) : null;
  const chosen = idx !== null && v.spec.strategies[idx] ? strategies.indexOf(v.spec.strategies[idx]!) : -1;
  if (chosen >= 0) return { version: v.version, name: v.name, strategy: loaded[chosen]!.name, rules: sellRulesOf(loaded[chosen]!.tactic), note: null };
  const same = loaded.every((x) => JSON.stringify(sellRulesOf(x.tactic)) === JSON.stringify(sellRulesOf(loaded[0]!.tactic)));
  return {
    version: v.version, name: v.name, strategy: loaded[0]!.name, rules: sellRulesOf(loaded[0]!.tactic),
    note: same || loaded.length === 1 ? null : `这只不在买入前一天的符合名单里，按第一条打法「${loaded[0]!.name}」的卖法算`,
  };
}

export async function modeHoldingsView(ctx: ServiceContext, _query: Record<string, string>, signal: AbortSignal): Promise<ModeSellView> {
  const d = await loadJournalData(ctx);
  const src = d.modes!;
  const { rows } = computeJournal(d, d.settings.fees ?? DEFAULT_FEES);
  const open = rows.filter((r) => r.kind === "episode" && r.episode && !r.episode.closed && r.episode.open_shares > 0 && r.mode_id);
  const items = await Promise.all(open.map(async (r): Promise<ModeSellItem> => {
    const ep = r.episode!;
    const head = { key: r.key, symbol: r.symbol, name: r.name, buy_day: ep.first_buy, mode_id: r.mode_id! };
    const mode = src.modes.find((m) => m.id === r.mode_id) ?? null;
    if (!mode) {
      return { ...head, mode_name: null, version: null, strategy: null, stop_price: null, target_price: null, trail_price: null, hold_days: null, max_hold: null,
        fired: [], state: "挂的模式已经不在了", unchecked: [], as_of: null, note: null };
    }
    const pick = await rulesFor(ctx, mode, src, r.symbol, ep.first_buy, signal);
    const meta = { mode_name: pick.name, version: pick.version, strategy: pick.strategy, note: pick.note };
    if (!pick.rules) {
      return { ...head, ...meta, stop_price: null, target_price: null, trail_price: null, hold_days: null, max_hold: null, fired: [], state: "卖法读不到", unchecked: [], as_of: null };
    }
    const bars = await modeSellDeps.bars(ctx, r.symbol, signal).catch((): DailyBar[] => []);
    return { ...head, ...meta, ...sellReading({ code: r.symbol, name: r.name, cost: ep.avg_cost, buy_day: ep.first_buy, bars, rules: pick.rules }) };
  }));
  return { items, statement: STATEMENT, computed_by: NO_AI };
}
