/**
 * 交易费用:成交没填费用时按费率估(移植自 VA duanxian/journal.py)。
 *
 * ⚠️ 默认费率是**能跑起来的初值,不是推荐值,也不是用户的真实费率**:各家券商佣金差得远,印花税、过户费也会随政策调整。
 *    短线换手高,费用不是小数 —— 一堆薄利交易计费后可能接近持平甚至转亏,所以宁可估出来标「估」,也不默默按 0 算。
 * ⚠️ 「我的股票」那边没填的费用按 0 算(它不估),两页同一笔的金额可能差几块钱,页面要写明。
 * 🔴 印花税、过户费随政策变过(2023-08-28 印花税减半、2022-04-29 过户费下调):用户没改过费率时按**成交日期**查
 *    `datasources/cn_equity_fees.json`(和回测引擎同一份表);用户在设置里填过的费率照旧优先。
 *    按**单项**判断:只改了佣金,印花税、过户费照样按日期查表。设置里只存用户改过的项;
 *    旧版本表单会把四项一起存,其中和初值相同的印花税、过户费读取时视为没改过(见 customFeeKeys)。
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

interface FeeRule { since: string; buy: number; sell: number }
interface FeeTable { stamp_tax: { schedule: FeeRule[] }; transfer_fee: { schedule: FeeRule[] } }
const FEE_TABLE: FeeTable = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../../../../datasources/cn_equity_fees.json", import.meta.url)), "utf8"));

/** 生效日不晚于 date 的最后一条;早于第一条按第一条(表里写明未建模);没日期按最新一条 */
function ruleOn(schedule: readonly FeeRule[], date?: string): FeeRule {
  if (!date) return schedule[schedule.length - 1]!;
  let hit = schedule[0]!;
  for (const r of schedule) if (r.since <= date) hit = r;
  return hit;
}
/** 某个成交日的法定税费率 */
export function statutoryRatesOn(date?: string): { stamp_tax_buy: number; stamp_tax_sell: number; transfer_fee: number } {
  const st = ruleOn(FEE_TABLE.stamp_tax.schedule, date), tf = ruleOn(FEE_TABLE.transfer_fee.schedule, date);
  return { stamp_tax_buy: st.buy, stamp_tax_sell: st.sell, transfer_fee: tf.sell };
}

export interface FeeConfig {
  commission_rate: number;
  commission_min: number;
  stamp_tax_rate: number;
  transfer_fee_rate: number;
  /** 用户没改过费率:印花税、过户费按成交日期查规则表(不是设置项,不存台账) */
  by_date?: boolean;
  /** 按单项:这几项按成交日期查表(用户没改过的那几项;不是设置项,不存台账) */
  dated?: Partial<Record<"stamp_tax_rate" | "transfer_fee_rate", boolean>>;
}
export type FeeKey = Exclude<keyof FeeConfig, "by_date" | "dated">;

const LATEST = statutoryRatesOn();
export const DEFAULT_FEES: FeeConfig = {
  commission_rate: 0.00025, // 佣金(双向),万 2.5
  commission_min: 5, // 单笔佣金最低(元)
  stamp_tax_rate: LATEST.stamp_tax_sell, // 印花税,只在卖出收(规则表最新一条)
  transfer_fee_rate: LATEST.transfer_fee, // 过户费(双向,规则表最新一条)
};
export const FEE_KEYS = Object.keys(DEFAULT_FEES) as FeeKey[];
/** 印花税、过户费这两项有按日期的规则表 */
export const DATED_FEE_KEYS = ["stamp_tax_rate", "transfer_fee_rate"] as const;
/**
 * 用户真正改过的费率项。存了但和初值相同的印花税 / 过户费不算(旧表单只改佣金也会把它们一起存进来,
 * 当成自定义会让按日期查表整组失效);佣金存了就算。
 */
export function customFeeKeys(raw: Partial<Record<FeeKey, unknown>>): FeeKey[] {
  return FEE_KEYS.filter((k) => raw[k] !== undefined && raw[k] !== null
    && !((DATED_FEE_KEYS as readonly string[]).includes(k) && raw[k] === DEFAULT_FEES[k]));
}
/** 用户没改过的印花税 / 过户费按成交日期估;fees_custom 没给时按 fees_default 整组判断 */
export function datedIfDefault(fees: FeeConfig, s: { fees_default: boolean; fees_custom?: readonly FeeKey[] }): FeeConfig {
  if (!s.fees_custom) return s.fees_default ? { ...fees, by_date: true } : fees;
  const dated = Object.fromEntries(DATED_FEE_KEYS.map((k) => [k, !s.fees_custom!.includes(k)]));
  return { ...fees, dated };
}
export const FEE_LABELS: Record<FeeKey, string> = {
  commission_rate: "佣金费率(双向)",
  commission_min: "单笔佣金最低(元)",
  stamp_tax_rate: "印花税(仅卖出)",
  transfer_fee_rate: "过户费(双向)",
};
/** 费率上限:万 2.5 应填 0.00025,填成 2.5 这种一看就不是费率 */
export const MAX_RATE = 0.01;

/** 一笔成交按费率估的费用(元)。填了实际费用的不走这里 */
export function estimateFee(side: "buy" | "sell", price: number, shares: number, cfg: FeeConfig, date?: string): number {
  const amt = price * shares;
  let fee = Math.max(amt * cfg.commission_rate, cfg.commission_min);
  const r = date ? statutoryRatesOn(date) : null;
  const stampDated = r && (cfg.by_date || cfg.dated?.stamp_tax_rate);
  const transferDated = r && (cfg.by_date || cfg.dated?.transfer_fee_rate);
  fee += amt * (transferDated ? r.transfer_fee : cfg.transfer_fee_rate);
  if (stampDated) fee += amt * (side === "sell" ? r.stamp_tax_sell : r.stamp_tax_buy);
  else if (side === "sell") fee += amt * cfg.stamp_tax_rate;
  return fee;
}

/**
 * 一组费率哪里不对(保存和读取共用);没问题返回 null。
 * 默认要四项都填(导入旧版完整配置时);partial = 只查填了的项(设置里只存用户改过的项,没填的用初值 / 按日期查表)。
 */
export function feeProblem(raw: Partial<Record<FeeKey, unknown>>, opts: { partial?: boolean } = {}): string | null {
  for (const k of FEE_KEYS) {
    const v = raw[k];
    if ((v === undefined || v === null) && opts.partial) continue;
    if (v === undefined || v === null) return `费率要四项都填(缺「${FEE_LABELS[k]}」),缺项不会自动用初值`;
    if (typeof v !== "number" || !Number.isFinite(v)) return `${FEE_LABELS[k]} 要是数字`;
    if (v < 0) return `${FEE_LABELS[k]} 不能是负数`;
    if (k.endsWith("_rate") && v > MAX_RATE) return `${FEE_LABELS[k]} 看起来不像费率(${v}),万 2.5 应填 0.00025`;
  }
  return null;
}
