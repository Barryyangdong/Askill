/**
 * 模式页的纯函数：表单和模式规则互转、校验错误归位、九格统计、切换条摘要、账本和次日计划的文字。
 * 配置里的仓位以总资产的十分之一为单位（5 = 50%），页面上一律显示成百分比。数字全部来自程序按规则算的回测和模拟账本，这里只排版，不改写。
 */
import {
  LOW_SAMPLE_N, fmtMoney, fmtNum, fmtPct, listedPresets, toneOf,
  type CatalogLayer, type Condition, type GateCriterion, type GateItem, type Indicator, type ModeRefInfo, type ModeRisk, type ModeRunSettings, type ModeRunSummary, type ModeSpec, type ModeStrategy, type ModeView,
  type MyTactic, type OpenGateConfig, type OpenGateReading, type PlanHolding, type PresetTactic, type RiskAction, type StrategyRef, type TacticError, type TacticOp,
} from "../lib/tactics";
import { INTRADAY_ACCOUNT, conditionToForm, formToCondition, hhmmText, hhmmValue, type Catalog, type CondForm } from "./editorModel";

export const MODE_MAX_STRATEGIES = 10;
export const MODE_MAX_TIERS = 6;
export const MODE_MAX_RISK = 6;
export const MODE_MAX_CONDITIONS = 10;

/** 只把能精确分成三段的上涨占比规则画成切换器。混合指标、跨日条件继续显示原规则。 */
export function breadthBands(spec: ModeSpec) {
  if (spec.tiers.length !== 2) return null;
  const [hot, middle] = spec.tiers;
  if (!hot || !middle) return null;
  const threshold = (conditions: Condition[]) => {
    const c = conditions[0];
    return conditions.length === 1 && c?.ind === "up_ratio" && !c.offset && c.op === ">=" && typeof c.value === "number" ? c.value : null;
  };
  const high = threshold(hot.conditions), low = threshold(middle.conditions);
  if (low === null || high === null || !(0 < low && low < high && high <= 100)) return null;
  if (spec.strategies.some(({gate}) => gate && gate.mode !== "always" && (!gate.items.length ||
    gate.items.some(c => c.ind !== "up_ratio" || c.offset || ![">=", "<"].includes(c.op) || (c.value !== low && c.value !== high))))) return null;
  return [
    { label: "普跌", range: "< " + low + "%", from: 0, cap: spec.default_tier },
    { label: "分化", range: low + "% 至不足 " + high + "%", from: low, cap: middle.weight },
    { label: "普涨", range: "≥ " + high + "%", from: high, cap: hot.weight },
  ].map(band => ({
    ...band,
    active: spec.strategies.map(({gate}) => {
      if (!gate || gate.mode === "always") return true;
      // 已确认所有条件仅在这两个切点变化，整段都与其左端点相同。
      const hit = (c: Condition) => c.op === ">=" ? band.from >= Number(c.value) : band.from < Number(c.value);
      return gate.mode === "any" ? gate.items.some(hit) : gate.items.every(hit);
    }),
  }));
}
/** 开仓判定里情绪指数、开仓打分各自最多几个分项，多空日判据和绝对规则各自最多几条 */
export const GATE_MAX_ITEMS = 12;
/** 开仓读数下面那句固定的话（Python 返回里也带着同一句，页面原样显示它；这里是读不到时的同一句） */
export const GATE_STATEMENT = "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后";

export const SIM_TAG = "模拟盘";
export const SIM_NOTE = "程序按这套规则记的虚拟账户，不是你的真实持仓";
export const MODE_FOOTNOTE = "历史统计不代表未来收益，不构成投资建议";

/** 「回撤达到 X 后 N 天不开新仓」这类规则的提醒：空仓后净值不动，回撤不会自己变小 */
export const RISK_TRAP_NOTE = "提醒：「回撤达到 X% 后 N 天不开新仓」这类规则，空仓以后总资产不再变化，回撤不会自己变小，规则会一直满足、一直不开新仓，不会自己恢复。要恢复只能改规则，或换一个开始记账日重新记。";
export const THEME_LIMIT_NOTE = "同题材上限只在本机有涨停原因快照的日子生效；没有快照的日子入选的股票没有题材，这一条不生效。";

// ------------------------------------------------------------------ 表单

export interface StrategyForm {
  key: string;
  ref: StrategyRef | null;
  enabled: boolean;
  pickAuto: boolean; pickCap: string;
  lotEqual: boolean; lot: string;
  gateMode: "always" | "all" | "any"; gate: CondForm[];
  reserve: string;
}
export interface TierForm { key: string; weight: string; conditions: CondForm[] }
/** when = intraday：每天在 at（HH:MM）那一刻按当时的价格估算账户读数，当场执行 */
export interface RiskForm { key: string; when: "close" | "intraday"; at: string; conditions: CondForm[]; action: RiskAction; value: string }
/** 情绪指数、开仓打分的一个分项：lo 读数记 0 分，hi 读数记 100 分（lo 比 hi 大 = 越小越好） */
export interface GateItemForm { key: string; ind: string; lo: string; hi: string; weight: string }
export interface GateForm {
  /** 配不配开仓判定 */
  on: boolean;
  /** 高风险时下一个交易日不开新仓 */
  enforce: boolean;
  low_min: string; high_max: string;
  emotion: GateItemForm[];
  /** 五档的四个分界 */
  tiers: string[];
  criteria: CondForm[]; long_min: string; short_max: string;
  score: GateItemForm[];
  rules: CondForm[];
  /** 默认配置没读到时：原来存的配置原样带着，保存时不动它 */
  raw: OpenGateConfig | null;
  /** 有没有默认配置可用（没有就只读） */
  editable: boolean;
}
export interface ModeForm {
  name: string;
  strategies: StrategyForm[];
  tiers: TierForm[];
  default_tier: string;
  max_holdings: string;
  max_per_stock: string;
  max_turnover_pct?: string;
  themeLimited: boolean; max_per_theme: string;
  pick_cap: string;
  take_order: "by_order" | "round_robin";
  risk: RiskForm[];
  gate: GateForm;
}

let seq = 0;
const nextKey = (p: string) => `${p}${++seq}`;
const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

export function newStrategy(ref: StrategyRef | null): StrategyForm {
  return { key: nextKey("s"), ref, enabled: true, pickAuto: true, pickCap: "", lotEqual: true, lot: "2", gateMode: "always", gate: [], reserve: "0" };
}
export const newTier = (): TierForm => ({ key: nextKey("t"), weight: "5", conditions: [] });
export const newRisk = (): RiskForm => ({ key: nextKey("r"), when: "close", at: "10:30", conditions: [], action: "no_new", value: "1" });

/** 风控规则的条件能用哪几层：收盘后判的是大盘、账户、持仓三层；盘中判的只有四个账户读数 */
export function riskLayers(when: "close" | "intraday"): readonly CatalogLayer[] {
  return when === "intraday" ? ["account"] : ["market", "account", "holding"];
}
export const riskOnly = (when: "close" | "intraday"): ((i: Indicator) => boolean) | undefined => (when === "intraday" ? (i) => INTRADAY_ACCOUNT.includes(i.id) : undefined);
/** 这个判定时点能选的动作：按持仓条件卖只在收盘后判 */
export const RISK_ACTIONS: { key: RiskAction; label: string; hint: string; intraday: boolean }[] = [
  { key: "no_new", label: "不开新仓", hint: "", intraday: true },
  { key: "reduce_to", label: "减仓到", hint: "整只卖，从浮亏最多的卖起，卖到够为止", intraday: true },
  { key: "clear_all", label: "清仓", hint: "全部卖出，当天不开新仓", intraday: true },
  { key: "sell_matched", label: "卖出满足条件的持仓", hint: "至少要一条持仓层条件；逐只持仓判，满足的那几只下一个交易日开盘卖", intraday: false },
];
export const riskActions = (when: "close" | "intraday") => RISK_ACTIONS.filter((a) => when === "close" || a.intraday);

// ------------------------------------------------------------------ 开仓判定

/** 开仓判定的判据、绝对规则能用的比较符（没有「介于」，也不取前几天） */
export const GATE_OPS: readonly TacticOp[] = [">=", "<=", ">", "<", "is"];
/** 分项只能是大盘层的数值指标；判据和绝对规则还可以是是否类 */
export const gateItemOnly = (i: Indicator): boolean => i.layer === "market" && i.type === "number" && !i.param;
export const gateRuleOnly = (i: Indicator): boolean => i.layer === "market" && (i.type === "number" || i.type === "bool") && !i.param;

const itemToForm = (g: GateItem): GateItemForm => ({ key: nextKey("g"), ind: g.ind, lo: str(g.lo), hi: str(g.hi), weight: str(g.weight) });
export const newGateItem = (ind: string): GateItemForm => ({ key: nextKey("g"), ind, lo: "", hi: "", weight: "10" });
const critToForm = (c: GateCriterion): CondForm => conditionToForm(c as Condition);

/** 模式里存的开仓判定配置（可能只写了一部分）+ 默认配置 → 表单；默认配置没读到就只读 */
export function gateToForm(config: OpenGateConfig | null | undefined, def: OpenGateConfig | null | undefined): GateForm {
  const d = def ?? null;
  const c = config ?? null;
  const pick = <T,>(mine: T | undefined, base: T | undefined, empty: T): T => mine ?? base ?? empty;
  const risk = pick(c?.risk, d?.risk, { low_min: 65, high_max: 35 });
  return {
    on: !!c, enforce: c?.enforce ?? false,
    low_min: str(risk.low_min), high_max: str(risk.high_max),
    emotion: pick(c?.emotion?.items, d?.emotion?.items, []).map(itemToForm),
    tiers: pick(c?.emotion?.tiers, d?.emotion?.tiers, [20, 40, 60, 80]).map((t) => str(t)),
    criteria: pick(c?.long_short?.criteria, d?.long_short?.criteria, []).map(critToForm),
    long_min: str(pick(c?.long_short?.long_min, d?.long_short?.long_min, 4)), short_max: str(pick(c?.long_short?.short_max, d?.long_short?.short_max, 1)),
    score: pick(c?.score?.items, d?.score?.items, []).map(itemToForm),
    rules: pick(c?.rules, d?.rules, []).map(critToForm),
    raw: c, editable: !!d,
  };
}

/**
 * 表单 → 模式里的开仓判定配置。没启用是 null。只把和默认配置不一样的那几块写进去（风险档和「高风险不开新仓」总是写）：
 * 没动过的块留给引擎的默认值，以后默认值调整了它跟着走，规则文字也不会把没改过的写成「自己配的」。
 */
export function gateToConfig(g: GateForm, catalog: Catalog, def: OpenGateConfig | null | undefined): OpenGateConfig | null {
  if (!g.editable) return g.raw;
  if (!g.on) return null;
  const items = (list: GateItemForm[]): GateItem[] => list.map((x) => ({ ind: x.ind, lo: num(x.lo), hi: num(x.hi), weight: num(x.weight) }));
  const crits = (list: CondForm[]): GateCriterion[] => list.map((c) => { const { ind, op, value } = formToCondition(c, catalog); return { ind, op, value }; });
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const emotion = { items: items(g.emotion), tiers: g.tiers.map(num) };
  const longShort = { criteria: crits(g.criteria), long_min: num(g.long_min), short_max: num(g.short_max) };
  const score = { items: items(g.score) };
  const rules = crits(g.rules);
  return {
    ...(same(emotion, def?.emotion) ? {} : { emotion }),
    ...(same(longShort, def?.long_short) ? {} : { long_short: longShort }),
    ...(same(score, def?.score) ? {} : { score }),
    ...(same(rules, def?.rules) ? {} : { rules }),
    risk: { low_min: num(g.low_min), high_max: num(g.high_max) },
    enforce: g.enforce,
  };
}

/** 开仓判定这一块里，挂在 prefix 上（或它下面）的错误 */
export function gateErrors(errors: readonly TacticError[], prefix: string): string[] {
  return errors.filter((e) => e.path === prefix || e.path.startsWith(`${prefix}.`) || e.path.startsWith(`${prefix}[`)).map((e) => e.message);
}

// ------------------------------------------------------------------ 开仓读数（账本和次日计划里的那一块）

export interface GateLine { label: string; value: string; sub: string; missing: boolean }
const score1 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? null : v.toFixed(1));

/** 情绪指数、多空日、开仓打分、风险档四格：都是文字和数字；算不出来写原因，不写成 0 */
export function gateLines(g: OpenGateReading): GateLine[] {
  const e = g.emotion, ls = g.long_short, sc = g.score;
  const lack = (items: { missing: boolean }[]) => `有数的分项不到一半（${items.filter((x) => !x.missing).length}/${items.length} 项有数），不出分`;
  const index = score1(e.index), value = score1(sc.value);
  // 绝对规则有一条缺数据就不出分（剩下的分项再齐也不算），原因照实写，不说成分项不够
  const unchecked = g.rules.some((x) => x.hit === null);
  return [
    { label: "情绪指数", value: index === null ? "没算出来" : `${index} 分`, sub: index === null ? lack(e.items) : `${e.tier_label ?? "—"}（五档：${e.tier_labels.join(" / ")}，分界 ${e.tiers.join(" / ")}）`, missing: index === null },
    { label: "多空日", value: ls.label ?? "判不出", sub: ls.label ? `${ls.total} 条判据满足 ${ls.met} 条${ls.unknown ? `，${ls.unknown} 条缺数据` : ""}（满足 ${ls.long_min} 条以上记多头日，${ls.short_max} 条以下记空头日）` : `${ls.unknown} 条判据缺数据，足以改变结论`, missing: !ls.label },
    { label: "开仓打分", value: value === null ? "没算出来" : `${value} 分`, sub: value === null ? (unchecked ? "绝对规则缺数据，没有核验，不出分" : lack(sc.items)) : "0 到 100，越高表示当天的盘面读数越强", missing: value === null },
    { label: "风险档", value: g.risk ? `${g.risk_label}风险` : "判不出", sub: g.blocked_text ?? (g.risk ? "按开仓打分和绝对规则分的档" : "开仓打分没算出来"), missing: !g.risk },
  ];
}

/** 读数的原值写成文字：是否类写「是 / 否」，缺的写「缺数据」 */

/**
 * 次日计划里那句：按这天收盘的读数判的开仓风险，和它拦没拦开仓。
 * `enforced` 是 Python 说的「这一次因为开仓判定拦了下一个交易日」；模式有没有配「高风险不开新仓」另由 `configured` 给（不知道就是 null）
 */
export function planGateText(pg: { unknown?: boolean; risk: "low" | "mid" | "high" | null; score: number | null; blocked: boolean; enforced: boolean }, configured: boolean | null = null): string {
  if (pg.unknown) return pg.enforced ? "开仓判定未验证 · 关键读数缺失，下一个交易日暂停新仓" : "开仓判定未验证 · 仅展示，未启用强制拦截";
  const risk = pg.risk === "low" ? "低风险" : pg.risk === "mid" ? "中风险" : pg.risk === "high" ? "高风险" : "判不出";
  const why = pg.blocked ? "绝对规则触发" : pg.score === null ? "开仓打分没算出来" : `开仓打分 ${pg.score.toFixed(1)}`;
  const effect = pg.enforced ? "模式配了「高风险不开新仓」，下一个交易日不开新仓"
    : configured === true ? "模式配了「高风险不开新仓」，这一档不拦"
      : configured === false ? "模式没有配「高风险不开新仓」，这个读数只是列出来，不影响开仓"
        : "这个读数没有拦开仓";
  return `开仓风险：${risk}（${why}）；${effect}`;
}

/** 记这本账的那个模式版本（没记过就是最新版本）有没有配「高风险不开新仓」；模式里找不到版本就是 null */
export function bookGateEnforce(mode: Pick<ModeView, "versions">, version: number | null): boolean | null {
  const v = (version === null ? undefined : mode.versions.find((x) => x.version === version)) ?? mode.versions.at(-1);
  if (!v) return null;
  return !!v.spec.open_gate?.enforce;
}

/** 新建模式的起点：一条战法都没有，仓位 50%、最多 5 只、单票 20%（配置里的仓位以总资产的十分之一为单位） */
export function emptyMode(): ModeSpec {
  return { name: "", strategies: [], tiers: [], default_tier: 5, max_holdings: 5, max_per_stock: 2, max_per_theme: null, pick_cap: 10, take_order: "by_order", risk: [], open_gate: null };
}

/** 只从可运行的版本起步，避免把已停用或版本缺失的战法带入新模式。 */
export function firstModeRef(tactics: readonly MyTactic[], presets: readonly PresetTactic[]): StrategyRef | null {
  const mine = tactics.find(t => t.enabled && t.versions.some(v => v.version === t.version && !v.problems?.length));
  if (mine) return { kind: "tactic", id: mine.id, version: mine.version };
  const preset = listedPresets(presets).find(p => p.valid);
  return preset ? { kind: "preset", id: preset.id } : null;
}

/** 引用的那个版本规则要改了才能用（条件的可选项变了等）：给出战法名；其余情况是 null */
export function brokenRef(ref: StrategyRef | null, tactics: readonly MyTactic[]): string | null {
  const v = ref?.kind === "tactic" ? tactics.find(t => t.id === ref.id)?.versions.find(x => x.version === ref.version) : null;
  return v?.problems?.length ? v.name : null;
}

export function modeSource(ref: StrategyRef | null, tactics: readonly MyTactic[], presets: readonly PresetTactic[]) {
  if (!ref) return null;
  const preset = ref.kind === "preset" ? presets.find(p => p.id === ref.id && p.valid) : null;
  const version = ref.kind === "tactic"
    ? tactics.find(t => t.id === ref.id && t.enabled)?.versions.find(v => v.version === ref.version && !v.problems?.length) : null;
  const tactic = preset?.tactic ?? version?.tactic;
  if (!tactic) return null;
  const label = version?.name ?? tactic.name;
  const source = ref.kind === "preset" ? "预设" : `v${ref.version}`;
  return { tactic, preset, name: `${label.slice(0, 28)} · ${source} 模拟` };
}

/** `gateDefault`：开仓判定的默认配置（服务端视图里带着）；没有就只读地带着原配置 */
export function specToForm(spec: ModeSpec, gateDefault?: OpenGateConfig | null): ModeForm {
  return {
    name: spec.name ?? "",
    strategies: (spec.strategies ?? []).map((s): StrategyForm => ({
      key: nextKey("s"), ref: s.ref ?? null, enabled: s.enabled !== false,
      pickAuto: s.pick_cap === "auto" || s.pick_cap === undefined, pickCap: typeof s.pick_cap === "number" ? String(s.pick_cap) : "",
      lotEqual: s.lot === "equal" || s.lot === undefined, lot: typeof s.lot === "number" ? String(s.lot) : "2",
      gateMode: s.gate?.mode ?? "always", gate: (s.gate?.items ?? []).map(conditionToForm), reserve: str(s.reserve ?? 0),
    })),
    tiers: (spec.tiers ?? []).map((t) => ({ key: nextKey("t"), weight: str(t.weight), conditions: (t.conditions ?? []).map(conditionToForm) })),
    default_tier: str(spec.default_tier),
    max_holdings: str(spec.max_holdings),
    max_per_stock: str(spec.max_per_stock),
    max_turnover_pct: str(spec.max_turnover_pct ?? null),
    themeLimited: spec.max_per_theme !== null && spec.max_per_theme !== undefined, max_per_theme: str(spec.max_per_theme ?? 2),
    pick_cap: str(spec.pick_cap),
    take_order: spec.take_order === "round_robin" ? "round_robin" : "by_order",
    risk: (spec.risk ?? []).map((r) => ({
      key: nextKey("r"), when: r.when === "intraday" ? "intraday" as const : "close" as const, at: hhmmText(r.at ?? 1030) || "10:30",
      conditions: (r.conditions ?? []).map(conditionToForm), action: r.action, value: str(r.value ?? (r.action === "no_new" ? 1 : null)),
    })),
    gate: gateToForm(spec.open_gate, gateDefault),
  };
}

/** 填的不是数就原样交给服务端，由校验写明哪里不对（不在这里悄悄改成 0） */
const num = (s: string): number => {
  const t = s.trim();
  return t !== "" && Number.isFinite(Number(t)) ? Number(t) : (t as unknown as number);
};

export function formToSpec(f: ModeForm, catalog: Catalog, gateDefault?: OpenGateConfig | null): ModeSpec {
  return {
    name: f.name.trim(),
    strategies: f.strategies.map((s): ModeStrategy => ({
      ref: s.ref as StrategyRef,
      enabled: s.enabled,
      pick_cap: s.pickAuto ? "auto" : num(s.pickCap),
      lot: s.lotEqual ? "equal" : num(s.lot),
      gate: s.gateMode === "always" ? { mode: "always", items: [] } : { mode: s.gateMode, items: s.gate.map((c) => formToCondition(c, catalog)) },
      reserve: num(s.reserve || "0"),
    })),
    tiers: f.tiers.map((t) => ({ weight: num(t.weight), conditions: t.conditions.map((c) => formToCondition(c, catalog)) })),
    default_tier: num(f.default_tier),
    max_holdings: num(f.max_holdings),
    max_per_stock: num(f.max_per_stock),
    ...(f.max_turnover_pct?.trim() ? { max_turnover_pct: num(f.max_turnover_pct) } : {}),
    max_per_theme: f.themeLimited ? num(f.max_per_theme) : null,
    pick_cap: num(f.pick_cap),
    take_order: f.take_order,
    risk: f.risk.map((r): ModeRisk => ({
      when: r.when, ...(r.when === "intraday" ? { at: hhmmValue(r.at) as number } : {}),
      conditions: r.conditions.map((c) => formToCondition(c, catalog)), action: r.action,
      ...(r.action === "clear_all" || r.action === "sell_matched" || r.value.trim() === "" ? {} : { value: num(r.value) }),
    })),
    open_gate: gateToConfig(f.gate, catalog, gateDefault),
  };
}

export function modeDirty(initial: ModeForm, current: ModeForm, catalog: Catalog, gateDefault?: OpenGateConfig | null): boolean {
  return JSON.stringify(formToSpec(initial, catalog, gateDefault)) !== JSON.stringify(formToSpec(current, catalog, gateDefault));
}

/** 数组里把第 i 项挪一位；到头了原样返回 */
export function moved<T>(list: readonly T[], i: number, delta: -1 | 1): T[] {
  const j = i + delta;
  const out = [...list];
  if (i < 0 || j < 0 || i >= out.length || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

// ------------------------------------------------------------------ 校验错误归位

/** 正好落在这个位置上的错误 */
export function errorsAt(errors: readonly TacticError[], path: string): string[] {
  return errors.filter((e) => e.path === path).map((e) => e.message);
}
/** 某组条件里第 j 条的错误（`tiers[0].conditions[1].value` 之类） */
export function condErrorsAt(errors: readonly TacticError[], base: string, j: number): string[] {
  const head = `${base}[${j}]`;
  return errors.filter((e) => e.path === head || e.path.startsWith(`${head}.`)).map((e) => e.message);
}
/** 这一块（一条战法、一档仓位、一条风控）里没有专门位置显示的错误，放在块的底部；战法自己规则里的错带上位置 */
export function blockErrors(errors: readonly TacticError[], base: string, shown: readonly string[]): string[] {
  const out: string[] = [];
  for (const e of errors) {
    if (e.path !== base && !e.path.startsWith(`${base}.`)) continue;
    const rest = e.path.slice(base.length + 1);
    if (shown.some((s) => rest === s || rest.startsWith(`${s}[`))) continue;
    out.push(rest.startsWith("tactic") ? `这条战法自己的规则没通过校验（${rest.slice(7) || "整体"}）：${e.message}` : e.message);
  }
  return out;
}
const PLACED = /^(name|default_tier|max_holdings|max_per_stock|max_turnover_pct|max_per_theme|pick_cap|take_order|strategies|tiers|risk|open_gate)(\[|\.|$)/;
/** 页面上没有对应位置的错误：放在最上面，带上原始位置 */
export function looseModeErrors(errors: readonly TacticError[]): TacticError[] {
  return errors.filter((e) => !PLACED.test(e.path));
}

// ------------------------------------------------------------------ 战法引用

export interface RefChoice { key: string; ref: StrategyRef; label: string; disabled: boolean; note: string }
export const refKey = (ref: StrategyRef | null): string => (!ref ? "" : ref.kind === "preset" ? `preset:${ref.id}` : `tactic:${ref.id}@${ref.version}`);

/** 能选进模式的战法：我的战法（每条的最新版本；模式里已经钉住的旧版本也列出来）和预设 */
export function refChoices(tactics: readonly MyTactic[], presets: readonly PresetTactic[], current: StrategyRef | null): { mine: RefChoice[]; presets: RefChoice[] } {
  const mine: RefChoice[] = [];
  for (const t of tactics) {
    mine.push({ key: `tactic:${t.id}@${t.version}`, ref: { kind: "tactic", id: t.id, version: t.version }, label: `${t.name} v${t.version}${brokenRef({ kind: "tactic", id: t.id, version: t.version }, tactics) ? "（规则要改）" : t.enabled ? "" : "（已停用）"}`, disabled: false, note: "" });
    if (current?.kind === "tactic" && current.id === t.id && current.version !== t.version) {
      const old = t.versions.find((v) => v.version === current.version);
      mine.push({ key: refKey(current), ref: current, label: `${old?.name ?? t.name} v${current.version}（旧版本）`, disabled: false, note: "" });
    }
  }
  if (current?.kind === "tactic" && !tactics.some((t) => t.id === current.id)) mine.push({ key: refKey(current), ref: current, label: "已删除的战法", disabled: true, note: "" });
  return {
    mine,
    presets: listedPresets(presets, current ? [current] : []).map((p) => ({ key: `preset:${p.id}`, ref: { kind: "preset" as const, id: p.id }, label: `${p.tactic.name}（${p.archived ? "旧版预设" : "预设"}）`, disabled: !p.valid, note: p.valid ? "" : "这条预设没通过校验" })),
  };
}

export function refStateText(r: ModeRefInfo): { text: string; warn: boolean } {
  if (r.state === "deleted") return { text: r.in_trash ? "战法在回收区，恢复它才能跑" : "战法已删除，模式跑不了", warn: true };
  if (r.state === "missing_version") return { text: `没有 v${r.version} 这个版本`, warn: true };
  if (r.state === "disabled") return { text: "战法已停用，不参与", warn: true };
  if (r.state === "invalid") return { text: r.fixed ? `v${r.version} 的规则要改，战法库里已有改好的 v${r.latest_version}` : "规则要改了才能用", warn: true };
  if (r.state === "stale") return { text: `战法已有 v${r.latest_version}，模式还用 v${r.version}`, warn: true };
  if (!r.enabled) return { text: "模式里没启用", warn: false };
  return { text: "", warn: false };
}
export const refVersionText = (r: Pick<ModeRefInfo, "kind" | "version">): string => (r.kind === "preset" ? "预设" : r.version === null ? "—" : `v${r.version}`);

// ------------------------------------------------------------------ 概览

export interface ModeCell { label: string; value: string; tone?: string; muted?: boolean }
const NINE = ["胜率", "盈亏比", "笔数", "累计收益", "最大回撤", "初始资金", "期末资金", "最大单笔盈利", "最大单笔亏损"] as const;

/** 九格：最近一次回测。没回测过、在跑、没跑成、样本不足各写各的，不写成 0 */
export function modeCells(run: ModeRunSummary | null, running = false): ModeCell[] {
  const all = (value: string): ModeCell[] => NINE.map((label) => ({ label, value, muted: true }));
  if (running || run?.status === "running") return all("回测中");
  if (!run) return all("未回测");
  if (run.status === "cancelled") return all("已取消");
  if (run.status !== "done" || !run.stats) return all("没跑成");
  const s = run.stats, c = run.capital;
  const miss = (v: number | null | undefined, text: string, tone?: string): Omit<ModeCell, "label"> => (v === null || v === undefined ? { value: "没算出来", muted: true } : { value: text, tone });
  const noSample: Omit<ModeCell, "label"> = { value: "没有成交", muted: true };
  const low = `样本不足 ${LOW_SAMPLE_N} 笔`;
  return [
    { label: "胜率", ...(s.n === 0 ? noSample : miss(s.win_rate, fmtPct(s.win_rate, 1))) },
    { label: "盈亏比", ...(s.n === 0 ? noSample : s.profit_loss_ratio === null ? { value: s.low_sample ? low : (s.profit_loss_ratio_reason ?? "没算出来"), muted: true } : { value: fmtNum(s.profit_loss_ratio) }) },
    { label: "笔数", value: String(s.n) },
    { label: "累计收益", ...miss(c?.total_return_pct, fmtPct(c?.total_return_pct, 2, true), toneOf(c?.total_return_pct)) },
    { label: "最大回撤", ...miss(c?.max_drawdown_pct, c?.max_drawdown_pct ? `-${fmtPct(Math.abs(c.max_drawdown_pct))}` : fmtPct(0), c?.max_drawdown_pct ? "text-down" : "text-1") },
    { label: "初始资金", ...miss(c?.initial, fmtMoney(c?.initial)) },
    { label: "期末资金", ...miss(c?.final, fmtMoney(c?.final)) },
    { label: "最大单笔盈利", ...(s.n === 0 ? noSample : miss(s.max_gain, fmtPct(s.max_gain, 2, true), toneOf(s.max_gain))) },
    { label: "最大单笔亏损", ...(s.n === 0 ? noSample : miss(s.max_loss, fmtPct(s.max_loss, 2, true), toneOf(s.max_loss))) },
  ];
}

/** 切换条里的一行：名称后面跟最近一次回测的胜率和盈亏比，或者为什么没有 */
export function modeBrief(m: Pick<ModeView, "last_run" | "running">): { text: string; winRate: string | null; ratio: string | null } {
  const run = m.last_run;
  if (m.running || run?.status === "running") return { text: "回测中", winRate: null, ratio: null };
  if (!run) return { text: "未回测", winRate: null, ratio: null };
  if (run.status === "cancelled") return { text: "上次已取消", winRate: null, ratio: null };
  if (run.status !== "done" || !run.stats) return { text: "上次没跑成", winRate: null, ratio: null };
  if (run.stats.n === 0) return { text: "没有成交", winRate: null, ratio: null };
  return { text: "", winRate: run.stats.win_rate === null ? null : fmtPct(run.stats.win_rate, 1), ratio: run.stats.profit_loss_ratio === null ? null : fmtNum(run.stats.profit_loss_ratio) };
}

/** 这个模式的风控规则里有没有「按账户回撤判」的：有就要提醒空仓后不会自己恢复 */
export function hasDrawdownRule(spec: Pick<ModeSpec, "risk">): boolean {
  return (spec.risk ?? []).some((r) => (r.conditions ?? []).some((c) => c.ind === "acct_drawdown_pct"));
}

// ------------------------------------------------------------------ 账本与次日计划

/** 持仓计划里的最晚卖出日：未来的交易日历是推算的，带「约」 */
export function latestSellText(h: Pick<PlanHolding, "latest_sell_date" | "latest_sell_date_estimated" | "latest_sell_text">): string {
  if (!h.latest_sell_date) return h.latest_sell_text || "没有最长持有期限";
  return h.latest_sell_date_estimated ? `约 ${h.latest_sell_date}` : h.latest_sell_date;
}

/** 移动止损的触发价按到今天为止的最高价算，明天创了新高会跟着变：标「估」。止损、止盈的价位由买入价定死，不标 */
export function sellConditionText(c: { type: string; price: number | null; text: string }): { text: string; estimated: boolean } {
  return { text: c.text, estimated: c.type === "trailing" && c.price !== null };
}

/** 持有天数：买入当天是 0，写成「当天买入」，不写「第 0 天」 */
export const holdDayText = (days: number): string => (days <= 0 ? "当天买入" : `持有第 ${days} 天`);

/** 「出自哪条战法哪个版本」 */
export function sourceText(x: { strategy_name: string; strategy_id: string | null; strategy_version: number | null }): string {
  // Python 给我的战法起的名字已经带「（v3）」，不再补一遍版本号
  const named = /（v\d+）$/.test(x.strategy_name);
  return `${x.strategy_name} ${x.strategy_version !== null ? (named ? "" : `v${x.strategy_version}`) : x.strategy_id?.startsWith("preset:") ? "预设" : ""}`.trim();
}

/** 开始记账日的默认值：面板最后一天往前一个月（不早于面板第一天） */
export function defaultBookStart(panel: { first: string | null; last: string | null } | null): string {
  if (!panel?.last) return "";
  const [y, m, d] = panel.last.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - 1;
  const ny = Math.floor(total / 12), nm = total % 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const day = `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, dim)).padStart(2, "0")}`;
  return panel.first && day < panel.first ? panel.first : day;
}

/** 启用记账的表单能不能交：返回原因，能交是 null */
export function bookStartProblem(start: string, capital: number, panel: { first: string | null; last: string | null } | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return "开始记账日要填";
  if (!panel?.first || !panel.last) return "本机还没有能用的面板数据，账本记不了";
  if (start < panel.first) return `本机数据从 ${panel.first} 起，开始记账日不能更早`;
  if (start > panel.last) return `本机数据只到 ${panel.last}，开始记账日不能更晚`;
  if (!(capital >= 10000 && capital <= 1e9)) return "初始资金在 1 万到 10 亿之间";
  return null;
}

const RISK_ACTION_TEXT: Record<string, string> = { no_new: "不开新仓", clear_all: "清仓", reduce_to: "减仓", sell_matched: "卖出满足条件的持仓" };
/** 逐日流水里一条风控触发写成一句：有服务端给的文字就用它，没有就按动作拼 */
export function stepRiskText(r: { rule: number; action: RiskAction | "unverified"; text?: string; sell?: string[]; when?: string; at?: number | null }): string {
  if (r.text && (r.rule < 0 || r.text.includes(`风控 ${r.rule + 1}`))) return r.text;
  if (r.text) return `风控 ${r.rule + 1}：${r.text}`;
  const when = r.when === "intraday" && r.at ? `盘中 ${hhmmText(r.at)} ` : "";
  return `风控 ${r.rule + 1} ${when}触发：${RISK_ACTION_TEXT[r.action] ?? r.action}${r.sell?.length ? `，卖出 ${r.sell.length} 只` : ""}`;
}


/** 仅接受本人的确切版本或目录中可用的预设，外部链接只能创建未保存草稿。 */
export function singleModeDraft(params: URLSearchParams, tactics: readonly MyTactic[], presets: readonly PresetTactic[], defaults: ModeRunSettings) {
  const id = params.get("simulate") ?? "";
  const version = params.get("version");
  const ref: StrategyRef = id.startsWith("preset:") ? { kind: "preset", id: id.slice(7) }
    : { kind: "tactic", id, version: Number(version) };
  const selected = modeSource(ref, tactics, presets);
  if (!selected || (ref.kind === "tactic" && String(ref.version) !== version)) {
    return { error: ref.kind === "preset" ? "预设不存在或尚未通过校验，请重新选择战法。" : "这个版本不存在、已停用，或规则要改了才能用，请重新选择战法。" } as const;
  }
  const months = Number(params.get("months"));
  const start = params.get("start"), end = params.get("end");
  const range = months === 3 || months === 6 || months === 12 || months === 24 ? { months: months as 3 | 6 | 12 | 24 }
    : start && end && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start <= end
      ? { start, end } : defaults.range;
  const number = (key: "commission_bps" | "slippage_pct" | "oos_ratio", max: number) => {
    const raw = params.get(key);
    return raw?.trim() && Number(raw) >= 0 && Number(raw) <= max ? Number(raw) : defaults[key];
  };
  const settings: ModeRunSettings = { range, capital: defaults.capital, commission_bps: number("commission_bps", 30),
    slippage_pct: number("slippage_pct", 2), oos_ratio: number("oos_ratio", 0.5) };
  const initial: ModeSpec = { ...emptyMode(), name: selected.name, strategies: [
    { ref, enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0 },
  ] };
  return { initial, settings, title: "新建模式 · 严格执行 · 复权" } as const;
}

/** 加回来源模式只会打开草稿。引用明确的战法版本，并保留原模式资金、优先顺序和风控。 */
export function appendStrategy(mode: ModeView | undefined, incoming: ModeStrategy) {
  const spec = mode?.versions.at(-1)?.spec;
  if (!mode || mode.example || !spec) return { error: "找不到可编辑的来源模式，请重新选择。" };
  const ref = incoming.ref;
  if (spec.strategies.some(({ref: old})=> old.kind === ref.kind && old.id === ref.id &&
    (ref.kind === "preset" || (old.kind === "tactic" && ref.version === old.version)))) {
    return { error: "这个版本的战法已在模式中，可在交易规则里查看或调整。" };
  }
  if (spec.strategies.length >= MODE_MAX_STRATEGIES) return {error: "模式已满，最多可用 " + MODE_MAX_STRATEGIES + " 条战法。"};
  return { initial: { ...spec, strategies: [...spec.strategies, incoming] } };
}
