/**
 * 战法编辑器的表单状态：和战法 AST 互转、把校验错误挂到对应的条件上、指标选择器的分组与搜索。
 * 纯函数，不取数。对错由 Python 的 validate 说了算：这里填错了也照样转成 AST 交上去，
 * 让它逐条报回来显示在条件旁边，不在界面上另写一套校验。
 */
import type { BuyGroup, BuyGroupTemplate, CatalogLayer, Condition, ConditionGroup, ConditionValue, ExitRule, ExitType, Indicator, IndicatorLayer, TacticAst, TacticError, TacticOp } from "../lib/tactics";

export const LAYER_MAX = 10;
export const EXIT_MAX = 8;
export const HOLD_MAX = 6;
export const HOLD_CHOICES = [1, 2, 3, 5, 10, 20] as const;
/** 持有档能填的范围（交易日） */
export const HOLD_RANGE = [1, 60] as const;
/** 盘中买点组：最多几组、每组最多几条 */
export const BUY_GROUP_MAX = 5;
export const BUY_GROUP_ITEMS_MAX = 10;
/** 自定义卖出条件最多几条 */
export const CUSTOM_EXIT_MAX = 10;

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
  { type: "limit_broken", label: "炸板卖出", hint: "盘中触及涨停，收盘没封住。严格回测在下一交易日开盘尝试卖出", hasPct: false },
  { type: "below_vwap", label: "跌破分时均价", hint: "用 1 分钟线判，按下一分钟开盘价卖；那天没有分钟线就不判", hasPct: false },
  { type: "theme_fade", label: "题材退潮", hint: "入选时的主题材退出龙头池，或天梯等级一天降这么多级", hasPct: false },
  { type: "custom", label: "自定义条件", hint: "每天收盘后判；可用持仓、个股盘后、大盘三层的指标", hasPct: false },
];

/** 自定义卖出条件能用的三层 */
export const CUSTOM_EXIT_LAYERS: readonly CatalogLayer[] = ["holding", "stock", "market"];

/** 一条条件在表单里的样子：数字框留着原始文字，转 AST 时再变成数 */
export interface CondForm {
  key: string;
  ind: string;
  op: TacticOp;
  /** 数值、下限，或文字类指标的题材词（多个用顿号或逗号隔开） */
  a: string;
  /** 「介于」的上限 */
  b: string;
  /** 仅布尔条件有值，指标目录缺失时仍能区分「否」和空文本 */
  flag?: boolean;
  /** 枚举多选 */
  picks: string[];
  offset: 0 | -1 | -2;
  param: string;
}

export interface GroupForm { mode: "all" | "any"; items: CondForm[] }
/** 一个卖点在表单里的样子：各类型用得上的字段都留着，转 AST 时只带这一类的 */
export interface ExitForm {
  type: ExitType;
  /** 断板：当天收盘卖 / 次日开盘卖 / 断板后观察；题材退潮和自定义条件：当天收盘卖 / 次日开盘卖 */
  when: "same_day" | "observe" | "watch";
  pct: string;
  /** 断板后观察几个交易日（1 到 5） */
  days: string;
  /** 跌破分时均价从几点起判（HH:MM） */
  after: string;
  /** 题材退潮：天梯等级一天降几级以上（1 到 5） */
  drop: string;
  /** 自定义条件之间的关系和条件 */
  mode: "all" | "any";
  items: CondForm[];
}
export interface BuyGroupForm { key: string; name: string; items: CondForm[] }

export interface TacticForm {
  name: string;
  scope: "stock" | "theme";
  pool_exclude: CondForm[];
  timing: GroupForm;
  theme: GroupForm;
  stock: GroupForm;
  rank: { by: string; param: string; dir: "desc" | "asc"; top: string; dedupe?: "passed" | "ranked" | "none"; skip_prev_selected: boolean; limit_tiers?: boolean };
  buy_groups: BuyGroupForm[];
  fill: { at: "open" | "close" | "intraday"; skip_limit_open: boolean; defer_days: string };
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
    buy_groups: [],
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
    flag: typeof v === "boolean" ? v : undefined,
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

// 目录和规则分开加载。目录暂缺时沿用表单已有的类型、参数和偏移，换指标则由 newCondition 重新初始化。
const hasParam = (ind: Indicator | undefined, param: string) => ind ? !!ind.param : param !== "";
const isFlag = (ind: Indicator | undefined, f: CondForm) => ind ? ind.type === "bool" : f.flag !== undefined && !f.a;

export function formToCondition(f: CondForm, catalog: Catalog): Condition {
  const ind = catalog.get(f.ind);
  let value: ConditionValue;
  if (f.op === "between") value = [numOr(f.a), numOr(f.b)] as unknown as ConditionValue;
  else if (f.op === "in" || f.op === "not_in") value = ind?.type === "enum" || f.a === f.picks.join("、") ? f.picks : splitWords(f.a);
  else if (f.op === "is") value = isFlag(ind, f) ? !!f.flag : ind?.type === "enum" ? (f.picks[0] ?? "") : f.a.trim();
  else value = numOr(f.a);
  const out: Condition = { ind: f.ind, op: f.op, value };
  if ((!ind || ind.offsets) && f.offset !== 0) out.offset = f.offset;
  if (hasParam(ind, f.param)) out.param = numOr(f.param) as number;
  return out;
}

const groupToForm = (g: ConditionGroup | undefined): GroupForm => ({ mode: g?.mode === "any" ? "any" : "all", items: (g?.items ?? []).map(conditionToForm) });

// ------------------------------------------------------------------ 时刻（契约里是 HHMM 的整数，932 = 09:32）

/** 932 → "09:32"；不是合法时刻返回空串 */
export function hhmmText(v: unknown): string {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return "";
  const t = String(Math.trunc(v)).padStart(4, "0");
  return `${t.slice(0, 2)}:${t.slice(2)}`;
}
/** "09:32" 或 "932" → 932；填的不是时刻就原样交给校验去报错 */
export function hhmmValue(s: string): number | string {
  const t = s.trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) return Number(m[1]) * 100 + Number(m[2]);
  return numOr(t);
}

/** 时刻类指标（当前时间、首封时间……）：目录里单位是 HHMM，页面上一律按 09:25 这种时刻显示和输入 */
export const isTimeIndicator = (ind: Pick<Indicator, "unit"> | null | undefined): boolean => ind?.unit === "HHMM";
/** 时刻类指标能填的范围：交易时段，从开盘集合竞价到收盘 */
export const TIME_MIN = "09:15";
export const TIME_MAX = "15:00";
/** 条件表单里存的值（"925"，或已经是 "09:25"）→ 时间输入框的值；空着就是空 */
export function timeFieldValue(a: string): string {
  const t = a.trim();
  if (!t) return "";
  if (/^\d{1,4}$/.test(t)) return hhmmText(Number(t));
  return t;
}
/** 时间输入框的值 "09:25" → 条件表单里存的值 "925"（保存时按契约交 HHMM 整数）；清空就是空 */
export function timeFieldInput(v: string): string {
  return v ? String(hhmmValue(v)) : "";
}

/** 指标单位在页面上的写法：HHMM 写成「时刻」，亿元写成「亿」 */
export function unitText(ind: Pick<Indicator, "unit"> | null | undefined): string {
  const u = ind?.unit ?? "";
  return u === "HHMM" ? "时刻" : u === "亿元" ? "亿" : u;
}

const trimNum = (v: number, digits: number): string => {
  const s = v.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};

/**
 * 指标的原始读数 → 页面上的文字。计划里的排序依据、开仓判定的分项读数……凡是显示指标原始值的地方都走它：
 * 时刻写 09:25，百分比带 %，亿元写「10.68 亿」，家、只、次这类带单位；缺数据写「缺数据」，不显示成 0。
 */
export function indValueText(v: number | boolean | string | null | undefined, ind?: Pick<Indicator, "unit" | "type" | "values"> | null): string {
  if (v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v))) return "缺数据";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "string") return ind?.values?.find((x) => x.value === v)?.label ?? v;
  const u = ind?.unit ?? "";
  if (u === "HHMM") return hhmmText(v) || String(v);
  if (u === "%") return `${trimNum(v, 2)}%`;
  if (u === "亿元") return `${v.toFixed(2)} 亿`;
  const whole = ["家", "只", "次", "板", "日", "天", "名", "级"].includes(u);
  const n = whole && Number.isInteger(v) ? String(v) : trimNum(v, 2);
  return u ? `${n} ${u}` : n;
}

// ------------------------------------------------------------------ 卖点

/** 加一个卖点时的起点（数值和 Python 的默认值一致） */
export function newExit(type: ExitType): ExitForm {
  return {
    type, when: type === "theme_fade" ? "observe" : "same_day",
    pct: type === "stop_loss" ? "7" : type === "take_profit" ? "20" : type === "trailing" ? "8" : type === "below_vwap" ? "0" : "",
    days: "2", after: "09:35", drop: "2", mode: "all", items: [],
  };
}

export function exitToForm(e: ExitRule): ExitForm {
  const base = newExit(e.type);
  switch (e.type) {
    case "board_break": return { ...base, when: e.when === "observe" || e.when === "watch" ? e.when : "same_day", days: String(e.days ?? 2) };
    case "below_vwap": return { ...base, pct: String(e.pct ?? 0), after: hhmmText(e.after ?? 935) || "09:35" };
    case "theme_fade": return { ...base, drop: String(e.drop ?? 2), when: e.when === "same_day" ? "same_day" : "observe" };
    case "custom": return { ...base, mode: e.mode === "any" ? "any" : "all", when: e.when === "observe" ? "observe" : "same_day", items: (e.items ?? []).map(conditionToForm) };
    case "limit_broken": return base;
    default: return { ...base, pct: String(e.pct) };
  }
}

export function formToExit(e: ExitForm, catalog: Catalog): ExitRule {
  const day = e.when === "watch" ? "same_day" : e.when;
  switch (e.type) {
    case "board_break": return e.when === "watch" ? { type: e.type, when: "watch", days: numOr(e.days) as number } : { type: e.type, when: e.when };
    case "limit_broken": return { type: e.type };
    case "below_vwap": return { type: e.type, pct: numOr(e.pct === "" ? "0" : e.pct) as number, after: hhmmValue(e.after) as number };
    case "theme_fade": return { type: e.type, drop: numOr(e.drop) as number, when: day };
    case "custom": return { type: e.type, mode: e.mode, items: e.items.map((c) => formToCondition(c, catalog)), when: day };
    default: return { type: e.type, pct: numOr(e.pct) as number };
  }
}

// ------------------------------------------------------------------ 盘中买点组

export const newBuyGroup = (name = ""): BuyGroupForm => ({ key: nextKey(), name, items: [] });
export const buyGroupToForm = (g: BuyGroup): BuyGroupForm => ({ key: nextKey(), name: g.name ?? "", items: (g.items ?? []).map(conditionToForm) });
/** 一键套用模板：照模板的条件加一组（示例参数，加完可以改） */
export const templateToGroup = (t: BuyGroupTemplate): BuyGroupForm => buyGroupToForm({ name: t.group.name ?? t.name, items: t.group.items ?? [] });

export function astToForm(t: TacticAst): TacticForm {
  const groups = (t.buy_groups ?? []).map(buyGroupToForm);
  return {
    name: t.name ?? "", scope: t.scope === "theme" ? "theme" : "stock",
    pool_exclude: (t.pool_exclude ?? []).map(conditionToForm),
    timing: groupToForm(t.timing), theme: groupToForm(t.theme), stock: groupToForm(t.stock),
    rank: { by: t.rank?.by ?? "amount", param: t.rank?.param === undefined ? "" : String(t.rank.param), dir: t.rank?.dir === "asc" ? "asc" : "desc",
      top: String(t.rank?.top ?? 5), ...(t.rank?.dedupe ? { dedupe: t.rank.dedupe } : {}), skip_prev_selected: t.rank?.skip_prev_selected !== false,
      ...(t.rank?.limit_tiers ? { limit_tiers: true } : {}) },
    buy_groups: groups,
    fill: { at: groups.length || t.fill?.at === "intraday" ? "intraday" : t.fill?.at === "close" ? "close" : "open", skip_limit_open: t.fill?.skip_limit_open !== false, defer_days: String(t.fill?.defer_days ?? 0) },
    exits: (t.exits ?? []).map(exitToForm),
    hold_days: [...(t.hold_days ?? [1, 3, 5, 10])].sort((a, b) => a - b),
    default_hold: t.default_hold ?? Math.max(...(t.hold_days ?? [10])),
    expire_at: t.expire_at === "open" ? "open" : "close",
    defer_on_limit_down: t.defer_on_limit_down !== false,
  };
}

export function formToAst(f: TacticForm, catalog: Catalog): TacticAst {
  const group = (g: GroupForm): ConditionGroup => ({ mode: g.mode, items: g.items.map((c) => formToCondition(c, catalog)) });
  const rankInd = catalog.get(f.rank.by);
  const hold = [...f.hold_days].sort((a, b) => a - b);
  const buyGroups = f.buy_groups.map((g): BuyGroup => ({ ...(g.name.trim() ? { name: g.name.trim() } : {}), items: g.items.map((c) => formToCondition(c, catalog)) }));
  return {
    name: f.name.trim(), scope: f.scope,
    pool_exclude: f.pool_exclude.map((c) => formToCondition(c, catalog)),
    timing: group(f.timing), theme: group(f.theme), stock: group(f.stock),
    rank: {
      ...(f.rank.limit_tiers ? { by: "amount", dir: "desc" as const, limit_tiers: true }
        : { by: f.rank.by, ...(hasParam(rankInd, f.rank.param) ? { param: numOr(f.rank.param) as number } : {}), dir: f.rank.dir }),
      top: numOr(f.rank.top) as number, ...(f.rank.dedupe ? { dedupe: f.rank.dedupe } : {}), skip_prev_selected: f.rank.skip_prev_selected,
    },
    buy_groups: buyGroups,
    // 有买点组就是盘中成交（Python 的 normalize 也这么归）；选了盘中而一组都没填，照样交上去让校验写明
    fill: { at: buyGroups.length ? "intraday" : f.fill.at, skip_limit_open: f.fill.skip_limit_open, defer_days: numOr(f.fill.defer_days) as number },
    exits: f.exits.map((e) => formToExit(e, catalog)), hold_days: hold,
    default_hold: hold.includes(f.default_hold) ? f.default_hold : (hold.at(-1) ?? f.default_hold),
    expire_at: f.expire_at, defer_on_limit_down: f.defer_on_limit_down,
  };
}

/** 有没有没保存的改动：比转出来的 AST，不比表单里的临时 key */
export function isDirty(initial: TacticForm, current: TacticForm, catalog: Catalog): boolean {
  return JSON.stringify(formToAst(initial, catalog)) !== JSON.stringify(formToAst(current, catalog));
}

const shortLabel = (catalog: Catalog, id: string, param: string) => (catalog.get(id)?.label ?? id).replace("N", param || "待填");

/** 选股条件块与整套规则摘要共用同一份读法。 */
export function conditionWords(c: CondForm, catalog: Catalog) {
  const words = { ...OP_LABEL, ">=": "至少", "<=": "不超过", "<": "低于", ">": "高于" };
  const ind = catalog.get(c.ind);
  const day = c.offset === -1 ? "上个交易日的" : c.offset === -2 ? "上上个交易日的" : "";
  const title = day + shortLabel(catalog, c.ind, c.param).replace(/^是否\s*/, "");
  if (isFlag(ind, c)) {
    if (c.flag) return title;
    if (c.ind === "zt") return day + "收盘未涨停";
    if (c.ind === "dt") return day + "收盘未跌停";
    if (c.ind === "yz") return day + "非一字涨停";
    return `「${title}」为否`;
  }
  if (ind?.type === "enum" || ind?.type === "text") {
    const options = ind.type === "enum" ? c.picks.map(v => indValueText(v, ind)).join("、") : c.a;
    return title + OP_LABEL[c.op] + (options || "待填");
  }
  const show = (n: string) => !n.trim() ? "待填" : isTimeIndicator(ind) ? timeFieldValue(n) : n + (ind?.unit ?? "");
  if (c.ind === "list_days" && c.op === "<") return day + "上市不足 " + c.a + " 个交易日";
  if (c.op === "between") return title + (c.a === c.b ? "为" + show(c.a) : `在 ${show(c.a)} 到 ${show(c.b)} 之间`);
  return title + words[c.op] + show(c.a);
}

/** 快速创建只读同一份草稿。完整设置改过条件后，不沿用原模板的描述。 */
export function draftSummary(form: TacticForm, catalog: Catalog, strict: boolean): [string, string][] {
  const condition = (c: CondForm) => conditionWords(c, catalog);
  const group = (g: GroupForm) => g.items.map(condition).join(g.mode === "all" ? "，且" : "，或");
  const lines: [string, string][] = [];
  if (form.pool_exclude.length) lines.push(["先排除", form.pool_exclude.map(condition).join("、")]);
  if (form.timing.items.length) lines.push(["大盘条件", group(form.timing)]);
  if (form.scope === "theme") lines.push(["题材条件", group(form.theme) || "不限题材"]);
  if (form.stock.items.length) lines.push(["收盘后选股", group(form.stock)]);
  const rank = form.rank;
  const skip = rank.dedupe === "ranked" ? "先排除上一交易日原始前 " + rank.top + " 名，" :
    rank.skip_prev_selected ? "先排除上一交易日达标的股票，" : "";
  const order = rank.limit_tiers ? "按涨停分档（先 20% 涨停，再 10% 涨停，档内按成交额降序，其他按涨幅降序）"
    : `按${shortLabel(catalog, rank.by, rank.param)}${rank.dir === "desc" ? "从大到小" : "从小到大"}`;
  lines.push(["如何排序", `${skip}${order}取前 ${rank.top || "待填"} 只，同值按代码顺序。`]);
  const { fill } = form;
  const buy = form.buy_groups.length ? "盘中任一买点组触发后，按下一分钟开盘价模拟买入"
    : fill.at === "intraday" ? "盘中买点组待填" : (fill.at === "open" ? "开盘" : "收盘") + "模拟买入";
  const defer = fill.defer_days === "0" ? "不顺延" : `最多顺延 ${fill.defer_days || "待填"} 个交易日`;
  lines.push(["模拟买入", `选股后的下一个交易日${buy}。${strict || fill.skip_limit_open ? "涨停价不成交。" : ""}当天买不进，${defer}。`]);
  const exits = form.exits.map(e => {
    const when = strict || e.when === "observe" ? "下一交易日开盘" : "当天收盘";
    switch (e.type) {
      case "board_break": return e.when === "watch" ? `断板后 ${e.days} 个交易日内未重新涨停，${when}尝试卖出` : `收盘没涨停，${when}尝试卖出`;
      case "limit_broken": return `触及涨停但没封住，${when}尝试卖出`;
      case "custom": return `${group(e) || "自定义条件待填"}，${when}尝试卖出`;
      case "theme_fade": return `题材退潮后，${when}尝试卖出`;
      case "below_vwap": return `${e.after} 起跌破分时均价 ${e.pct || "0"}%`;
      default: return `${EXIT_TYPES.find(x => x.type === e.type)?.label} ${e.pct || "待填"}%`;
    }
  });
  lines.push(["模拟卖出", "买入当天不能卖。" + (exits.length ? exits.join("。") + "。" : "未设提前卖出条件，持有到期。")]);
  lines.push(["持有期限", form.hold_days.length ? `买入后的第 ${form.default_hold} 个交易日${form.expire_at === "open" ? "开盘" : "收盘"}到期。${strict || form.defer_on_limit_down ? "跌停卖不出会顺延。" : ""}` : "请在完整设置中勾选持有天数。"]);
  return lines;
}

/** 选了一个指标后这条条件的初始样子：第一个可用比较符、参数取默认值 */
export function newCondition(ind: Indicator): CondForm {
  return {
    key: nextKey(), ind: ind.id, op: ind.ops[0] ?? "is", a: "", b: "", flag: ind.type === "bool" ? true : undefined,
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

/** 一组条件里第 j 条的错误（`buy_groups[0].items[1].value`、`exits[2].items[0].ind` 之类） */
export function itemErrors(errors: readonly TacticError[], base: string, j: number): string[] {
  const head = `${base}[${j}]`;
  return errors.filter((e) => e.path === head || e.path.startsWith(`${head}.`)).map((e) => e.message);
}

/** 一个块（一个买点组、一个卖点）自己的错误，不含已经挂到里面单条条件上的 */
export function ownErrors(errors: readonly TacticError[], base: string): string[] {
  return errors.filter((e) => under(e.path, base) && !e.path.startsWith(`${base}.items[`)).map((e) => e.message);
}

/** 某个字段（或某一层整体）的错误；层整体的不含已经挂到单条条件上的 */
export function fieldErrors(errors: readonly TacticError[], path: string): string[] {
  return errors.filter((e) => (path === "pool_exclude" || path === "timing" || path === "theme" || path === "stock")
    ? (e.path === path || e.path === `${path}.mode` || e.path === `${path}.items`)
    : under(e.path, path)).map((e) => e.message);
}

const KNOWN = ["name", "scope", "pool_exclude", "timing", "theme", "stock", "rank", "buy_groups", "fill", "exits", "hold_days", "default_hold", "expire_at", "defer_on_limit_down"];
/** 哪儿都挂不上的错误（路径不认识）：放在抽屉顶部，不能吞掉 */
export function looseErrors(errors: readonly TacticError[]): TacticError[] {
  return errors.filter((e) => !KNOWN.some((k) => under(e.path, k)));
}

// ------------------------------------------------------------------ 指标选择器

/** 目录的六层，按这个顺序列 */
export const LAYER_ORDER: readonly CatalogLayer[] = ["market", "theme", "stock", "intraday", "holding", "account"];
export const LAYER_LABEL: Record<CatalogLayer, string> = {
  market: "大盘", theme: "题材", stock: "个股 · 盘后", intraday: "个股 · 盘中", holding: "持仓", account: "账户",
};
/** 每一层能放在哪（和 Python 校验的说法一致） */
export const LAYER_WHERE: Record<CatalogLayer, string> = {
  market: "择时、自定义卖出条件；模式的仓位档位、启用条件、风控规则",
  theme: "择题材",
  stock: "股票池、择股、自定义卖出条件",
  intraday: "只能放进盘中买点组",
  holding: "战法的自定义卖出条件；模式里「卖出满足条件的持仓」的风控规则",
  account: "只能放在模式的风控规则里",
};
/** 盘中风控（在某一刻按当时的价格估算账户读数）能用的账户读数 */
export const INTRADAY_ACCOUNT: readonly string[] = ["acct_holdings", "acct_position_pct", "acct_day_pnl_pct", "acct_drawdown_pct"];

/** 这个读数什么时候有：收盘后算出来的，还是盘中逐分钟有 */
export function sessionOf(ind: Pick<Indicator, "layer" | "id">): { key: "close" | "intraday" | "both"; text: string } {
  if (ind.layer === "intraday") return { key: "intraday", text: "盘中" };
  if (ind.layer === "account" && INTRADAY_ACCOUNT.includes(ind.id)) return { key: "both", text: "盘后 · 盘中" };
  return { key: "close", text: "盘后" };
}

/** 每项旁边那句数据起点：快照类写「本机从某日起」，本机没有的写明 */
export function startHint(ind: Indicator): string {
  if (ind.group === "live") return "没有历史数据";
  if (!ind.available || !ind.effective_start) return "本机没有";
  if (ind.group === "sim") return "记账起就有";
  return ind.group === "pool" ? `本机从 ${ind.effective_start} 起` : `${ind.effective_start} 起`;
}

/** 条件下面那句说明：本机没有、快照类、近似、自定算法各写原因（原因就是目录里的 note） */
export function indicatorCaveat(ind: Indicator): string | null {
  if (ind.group === "live") return `没有历史来源，回测里一律按缺数据处理。${ind.note}`;
  if (!ind.available) return `本机没有这个指标的数据，用了它的条件一律按缺数据处理。${ind.note}`;
  if (ind.group === "pool") return `快照类指标，本机从 ${ind.effective_start} 起才有，且只有当日涨停的股票有值；更早的交易日按缺数据处理。`;
  const tags = [ind.approx && "近似口径", ind.algo && "自定算法（我们自己定的确定性公式，不是行情源直接给的数）"].filter(Boolean);
  return tags.length ? `${tags.join("；")}：${ind.note}` : null;
}

export interface IndicatorGroup {
  title: string;
  layer: CatalogLayer;
  /** 这一层整体什么时候有：盘后 / 盘中 */
  session: string;
  /** 这一层能放在哪 */
  where: string;
  /** 这个位置不能用这一层：照样列出来，但不能选 */
  locked: boolean;
  items: Indicator[];
}

/** 条件能从哪几层里选指标：战法的每一层只有一层；自定义卖出条件、模式的风控规则是几层 */
export type PickLayers = CatalogLayer | readonly CatalogLayer[];

/**
 * 指标按六层分组；q 按名称、id、说明搜。`layer` 是这个位置能用的层：这几层排在前面、可选；
 * `others` 为 true 时其余各层跟在后面、标成不能选并写明那一层能放在哪（139 项都看得到，放不了的不让选）。
 */
export function indicatorGroups(indicators: readonly Indicator[], layer: PickLayers, q = "", only?: (i: Indicator) => boolean, others = false): IndicatorGroup[] {
  const needle = q.trim().toLowerCase();
  const hit = (i: Indicator) => !needle || i.label.toLowerCase().includes(needle) || i.id.toLowerCase().includes(needle) || i.note.toLowerCase().includes(needle);
  const allowed = typeof layer === "string" ? [layer] : [...layer];
  const group = (one: CatalogLayer, locked: boolean): IndicatorGroup | null => {
    const items = indicators.filter((i) => i.layer === one && hit(i) && (locked || !only || only(i)));
    if (!items.length) return null;
    return { title: LAYER_LABEL[one], layer: one, session: one === "intraday" ? "盘中" : "盘后", where: LAYER_WHERE[one], locked, items };
  };
  const out = allowed.map((one) => group(one, false));
  if (others) for (const one of LAYER_ORDER) if (!allowed.includes(one)) out.push(group(one, true));
  return out.filter((g): g is IndicatorGroup => g !== null);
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

/** 「加一档」填的天数能不能加：1 到 60 的整数、还没有、没到上限；能加返回天数，不能加返回原因 */
export function holdToAdd(text: string, current: readonly number[]): number | string {
  const n = Number(text.trim());
  if (text.trim() === "" || !Number.isInteger(n) || n < HOLD_RANGE[0] || n > HOLD_RANGE[1]) return `填 ${HOLD_RANGE[0]} 到 ${HOLD_RANGE[1]} 的整数`;
  if (current.includes(n)) return `已经有 ${n} 日这一档`;
  if (current.length >= HOLD_MAX) return `最多 ${HOLD_MAX} 档`;
  return n;
}
