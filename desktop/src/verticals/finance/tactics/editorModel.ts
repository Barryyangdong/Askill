/**
 * 战法编辑器的表单状态：和战法 AST 互转、把校验错误挂到对应的条件上、指标选择器的分组与搜索。
 * 纯函数，不取数。对错由 Python 的 validate 说了算：这里填错了也照样转成 AST 交上去，
 * 让它逐条报回来显示在条件旁边，不在界面上另写一套校验。
 */
import type { CatalogLayer, Condition, ConditionGroup, ConditionValue, ExitRule, ExitType, Indicator, IndicatorLayer, TacticAst, TacticError, TacticOp } from "../lib/tactics";

export const LAYER_MAX = 10;
export const EXIT_MAX = 6;
export const HOLD_MAX = 6;
export const HOLD_CHOICES = [1, 2, 3, 5, 10, 20] as const;

export type LayerKey = "pool_exclude" | "timing" | "theme" | "stock";

export const LAYERS: { key: LayerKey; title: string; layer: IndicatorLayer; hint: string; hasMode: boolean }[] = [
  { key: "pool_exclude", title: "股票池剔除", layer: "stock", hint: "满足任一条就剔除", hasMode: false },
  { key: "timing", title: "择时", layer: "market", hint: "看大盘，不填就每个交易日都选", hasMode: true },
  { key: "theme", title: "择题材", layer: "theme", hint: "选股范围是「看题材」才能填；一只股票任一题材通过即可", hasMode: true },
  { key: "stock", title: "择股", layer: "stock", hint: "择股和择题材至少填一条", hasMode: true },
];

export const OP_LABEL: Record<TacticOp, string> = {
  ">=": "≥", "<=": "≤", ">": ">", "<": "<", between: "介于", is: "是", in: "属于", not_in: "不属于",
};

export const EXIT_TYPES: { type: ExitType; label: string; hint: string; hasPct: boolean }[] = [
  { type: "board_break", label: "断板卖出", hint: "当日收盘没涨停", hasPct: false },
  { type: "stop_loss", label: "止损", hint: "相对买入价", hasPct: true },
  { type: "take_profit", label: "止盈", hint: "相对买入价", hasPct: true },
  { type: "trailing", label: "移动止损", hint: "从买入后最高价回落", hasPct: true },
  { type: "limit_broken", label: "炸板卖出", hint: "触及涨停没封住，当天收盘卖", hasPct: false },
];

/** 一条条件在表单里的样子：数字框留着原始文字，转 AST 时再变成数 */
export interface CondForm {
  key: string;
  ind: string;
  op: TacticOp;
  /** 数值、下限，或文字类指标的题材词（多个用顿号或逗号隔开） */
  a: string;
  /** 「介于」的上限 */
  b: string;
  /** 是 / 否 */
  flag: boolean;
  /** 枚举多选 */
  picks: string[];
  offset: 0 | -1 | -2;
  param: string;
}

export interface GroupForm { mode: "all" | "any"; items: CondForm[] }
export interface ExitForm { type: ExitType; when: "same_day" | "observe"; pct: string }

export interface TacticForm {
  name: string;
  scope: "stock" | "theme";
  pool_exclude: CondForm[];
  timing: GroupForm;
  theme: GroupForm;
  stock: GroupForm;
  rank: { by: string; param: string; dir: "desc" | "asc"; top: string; skip_prev_selected: boolean };
  fill: { at: "open" | "close"; skip_limit_open: boolean; defer_days: string };
  exits: ExitForm[];
  hold_days: number[];
  default_hold: number;
  expire_at: "open" | "close";
  defer_on_limit_down: boolean;
}

let seq = 0;
const nextKey = () => `c${++seq}`;

export type Catalog = ReadonlyMap<string, Indicator>;
export const catalogOf = (indicators: readonly Indicator[]): Catalog => new Map(indicators.map((i) => [i.id, i]));

/** 新增战法时的起点：和 Python 的默认值一致，择股留空等用户填 */
export function emptyTactic(): TacticAst {
  return {
    name: "", scope: "stock",
    pool_exclude: [{ ind: "st", op: "is", value: true }],
    timing: { mode: "all", items: [] }, theme: { mode: "all", items: [] }, stock: { mode: "all", items: [] },
    rank: { by: "amount", dir: "desc", top: 5, skip_prev_selected: true },
    fill: { at: "open", skip_limit_open: true, defer_days: 0 },
    exits: [], hold_days: [1, 3, 5, 10], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
  };
}

const text = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : "");

export function conditionToForm(c: Condition): CondForm {
  const v = c.value;
  const list = Array.isArray(v) ? v : null;
  const numbers = c.op === "between" && list;
  const words = list && !numbers ? list.map(String) : typeof v === "string" ? [v] : [];
  return {
    key: nextKey(), ind: c.ind, op: c.op,
    a: numbers ? text(list[0]) : words.length ? words.join("、") : text(v),
    b: numbers ? text(list[1]) : "",
    flag: v === true,
    picks: words,
    offset: c.offset === -1 || c.offset === -2 ? c.offset : 0,
    param: c.param === undefined || c.param === null ? "" : String(c.param),
  };
}

/** 数字框里的文字 → 数；不是数就原样交给校验去报错 */
const numOr = (s: string): number | string => {
  const t = s.trim();
  return t !== "" && Number.isFinite(Number(t)) ? Number(t) : t;
};
export const splitWords = (s: string): string[] => s.split(/[、,，;；\s]+/).map((x) => x.trim()).filter(Boolean);

export function formToCondition(f: CondForm, catalog: Catalog): Condition {
  const ind = catalog.get(f.ind);
  let value: ConditionValue;
  if (f.op === "between") value = [numOr(f.a), numOr(f.b)] as unknown as ConditionValue;
  else if (f.op === "in" || f.op === "not_in") value = ind?.type === "enum" ? f.picks : splitWords(f.a);
  else if (f.op === "is") value = ind?.type === "bool" ? f.flag : ind?.type === "enum" ? (f.picks[0] ?? "") : f.a.trim();
  else value = numOr(f.a);
  const out: Condition = { ind: f.ind, op: f.op, value };
  if (ind?.offsets && f.offset !== 0) out.offset = f.offset;
  if (ind?.param) out.param = numOr(f.param) as number;
  return out;
}

const groupToForm = (g: ConditionGroup | undefined): GroupForm => ({ mode: g?.mode === "any" ? "any" : "all", items: (g?.items ?? []).map(conditionToForm) });

export function astToForm(t: TacticAst): TacticForm {
  return {
    name: t.name ?? "", scope: t.scope === "theme" ? "theme" : "stock",
    pool_exclude: (t.pool_exclude ?? []).map(conditionToForm),
    timing: groupToForm(t.timing), theme: groupToForm(t.theme), stock: groupToForm(t.stock),
    rank: { by: t.rank?.by ?? "amount", param: t.rank?.param === undefined ? "" : String(t.rank.param), dir: t.rank?.dir === "asc" ? "asc" : "desc", top: String(t.rank?.top ?? 5), skip_prev_selected: t.rank?.skip_prev_selected !== false },
    fill: { at: t.fill?.at === "close" ? "close" : "open", skip_limit_open: t.fill?.skip_limit_open !== false, defer_days: String(t.fill?.defer_days ?? 0) },
    exits: (t.exits ?? []).map((e) => ({ type: e.type, when: e.type === "board_break" && e.when === "observe" ? "observe" : "same_day", pct: "pct" in e ? String(e.pct) : "" })),
    hold_days: [...(t.hold_days ?? [1, 3, 5, 10])].sort((a, b) => a - b),
    default_hold: t.default_hold ?? Math.max(...(t.hold_days ?? [10])),
    expire_at: t.expire_at === "open" ? "open" : "close",
    defer_on_limit_down: t.defer_on_limit_down !== false,
  };
}

export function formToAst(f: TacticForm, catalog: Catalog): TacticAst {
  const group = (g: GroupForm): ConditionGroup => ({ mode: g.mode, items: g.items.map((c) => formToCondition(c, catalog)) });
  const rankInd = catalog.get(f.rank.by);
  const exits = f.exits.map((e): ExitRule => e.type === "board_break" ? { type: e.type, when: e.when }
    : e.type === "limit_broken" ? { type: e.type } : { type: e.type, pct: numOr(e.pct) as number });
  const hold = [...f.hold_days].sort((a, b) => a - b);
  return {
    name: f.name.trim(), scope: f.scope,
    pool_exclude: f.pool_exclude.map((c) => formToCondition(c, catalog)),
    timing: group(f.timing), theme: group(f.theme), stock: group(f.stock),
    rank: { by: f.rank.by, ...(rankInd?.param ? { param: numOr(f.rank.param) as number } : {}), dir: f.rank.dir, top: numOr(f.rank.top) as number, skip_prev_selected: f.rank.skip_prev_selected },
    fill: { at: f.fill.at, skip_limit_open: f.fill.skip_limit_open, defer_days: numOr(f.fill.defer_days) as number },
    exits, hold_days: hold,
    default_hold: hold.includes(f.default_hold) ? f.default_hold : (hold.at(-1) ?? f.default_hold),
    expire_at: f.expire_at, defer_on_limit_down: f.defer_on_limit_down,
  };
}

/** 有没有没保存的改动：比转出来的 AST，不比表单里的临时 key */
export function isDirty(initial: TacticForm, current: TacticForm, catalog: Catalog): boolean {
  return JSON.stringify(formToAst(initial, catalog)) !== JSON.stringify(formToAst(current, catalog));
}

/** 选了一个指标后这条条件的初始样子：第一个可用比较符、参数取默认值 */
export function newCondition(ind: Indicator): CondForm {
  return {
    key: nextKey(), ind: ind.id, op: ind.ops[0] ?? "is", a: "", b: "", flag: true,
    picks: [], offset: 0, param: ind.param ? String(ind.param.default) : "",
  };
}

/** 换指标：比较符不适用就换成新指标的第一个，值清空，参数取新指标的默认值 */
export function changeIndicator(c: CondForm, ind: Indicator): CondForm {
  return { ...newCondition(ind), key: c.key, op: ind.ops.includes(c.op) ? c.op : (ind.ops[0] ?? "is") };
}

export const layerItems = (f: TacticForm, key: LayerKey): CondForm[] => (key === "pool_exclude" ? f.pool_exclude : f[key].items);
export function withLayerItems(f: TacticForm, key: LayerKey, items: CondForm[]): TacticForm {
  return key === "pool_exclude" ? { ...f, pool_exclude: items } : { ...f, [key]: { ...f[key], items } };
}

// ------------------------------------------------------------------ 校验错误的落点

const condPrefix = (key: LayerKey, index: number) => (key === "pool_exclude" ? `pool_exclude[${index}]` : `${key}.items[${index}]`);
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);

/** 某一层第 index 条条件的错误 */
export function conditionErrors(errors: readonly TacticError[], key: LayerKey, index: number): string[] {
  const prefix = condPrefix(key, index);
  return errors.filter((e) => e.path === prefix || e.path.startsWith(`${prefix}.`)).map((e) => e.message);
}

/** 某个字段（或某一层整体）的错误；层整体的不含已经挂到单条条件上的 */
export function fieldErrors(errors: readonly TacticError[], path: string): string[] {
  return errors.filter((e) => (path === "pool_exclude" || path === "timing" || path === "theme" || path === "stock")
    ? (e.path === path || e.path === `${path}.mode` || e.path === `${path}.items`)
    : under(e.path, path)).map((e) => e.message);
}

const KNOWN = ["name", "scope", "pool_exclude", "timing", "theme", "stock", "rank", "fill", "exits", "hold_days", "default_hold", "expire_at", "defer_on_limit_down"];
/** 哪儿都挂不上的错误（路径不认识）：放在抽屉顶部，不能吞掉 */
export function looseErrors(errors: readonly TacticError[]): TacticError[] {
  return errors.filter((e) => !KNOWN.some((k) => under(e.path, k)));
}

// ------------------------------------------------------------------ 指标选择器

const LAYER_LABEL: Record<CatalogLayer, string> = { market: "大盘", theme: "题材", stock: "个股", account: "账户（模式的模拟账户）", holding: "持仓" };

/** 每项旁边那句数据起点：快照类写「本机从某日起」，本机没有的写明 */
export function startHint(ind: Indicator): string {
  if (!ind.available || !ind.effective_start) return "本机没有";
  if (ind.group === "sim") return "记账起就有";
  return ind.group === "pool" ? `本机从 ${ind.effective_start} 起` : `${ind.effective_start} 起`;
}

export interface IndicatorGroup { title: string; items: Indicator[] }

/** 条件能从哪几层里选指标：战法的每一层只有一层；模式的风控规则是大盘层加账户层 */
export type PickLayers = CatalogLayer | readonly CatalogLayer[];

/**
 * 某一层（或某几层）能选的指标，按层和数据来源分组；q 按名称、id、说明搜。
 * 只列指名的层：战法编辑器传的是 market / theme / stock，目录里给模式用的账户层、持仓层不会出现在战法里。
 */
export function indicatorGroups(indicators: readonly Indicator[], layer: PickLayers, q = "", only?: (i: Indicator) => boolean): IndicatorGroup[] {
  const needle = q.trim().toLowerCase();
  const hit = (i: Indicator) => !needle || i.label.toLowerCase().includes(needle) || i.id.toLowerCase().includes(needle) || i.note.toLowerCase().includes(needle);
  const groups: IndicatorGroup[] = [];
  for (const one of typeof layer === "string" ? [layer] : layer) {
    const pool = indicators.filter((i) => i.layer === one && hit(i) && (!only || only(i)));
    const daily = pool.filter((i) => i.group !== "pool");
    const snap = pool.filter((i) => i.group === "pool");
    if (daily.length) groups.push({ title: one === "stock" ? `${LAYER_LABEL[one]} · 日线` : LAYER_LABEL[one], items: daily });
    if (snap.length) groups.push({ title: `${LAYER_LABEL[one]} · 涨停池快照`, items: snap });
  }
  return groups;
}

/** 条件值该用哪种输入 */
export type ValueKind = "number" | "range" | "bool" | "enum_one" | "enum_many" | "text";
export function valueKind(ind: Indicator | undefined, op: TacticOp): ValueKind {
  if (!ind) return "text";
  if (ind.type === "bool") return "bool";
  if (ind.type === "enum") return op === "is" ? "enum_one" : "enum_many";
  if (ind.type === "text") return "text";
  return op === "between" ? "range" : "number";
}

/** 持有档可勾的选项：常用几档，加上这条战法里已有的别的档 */
export function holdChoices(current: readonly number[]): number[] {
  return [...new Set([...HOLD_CHOICES, ...current])].sort((a, b) => a - b);
}
