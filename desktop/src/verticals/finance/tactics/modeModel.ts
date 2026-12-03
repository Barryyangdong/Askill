/**
 * 模式页的纯函数：表单和模式规则互转、校验错误归位、九格统计、切换条摘要、账本和次日计划的文字。
 * 「成」= 总资产的十分之一。数字全部来自程序按规则算的回测和模拟账本，这里只排版，不改写。
 */
import {
  LOW_SAMPLE_N, fmtMoney, fmtNum, fmtPct, toneOf,
  type ModeBookSummary, type ModeRefInfo, type ModeRisk, type ModeRunSummary, type ModeSpec, type ModeStrategy, type ModeView,
  type MyTactic, type PlanHolding, type PresetTactic, type RiskAction, type StrategyRef, type TacticError,
} from "../lib/tactics";
import { conditionToForm, formToCondition, type Catalog, type CondForm } from "./editorModel";

export const MODE_MAX_STRATEGIES = 8;
export const MODE_MAX_TIERS = 6;
export const MODE_MAX_RISK = 6;
export const MODE_MAX_CONDITIONS = 6;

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
export interface RiskForm { key: string; conditions: CondForm[]; action: RiskAction; value: string }
export interface ModeForm {
  name: string;
  strategies: StrategyForm[];
  tiers: TierForm[];
  default_tier: string;
  max_holdings: string;
  max_per_stock: string;
  themeLimited: boolean; max_per_theme: string;
  pick_cap: string;
  take_order: "by_order" | "round_robin";
  risk: RiskForm[];
}

let seq = 0;
const nextKey = (p: string) => `${p}${++seq}`;
const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

export function newStrategy(ref: StrategyRef | null): StrategyForm {
  return { key: nextKey("s"), ref, enabled: true, pickAuto: true, pickCap: "", lotEqual: true, lot: "2", gateMode: "always", gate: [], reserve: "0" };
}
export const newTier = (): TierForm => ({ key: nextKey("t"), weight: "5", conditions: [] });
export const newRisk = (): RiskForm => ({ key: nextKey("r"), conditions: [], action: "no_new", value: "1" });

/** 新建模式的起点：一条战法都没有，仓位 5 成、最多 5 只、单票 2 成 */
export function emptyMode(): ModeSpec {
  return { name: "", strategies: [], tiers: [], default_tier: 5, max_holdings: 5, max_per_stock: 2, max_per_theme: null, pick_cap: 10, take_order: "by_order", risk: [] };
}

export function specToForm(spec: ModeSpec): ModeForm {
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
    themeLimited: spec.max_per_theme !== null && spec.max_per_theme !== undefined, max_per_theme: str(spec.max_per_theme ?? 2),
    pick_cap: str(spec.pick_cap),
    take_order: spec.take_order === "round_robin" ? "round_robin" : "by_order",
    risk: (spec.risk ?? []).map((r) => ({ key: nextKey("r"), conditions: (r.conditions ?? []).map(conditionToForm), action: r.action, value: str(r.value ?? (r.action === "no_new" ? 1 : null)) })),
  };
}

/** 填的不是数就原样交给服务端，由校验写明哪里不对（不在这里悄悄改成 0） */
const num = (s: string): number => {
  const t = s.trim();
  return t !== "" && Number.isFinite(Number(t)) ? Number(t) : (t as unknown as number);
};

export function formToSpec(f: ModeForm, catalog: Catalog): ModeSpec {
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
    max_per_theme: f.themeLimited ? num(f.max_per_theme) : null,
    pick_cap: num(f.pick_cap),
    take_order: f.take_order,
    risk: f.risk.map((r): ModeRisk => ({
      when: "close", conditions: r.conditions.map((c) => formToCondition(c, catalog)), action: r.action,
      ...(r.action === "clear_all" || r.value.trim() === "" ? {} : { value: num(r.value) }),
    })),
  };
}

export function modeDirty(initial: ModeForm, current: ModeForm, catalog: Catalog): boolean {
  return JSON.stringify(formToSpec(initial, catalog)) !== JSON.stringify(formToSpec(current, catalog));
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
const PLACED = /^(name|default_tier|max_holdings|max_per_stock|max_per_theme|pick_cap|take_order|strategies|tiers|risk)(\[|\.|$)/;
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
    mine.push({ key: `tactic:${t.id}@${t.version}`, ref: { kind: "tactic", id: t.id, version: t.version }, label: `${t.name} v${t.version}${t.enabled ? "" : "（战法库里已停用）"}`, disabled: false, note: "" });
    if (current?.kind === "tactic" && current.id === t.id && current.version !== t.version) {
      const old = t.versions.find((v) => v.version === current.version);
      mine.push({ key: refKey(current), ref: current, label: `${old?.name ?? t.name} v${current.version}（旧版本）`, disabled: false, note: "" });
    }
  }
  if (current?.kind === "tactic" && !tactics.some((t) => t.id === current.id)) mine.push({ key: refKey(current), ref: current, label: "已删除的战法", disabled: true, note: "" });
  return {
    mine,
    presets: presets.map((p) => ({ key: `preset:${p.id}`, ref: { kind: "preset" as const, id: p.id }, label: `${p.tactic.name}（预设）`, disabled: !p.valid, note: p.valid ? "" : "这条预设没通过校验" })),
  };
}

export function refStateText(r: ModeRefInfo): { text: string; warn: boolean } {
  if (r.state === "deleted") return { text: r.in_trash ? "战法在回收区，恢复它才能跑" : "战法已删除，模式跑不了", warn: true };
  if (r.state === "missing_version") return { text: `没有 v${r.version} 这个版本`, warn: true };
  if (r.state === "disabled") return { text: "战法库里停用了，不参与", warn: true };
  if (r.state === "stale") return { text: `战法已有 v${r.latest_version}，模式还用 v${r.version}`, warn: true };
  if (!r.enabled) return { text: "模式里没启用", warn: false };
  return { text: r.kind === "preset" ? "示例参数" : "", warn: false };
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

/** 记账状态的一句话 */
export function bookBrief(book: ModeBookSummary | null): string {
  if (!book || !book.enabled) return "没在记账";
  if (book.updating) return "记账中，正在更新";
  if (!book.as_of) return "记账中，还没记出第一天";
  return `记账中，记到 ${book.as_of}`;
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
  return `${x.strategy_name} ${x.strategy_version !== null ? `v${x.strategy_version}` : x.strategy_id?.startsWith("preset:") ? "预设" : ""}`.trim();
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
