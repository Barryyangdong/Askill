import type { ModeForm, StrategyForm } from "./modeModel";

/** 单战法回测的每日新增总预算，与 nav.NavPath 的 1/H 一致。 */
export function dailyAllowance(hold: number) {
  return hold > 0 ? percentage(10 / hold) : "—";
}

/** 仓位在配置里以总资产的十分之一为单位（5 = 50%），界面统一展示百分比。 */
export function percentage(tenths: number) {
  return Number.isFinite(tenths) ? Number((tenths * 10).toFixed(2)) + "%" : "—";
}

/** 表单里存的仓位（十分之一，文字）→ 输入框里的百分数；不是数就原样（留给服务端校验写明哪里不对） */
export function shareToPercentText(tenths: string): string {
  const t = tenths.trim();
  return t !== "" && Number.isFinite(Number(t)) ? String(Number((Number(t) * 10).toFixed(6))) : tenths;
}

/** 输入框里填的百分数 → 表单里存的仓位（十分之一，文字） */
export function percentTextToShare(percent: string): string {
  const t = percent.trim();
  return t !== "" && Number.isFinite(Number(t)) ? String(Number((Number(t) / 10).toFixed(7))) : percent;
}

/** 空仓、按默认档估算单只预算。信号、费用、整手和现金等成交约束由回测引擎计算。 */
export function allocation(
  form: Pick<ModeForm, "default_tier" | "max_holdings" | "max_per_stock">,
  active: Pick<StrategyForm, "lotEqual" | "lot">[],
) {
  const weight = Number(form.default_tier), slots = Number(form.max_holdings), cap = Number(form.max_per_stock);
  if (!active.length || !form.default_tier.trim() || !(weight >= 0 && weight <= 10)
    || !Number.isInteger(slots) || slots < 1 || slots > 50 || !(cap > 0 && cap <= 10)) return null;
  const plans = active.map(s => s.lotEqual ? weight / slots : Number(s.lot));
  if (active.some((s, i) => !s.lotEqual && !(plans[i]! > 0 && plans[i]! <= 10))) return null;
  const plan = Math.max(...plans);
  const each = Math.min(weight, cap, plan);
  const total = Math.min(weight, each * slots);
  const parts = Array.from({ length: slots }, (_, i) => Math.min(each, total - i * each)).filter(n => n > 1e-8);
  const mixed = active.some(s => s.lotEqual !== active[0]!.lotEqual || (!s.lotEqual && s.lot !== active[0]!.lot));
  return { weight, slots, cap, plan, each, total, parts, mixed };
}
