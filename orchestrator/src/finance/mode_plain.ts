/**
 * 把模式定义翻成大白话（模式页的「规矩」、今天的买法 / 卖法）。纯函数，由程序照规则拼，不经过模型。
 *
 * 四句：什么行情出手 / 买什么 / 怎么卖 / 下多大注；每句下面是可展开的精确条件。
 * 行情冷热五档沿用全站口径（shortline/open_gate.ts：情绪指数分界 20 / 40 / 60 / 80）。
 */
import { ruleText } from "./shortline/open_gate.ts";
import type { CatalogArchetype, CatalogFilter, RegimeChoice } from "./mode_catalog.ts";

type Json = Record<string, unknown>;
export const REGIME_KEYS = ["ice", "low", "mid", "warm", "hot"] as const;
export const REGIME_LABELS = ["冰点", "低迷", "中性", "活跃", "高潮"] as const;
/** 情绪指数的分界：[下限, 上限)，冰点没有下限、高潮没有上限 */
export const REGIME_BOUNDS: readonly [number | null, number | null][] = [[null, 20], [20, 40], [40, 60], [60, 80], [80, null]];
export const STATEMENT = "历史统计不代表未来收益，不构成投资建议";
export const NO_AI = "程序按规矩算出，不经过 AI";

/** 情绪指数落在第几档（0 = 冰点 … 4 = 高潮） */
export function bandOfIndex(index: number): number {
  let b = 0;
  for (const [lo] of REGIME_BOUNDS.slice(1)) if (index >= lo!) b++;
  return b;
}
export const bandRule = (b: number): string => {
  const [lo, hi] = REGIME_BOUNDS[b]!;
  return lo === null ? `情绪指数 < ${hi}` : hi === null ? `情绪指数 ≥ ${lo}` : `情绪指数 ≥ ${lo} 且 < ${hi}`;
};

export interface RuleSentence {
  key: "when" | "what" | "sell" | "size";
  /** 什么行情出手 / 买什么 / 怎么卖 / 下多大注 */
  title: string;
  text: string;
  /** 可展开的精确条件 */
  detail: string[];
}
/** 每条战法交给拼句子的东西：完整规则（AST）、显示名、Python 渲染好的规则文字 */
export interface StrategyInfo { name: string; tactic: Json | null; rules_text: string[]; enabled: boolean; lot: unknown; gate: Json | null; pick_cap: unknown; reserve: unknown }
export interface WizardLike { archetypes: string[]; regimes: RegimeChoice[]; max_holdings: number; per_stock: number; stop_loss: number | null; max_hold: number; filters?: { cap?: number; pos?: number; turnover?: number } }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const tenths = (v: number) => `${Number(v.toFixed(2))} 成`;
const yuan = (v: number) => (v >= 10_000 && v % 10_000 === 0 ? `${v / 10_000} 万` : `${v} 元`);
const condText = (c: unknown): string => {
  const o = (c ?? {}) as Json;
  const value = o.value;
  if (typeof o.ind === "string" && typeof o.op === "string" && (typeof value === "number" || typeof value === "boolean")) {
    return ruleText({ ind: o.ind, op: o.op, value: typeof value === "boolean" ? (value ? 1 : 0) : value });
  }
  return `${String(o.ind ?? "")} ${String(o.op ?? "")} ${JSON.stringify(value)}`;
};

/** 一条战法的买法白话（今天页每只票的「买法」也用它） */
export function buyText(tactic: Json | null): string {
  const fill = (tactic?.fill ?? {}) as Json;
  const at = fill.at === "close" ? "close" : fill.at === "intraday" || (Array.isArray(tactic?.buy_groups) && tactic.buy_groups.length) ? "intraday" : "open";
  const skip = fill.skip_limit_open !== false;
  const defer = num(fill.defer_days) ?? 0;
  // 不写「明天」：计划对哪天生效由页面标题的日期说（周末、节假日「明天」会错）
  const head = at === "open" ? `开盘买${skip ? "，开盘就涨停则放弃" : ""}`
    : at === "close" ? `收盘买${skip ? "，收盘在涨停价则放弃" : ""}`
    : `盘中出现买点时买${skip ? "，买点出现时已经涨停则放弃" : ""}`;
  return defer > 0 ? `${head}；买不进最多顺延 ${defer} 个交易日` : head;
}

/** 卖法：短句（「亏 7% 卖」）和精确条件 */
export function sellTexts(tactic: Json | null): { short: string[]; detail: string[] } {
  const short: string[] = [], detail: string[] = [];
  for (const e of (Array.isArray(tactic?.exits) ? tactic.exits : []) as Json[]) {
    const pct = num(e.pct);
    switch (e.type) {
      case "stop_loss": short.push(`亏 ${pct}% 卖`); detail.push(`止损：最低价跌到买入价下方 ${pct}% 就卖（成交价取开盘价和止损价里较低的）`); break;
      case "take_profit": short.push(`赚 ${pct}% 卖`); detail.push(`止盈：最高价涨到买入价上方 ${pct}% 就卖`); break;
      case "trailing": short.push(`从买入后最高价回落 ${pct}% 卖`); detail.push(`移动止损：最低价跌破买入后最高价 × (1 − ${pct}%) 就卖`); break;
      case "board_break": {
        const when = e.when === "observe" ? "第二天开盘卖" : e.when === "watch" ? `之后 ${num(e.days) ?? 1} 个交易日内没重新涨停就卖` : "当天收盘卖";
        short.push("断板卖"); detail.push(`断板：收盘没封住涨停，${when}`); break;
      }
      case "limit_broken": short.push("炸板卖"); detail.push("炸板：触及涨停没封住，按收盘卖（严格成交下第二天开盘卖）"); break;
      case "below_vwap": short.push("跌破分时均价卖"); detail.push(`跌破分时均价：${String(num(e.after) ?? 935).padStart(4, "0").replace(/(\d\d)(\d\d)/, "$1:$2")} 起某一分钟收盘低于分时均价${pct ? ` ${pct}%` : ""}，按下一分钟开盘价卖`); break;
      case "theme_fade": short.push("题材退潮卖"); detail.push(`题材退潮：入选时的主题材退出龙头池，或天梯一天降 ${num(e.drop) ?? 2} 级以上`); break;
      case "custom": short.push("满足自定义条件卖"); detail.push(`自定义（${e.mode === "any" ? "任一满足" : "全部满足"}）：${(Array.isArray(e.items) ? e.items : []).map(condText).join("；")}`); break;
      default: break;
    }
  }
  const hold = num(tactic?.default_hold) ?? (Array.isArray(tactic?.hold_days) ? Math.max(...(tactic.hold_days as number[])) : null);
  if (hold) {
    const at = tactic?.expire_at === "open" ? "开盘" : "收盘";
    short.push(`最多拿 ${hold} 天`);
    detail.push(`最多拿 ${hold} 个交易日，到期按${at}价卖`);
  }
  if (tactic?.defer_on_limit_down !== false) detail.push("跌停卖不出、停牌的日子顺延到能卖的那天");
  return { short, detail };
}

/** 战法的规则文字里讲选股的那几行（选股范围、择时、择题材、择股、排序） */
export function pickLines(rules: readonly string[]): string[] {
  return rules.filter((l) => /^【(选股范围|股票池|择时|择题材|择股|排序|取票)/.test(l));
}

// ---------------------------------------------------------------- 条件翻成大白话

type Cond = { ind?: unknown; op?: unknown; value?: unknown; param?: unknown; offset?: unknown };
const n2 = (v: number) => String(Number(v.toFixed(2)));
const withU = (v: number, unit: string) => `${n2(v)}${unit === "%" || unit === "" ? unit : ` ${unit}`}`;
/** 「标签 至少 / 不超过 / 高于 / 不到 / 在…之间 数值」；看不懂的运算返回 null */
function cmp(label: string, unit: string, op: unknown, value: unknown): string | null {
  if (op === "between" && Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") return `${label}在 ${withU(value[0], unit)} 到 ${withU(value[1], unit)} 之间`;
  if (typeof value !== "number") return null;
  const word = op === ">=" ? "至少" : op === "<=" ? "不超过" : op === ">" ? "高于" : op === "<" ? "不到" : null;
  return word ? `${label}${word} ${withU(value, unit)}` : null;
}
const dayWord = (offset: unknown): string => {
  const o = typeof offset === "number" ? offset : 0;
  return o === 0 ? "当天" : o === -1 ? "前一天" : o === -2 ? "前天" : `${-o} 个交易日前`;
};
/** 全市场的读数：标签、单位 */
const MARKET: Record<string, [string, string]> = {
  zt_count: ["全市场涨停", "家"], dt_count: ["全市场跌停", "家"], max_lb: ["全市场最高连板", "板"], zb_rate: ["炸板率", "%"],
  up_ratio: ["上涨家数占比", "%"], up_count: ["上涨家数", "家"], down_count: ["下跌家数", "家"], sh_index_pct: ["上证指数涨跌幅", "%"],
  emotion_index: ["情绪指数", "分"], amount_total: ["两市成交额", "亿元"], amount_chg_pct: ["两市成交额比前一天", "%"],
  first_board_count: ["首板家数", "家"], multi_board_count: ["连板家数", "家"], promote_rate: ["连板晋级率", "%"], promote_1to2: ["1 进 2 晋级率", "%"],
  zb_premium: ["昨天炸板的票今天平均涨幅", "%"], open_score: ["开仓打分", "分"], above_vwap_ratio: ["站上分时均价的票占比", "%"],
};
/** 个股的读数：标签、单位（只看当天、不带参数的） */
const STOCK: Record<string, [string, string]> = {
  turnover: ["换手率", "%"], amount: ["成交额", "亿元"], amp: ["振幅", "%"], float_cap: ["流通市值", "亿元"], float_mv: ["流通市值", "亿元"],
  total_cap: ["总市值", "亿元"], close: ["收盘价", "元"], vol_ratio: ["量比", ""],
};
const truth = (v: unknown) => v === true || v === 1;

/** 一个条件的大白话；翻不了返回 null（调用方退回精确条件原文） */
export function plainCond(raw: unknown, place: "market" | "stock" | "exit" = "stock"): string | null {
  const c = (raw ?? {}) as Cond;
  const ind = typeof c.ind === "string" ? c.ind : "", op = c.op, v = c.value;
  const p = typeof c.param === "number" ? c.param : null;
  const when = dayWord(c.offset);
  const pct = typeof v === "number" ? n2(Math.abs(v)) : "";
  switch (ind) {
    case "zt_premium":
      if (v === 0 && (op === "<" || op === "<=")) return "昨天涨停的票今天平均收跌";
      if (v === 0 && (op === ">" || op === ">=")) return "昨天涨停的票今天平均收涨";
      return cmp("昨天涨停的票今天平均涨幅", "%", op, v);
    case "zt":
      if (op !== "is") return null;
      if (place === "exit" && (c.offset ?? 0) === 0) return truth(v) ? "哪天收盘涨停" : "哪天收盘没涨停";
      return `${when}${truth(v) ? "" : "没"}涨停`;
    case "dt": return op === "is" ? `${when}${truth(v) ? "" : "没"}跌停` : null;
    case "yz": return op === "is" ? (truth(v) ? "一字板" : "不是一字板") : null;
    case "zb": return op === "is" ? (truth(v) ? `${when}炸板（摸到涨停没封住）` : `${when}没炸板`) : null;
    case "lb":
      if (op === "between" && Array.isArray(v) && v[0] === v[1]) return v[0] === 1 ? "首板" : v[0] === 2 ? "二连板" : `${v[0]} 连板`;
      if (op === "between" && Array.isArray(v)) return `${v[0]} 到 ${v[1]} 连板`;
      if (op === ">=" && typeof v === "number") return `至少 ${v} 连板`;
      return cmp("连板数", "板", op, v);
    case "mkt_top_lb": return op === "is" ? (truth(v) ? "全市场连板最高" : "不是全市场连板最高") : null;
    case "pct":
      if (v === 0 && op === "<") return `${when}收跌`;
      if (v === 0 && op === ">") return `${when}收涨`;
      if (typeof v === "number" && v > 0 && op === ">=") return `${when}涨至少 ${pct}%`;
      if (typeof v === "number" && v < 0 && op === "<=") return `${when}跌至少 ${pct}%`;
      return cmp(`${when}涨幅`, "%", op, v);
    case "open_pct":
      if (typeof v === "number" && v > 0 && op === ">=") return `高开至少 ${pct}%`;
      return cmp("开盘涨幅", "%", op, v);
    case "vol_ratio": return v === 1 && op === "<" ? "缩量（量比不到 1）" : cmp("量比", "", op, v);
    case "ma_dist_n":
      if (!p) return null;
      if (v === 0 && op === ">") return `站上 ${p} 日均线`;
      if (v === 0 && op === "<") return `在 ${p} 日均线下方`;
      if (op === "between" && Array.isArray(v) && typeof v[0] === "number" && v[0] === -v[1]) return `离 ${p} 日均线不到 ${n2(Math.abs(v[0]))}%`;
      return cmp(`离 ${p} 日均线`, "%", op, v);
    case "new_high_n": return op === "is" && p ? (truth(v) ? `创近 ${p} 日新高` : `没创近 ${p} 日新高`) : null;
    case "close_pos": return typeof v === "number" && op === ">=" ? `收在当天高位（收盘位置至少 ${pct}%）` : cmp("收盘位置", "%", op, v);
    case "list_days":
      if (op === "<=" && typeof v === "number") return `上市不超过 ${v} 个交易日`;
      if (op === ">=" && typeof v === "number") return `上市至少 ${v} 个交易日`;
      return cmp("上市交易日数", "日", op, v);
    case "zt_count_n":
      if (!p) return null;
      if (v === 1 && op === ">=") return `近 ${p} 个交易日涨停过`;
      return cmp(`近 ${p} 个交易日涨停次数`, "次", op, v);
    case "ret_n": return p ? cmp(`近 ${p} 个交易日涨幅`, "%", op, v) : null;
    case "hold_days": return typeof v === "number" && op === ">=" ? (v <= 1 ? "" : `拿满 ${v} 天后`) : cmp("拿的天数", "天", op, v);
    default: break;
  }
  if (MARKET[ind]) return cmp(MARKET[ind]![0], MARKET[ind]![1], op, v);
  if (STOCK[ind] && (c.offset ?? 0) === 0) return cmp(STOCK[ind]![0], STOCK[ind]![1], op, v);
  return null;
}

/** 规则文字里某一段（【择时】、【择股】……）按「；」拆开的各条精确条件，顺序和规则里的条件一一对应 */
export function ruleSegments(rules: readonly string[], tag: string): string[] {
  const line = rules.find((l) => l.startsWith(`【${tag}】`));
  if (!line) return [];
  return line.slice(tag.length + 2).replace(/^（(全部|任一)满足）/, "").split("；").map((x) => x.trim()).filter(Boolean);
}
/** 一组条件的大白话：翻不了的那条用精确条件原文（规则文字里同位置那一段，没有就用条件本身） */
function condsText(items: readonly unknown[], mode: unknown, exact: readonly string[], place: "market" | "stock" | "exit"): string[] {
  // 同一读数一条下限、一条上限（「再挑一挑」的区间）：并成「在 a 到 b 之间」
  const used = new Set<number>();
  const texts: string[] = [];
  items.forEach((c, i) => {
    if (used.has(i)) return;
    const a = (c ?? {}) as Cond;
    if (mode !== "any" && (a.op === ">=" || a.op === ">") && typeof a.value === "number") {
      const j = items.findIndex((x, k) => {
        const b = (x ?? {}) as Cond;
        return k > i && !used.has(k) && b.ind === a.ind && b.param === a.param && b.offset === a.offset && (b.op === "<" || b.op === "<=") && typeof b.value === "number";
      });
      const label = typeof a.ind === "string" ? (STOCK[a.ind] ?? MARKET[a.ind]) : undefined;
      if (j >= 0 && label && (a.offset ?? 0) === 0) {
        used.add(j);
        texts.push(cmp(label[0], label[1], "between", [a.value, ((items[j] ?? {}) as Cond).value]) ?? "");
        return;
      }
    }
    texts.push(plainCond(c, place) ?? exact[i] ?? condText(c));
  });
  const out = texts.filter((t) => t !== "");
  // 当天涨停 + 前一天没涨停 = 当天首板
  const merged = out.includes("当天涨停") && (out.includes("前一天没涨停") || out.includes("首板"))
    ? ["当天首板", ...out.filter((t) => t !== "当天涨停" && t !== "前一天没涨停" && t !== "首板")] : out;
  const uniq = [...new Set(merged)];
  return mode === "any" && uniq.length > 1 ? [uniq.join("，或")] : uniq;
}
const blockOf = (v: unknown): { mode: unknown; items: unknown[] } => {
  const o = (v ?? {}) as Json;
  return { mode: o.mode, items: Array.isArray(o.items) ? o.items : [] };
};

/** 一条打法自己的全市场条件（择时 + 模式里给它设的出手条件），大白话，去重 */
export function marketConds(s: StrategyInfo): string[] {
  const timing = blockOf(s.tactic?.timing);
  const own = condsText(timing.items, timing.mode, ruleSegments(s.rules_text, "择时"), "market");
  const gate = s.gate && s.gate.mode !== "always" ? blockOf(s.gate) : { mode: "all", items: [] };
  const fromGate = condsText(gate.items, gate.mode, [], "market");
  return [...new Set([...own, ...fromGate])];
}

/** 买什么：选股条件（个股 + 题材）和每天取前几只 */
export function pickText(s: StrategyInfo): string {
  const stock = blockOf(s.tactic?.stock);
  const conds = condsText(stock.items, stock.mode, ruleSegments(s.rules_text, "择股"), "stock");
  const theme = blockOf(s.tactic?.theme);
  const themeConds = theme.items.length ? condsText(theme.items, theme.mode, ruleSegments(s.rules_text, "择题材"), "stock") : [];
  const rankLine = s.rules_text.find((l) => /^【(每天取前几只|排序|取票)】/.test(l)) ?? "";
  const m = /按「(.+?)」(从大到小|从小到大)取前 (\d+) 只/.exec(rankLine);
  const rank = (s.tactic?.rank ?? {}) as Json;
  const top = num(s.pick_cap) ?? num(rank.top) ?? (m ? Number(m[3]) : null);
  const order = m ? `按${m[1]}${m[2]}取前 ${top ?? m[3]} 只` : top ? `每天最多 ${top} 只` : "";
  const what = [conds.join("、"), themeConds.length ? `所属题材${themeConds.join("、")}` : ""].filter(Boolean).join("，");
  return [what || "不限条件", order].filter(Boolean).join("，");
}

/** 怎么卖：每条卖法一句（按模式的严格成交：收盘后才知道的条件，下一个交易日开盘卖），最后是最多拿几天 */
export function sellPlain(tactic: Json | null): string[] {
  const out: string[] = [];
  const hhmm = (v: unknown) => String(num(v) ?? 935).padStart(4, "0").replace(/(\d\d)(\d\d)/, "$1:$2");
  for (const e of (Array.isArray(tactic?.exits) ? tactic.exits : []) as Json[]) {
    const pct = num(e.pct);
    switch (e.type) {
      case "stop_loss": out.push(`跌 ${pct}% 止损`); break;
      case "take_profit": out.push(`涨 ${pct}% 止盈`); break;
      case "trailing": out.push(`从买入后最高价回落 ${pct}% 卖`); break;
      case "board_break": out.push(e.when === "watch" ? `断板后 ${num(e.days) ?? 1} 个交易日内没重新涨停，下一个交易日开盘卖` : "哪天收盘没涨停，下一个交易日开盘卖"); break;
      case "limit_broken": out.push("哪天摸到涨停没封住，下一个交易日开盘卖"); break;
      case "below_vwap": out.push(`盘中 ${hhmm(e.after)} 起跌破分时均价${pct ? ` ${pct}%` : ""}就卖`); break;
      case "theme_fade": out.push(`所属题材退潮（退出龙头池或天梯一天降 ${num(e.drop) ?? 2} 级以上），下一个交易日开盘卖`); break;
      case "custom": {
        const b = blockOf(e);
        const conds = condsText(b.items, b.mode, [], "exit");
        if (conds.length) out.push(`${conds.join(b.mode === "any" ? "，或" : "，且")}，下一个交易日开盘卖`);
        break;
      }
      default: break;
    }
  }
  const hold = num(tactic?.default_hold) ?? (Array.isArray(tactic?.hold_days) ? Math.max(...(tactic.hold_days as number[])) : null);
  if (hold) out.push(out.length ? `最多拿 ${hold} 天` : `不设止损止盈，买入后第 ${hold} 个交易日${tactic?.expire_at === "open" ? "开盘" : "收盘"}卖`);
  return out;
}

const archLabel = (wizard: WizardLike | null, i: number, archetypes: readonly CatalogArchetype[]): string | undefined =>
  wizard ? archetypes.find((a) => a.key === wizard.archetypes[i])?.label : undefined;

function regimeSentence(spec: Json, strategies: StrategyInfo[], wizard: WizardLike | null, archetypes: readonly CatalogArchetype[]): RuleSentence {
  const detail: string[] = [];
  let text: string;
  if (wizard) {
    const by = (c: RegimeChoice) => REGIME_LABELS.filter((_, i) => wizard.regimes[i] === c);
    const normal = by("normal"), light = by("light"), off = by("off");
    text = !normal.length && !light.length ? "五档行情都设成了休息，不出手"
      : [normal.length ? `行情${normal.join("、")}时正常出手` : "", light.length ? `${light.join("、")}时轻仓` : "", off.length ? `${off.join("、")}时休息` : ""].filter(Boolean).join("，");
    REGIME_LABELS.forEach((l, i) => detail.push(`${l}（${bandRule(i)}）：${wizard.regimes[i] === "normal" ? "正常出手" : wizard.regimes[i] === "light" ? "轻仓（仓位减半）" : "不做"}`));
    detail.push("情绪指数算不出来的日子：休息");
    // 打法自己还带全市场条件的（比如大跌日低吸要上涨家数不到 35%）：一并说
    const own = strategies.filter((x) => x.enabled).map((x, i) => ({ x, i, conds: marketConds(x) })).filter((o) => o.conds.length);
    for (const o of own) text += `；${archLabel(wizard, o.i, archetypes) ?? o.x.name}还要${o.conds.join("、")}`;
  } else {
    const tiers = (Array.isArray(spec.tiers) ? spec.tiers : []) as Json[];
    const fallback = num(spec.default_tier) ?? 10;
    for (const t of tiers) detail.push(`${(Array.isArray(t.conditions) ? t.conditions : []).map(condText).join("，且 ")}：仓位上限 ${tenths(num(t.weight) ?? 0)}`);
    if (tiers.length) detail.push(fallback > 0 ? `其余时候：仓位上限 ${tenths(fallback)}` : "其余时候：休息");
    const gated = strategies.filter((s) => s.enabled && s.gate && s.gate.mode !== "always" && Array.isArray(s.gate.items) && s.gate.items.length);
    for (const s of gated) detail.push(`「${s.name}」只在${(s.gate!.items as unknown[]).map(condText).join(s.gate!.mode === "any" ? "，或" : "，且")}时出手`);
    // 全市场条件（打法的择时、模式给它设的出手条件）都写进这一句；都没有才是「每天都看」
    const on = strategies.filter((s) => s.enabled);
    const per = on.map((s) => ({ name: s.name, conds: marketConds(s) }));
    const tierText = tiers.map((t) => `${(Array.isArray(t.conditions) ? t.conditions : []).map((c) => plainCond(c, "market") ?? condText(c)).join("、")}时仓位上限 ${tenths(num(t.weight) ?? 0)}`);
    const sizing = tiers.length ? `仓位按行情定：${tierText.join("；")}；其余时候${fallback > 0 ? `仓位上限 ${tenths(fallback)}` : "休息"}` : "";
    const same = per.length > 0 && per.every((x) => x.conds.join("、") === per[0]!.conds.join("、"));
    const who = !per.some((x) => x.conds.length) ? ""
      : same ? `${per[0]!.conds.join("、")}的日子才出手`
      : per.map((x) => `${x.name}：${x.conds.length ? x.conds.join("、") : "每天都看"}`).join("；");
    text = [sizing, who].filter(Boolean).join("；") || (fallback > 0 ? "每天都看，有符合规矩的票就出手" : "仓位上限是 0，不出手");
  }
  const gate = spec.open_gate as Json | null;
  if (gate && gate.enforce === true) { detail.push("收盘后开仓判定是高风险（绝对规则触发或开仓打分太低）：第二天休息"); text += "；开仓判定高风险时休息"; }
  for (const r of (Array.isArray(spec.risk) ? spec.risk : []) as Json[]) {
    if (r.action === "no_new") detail.push(`${(Array.isArray(r.conditions) ? r.conditions : []).map(condText).join("，且 ")}：之后 ${num(r.value) ?? 1} 个交易日不开新仓`);
  }
  return { key: "when", title: "什么行情出手", text, detail };
}

function pickSentence(strategies: StrategyInfo[], wizard: WizardLike | null, archetypes: readonly CatalogArchetype[]): RuleSentence {
  const on = strategies.filter((s) => s.enabled);
  const detail: string[] = [];
  const parts = on.map((s, i) => {
    const label = archLabel(wizard, i, archetypes) ?? s.name;
    detail.push(`【${label}】${buyText(s.tactic)}`);
    for (const l of pickLines(s.rules_text)) detail.push(`【${label}】${l.replace(/^【[^】]*】/, "")}`);
    // 「再挑一挑」的条件已经追加进每条打法的择股，选股条件里一并说
    return `${label}：${pickText(s)}`;
  });
  return { key: "what", title: "买什么", text: parts.join("；") || "还没有启用的打法", detail };
}

function sellSentence(strategies: StrategyInfo[], wizard: WizardLike | null, archetypes: readonly CatalogArchetype[]): RuleSentence {
  const on = strategies.filter((s) => s.enabled);
  const texts = on.map((s) => sellTexts(s.tactic));
  const plain = on.map((s) => sellPlain(s.tactic));
  const same = plain.every((t) => t.join("") === plain[0]?.join(""));
  const many = (t: string[]) => (t.length > 1 ? `${t.join("；")}；哪条先到按哪条卖` : t.join(""));
  const text = !plain.length ? "" : same ? many(plain[0]!) : on.map((s, i) => `${archLabel(wizard, i, archetypes) ?? s.name}：${plain[i]!.join("；")}`).join("。") + "。各条哪条先到按哪条卖";
  const detail = same ? (texts[0]?.detail ?? []) : on.flatMap((s, i) => texts[i]!.detail.map((d) => `【${s.name}】${d}`));
  return { key: "sell", title: "怎么卖", text: text || "按各条打法自己的卖法", detail };
}

function sizeSentence(spec: Json, strategies: StrategyInfo[], capital: number): RuleSentence {
  const holdings = num(spec.max_holdings) ?? 5;
  const per = num(spec.max_per_stock) ?? 2;
  const detail = [`模拟本金 ${yuan(capital)}，佣金万一、滑点 0.1%，按真实的整手、印花税和最低佣金算`];
  for (const s of strategies.filter((x) => x.enabled)) {
    const lot = typeof s.lot === "number" ? `每只 ${tenths(s.lot)}` : "每只按仓位上限平分";
    const reserve = num(s.reserve) ? `，预留 ${tenths(num(s.reserve)!)}` : "";
    detail.push(`「${s.name}」：${lot}${reserve}`);
  }
  if (num(spec.max_per_theme)) detail.push(`同一题材最多 ${num(spec.max_per_theme)} 只`);
  if (num(spec.pick_cap)) detail.push(`每天最多看 ${num(spec.pick_cap)} 只符合规矩的票，按顺序买到名额用完`);
  if (num(spec.max_turnover_pct)) detail.push(`每只买入金额不超过它前一天成交额的 ${num(spec.max_turnover_pct)}%`);
  for (const r of (Array.isArray(spec.risk) ? spec.risk : []) as Json[]) {
    const when = (Array.isArray(r.conditions) ? r.conditions : []).map(condText).join("，且 ");
    if (r.action === "clear_all") detail.push(`${when}：第二天开盘全部卖出`);
    else if (r.action === "reduce_to") detail.push(`${when}：第二天开盘减到 ${tenths(num(r.value) ?? 0)} 以内`);
    else if (r.action === "sell_matched") detail.push(`${when}：满足的持仓第二天开盘卖`);
  }
  return { key: "size", title: "下多大注", text: `最多同时拿 ${holdings} 只，每只最多 ${tenths(per)}`, detail };
}

/** 四句规矩 */
export function modeRules(input: { spec: Json; strategies: StrategyInfo[]; wizard: WizardLike | null; archetypes: readonly CatalogArchetype[]; capital: number; filters?: readonly CatalogFilter[] }): RuleSentence[] {
  return [
    regimeSentence(input.spec, input.strategies, input.wizard, input.archetypes),
    pickSentence(input.strategies, input.wizard, input.archetypes),
    sellSentence(input.strategies, input.wizard, input.archetypes),
    sizeSentence(input.spec, input.strategies, input.capital),
  ];
}

// ---------------------------------------------------------------- 盘中版（望月分时）

export const INTRADAY_GROUPS = [
  { key: "capacity", name: "容量补涨", text: "成交放大的票，比较同方向的成交和涨幅排名，排得靠前就买" },
  { key: "probe", name: "底仓试探", text: "连板分歧或弹性突破时先买一小份试仓，第二天看强度再决定加不加" },
  { key: "return", name: "强股回流", text: "前期强势股重新转强、人气修复时买" },
  { key: "relay", name: "早盘接力", text: "从竞价到开盘，比较前排票的加速和承接，承接得住就接力" },
] as const;
export interface IntradaySettingsLike { capital: number; scales: number[]; cap: number; target: number; addCap: number; add: boolean; review: number; slots: number }
export const INTRADAY_DEFAULTS: IntradaySettingsLike = { capital: 200000, scales: [1, 1, 1, 1], cap: 55, target: 45, addCap: 65, add: true, review: 950, slots: 3 };
const hhmm = (v: number) => `${String(Math.floor(v / 100)).padStart(2, "0")}:${String(v % 100).padStart(2, "0")}`;

/** 盘中版的四句规矩和四组打法各一句 */
export function intradayRules(s: IntradaySettingsLike = INTRADAY_DEFAULTS): { rules: RuleSentence[]; groups: { key: string; name: string; text: string; enabled: boolean; scale: number }[] } {
  const groups = INTRADAY_GROUPS.map((g, i) => ({ key: g.key, name: g.name, text: g.text, enabled: (s.scales[i] ?? 0) > 0, scale: s.scales[i] ?? 0 }));
  const on = groups.filter((g) => g.enabled).map((g) => g.name);
  return {
    groups,
    rules: [
      { key: "when", title: "什么行情出手", text: "不按行情冷热分档：交易时段里每分钟看四组打法有没有出现机会，哪组出现哪组出手",
        detail: ["只在交易日的竞价和连续竞价时段看", "四组打法各自有触发条件，见下面每组的说明"] },
      { key: "what", title: "买什么", text: `${on.join("、")}这几组打法各自找到的票，${on.length} 组一起抢 ${s.slots} 个名额`,
        detail: groups.map((g) => `【${g.name}】${g.enabled ? `${g.text}；资金倍率 ${g.scale}` : "已关闭"}`) },
      { key: "sell", title: "怎么卖", text: `第二天 ${hhmm(s.review)} 复核：够强的${s.add ? "留着或加仓" : "留着"}，不够强的减仓或卖出`,
        detail: [`第二天 ${hhmm(s.review)} 逐只复核持仓`, s.add ? `够强的加仓到 ${s.target}%，单只最多 ${s.addCap}%` : "不加仓，够强的留着", "试仓没过的在 09:25 前后处理"] },
      { key: "size", title: "下多大注", text: `最多同时拿 ${s.slots} 只，第一笔每只不超过 ${s.cap}%${s.add ? `，加仓后不超过 ${s.addCap}%` : ""}`,
        detail: [`模拟本金 ${yuan(s.capital)}`, "四组打法的资金倍率可调，0 = 关掉这一组"] },
    ],
  };
}

// ---------------------------------------------------------------- 「今天」页的短句（计划里的原始文字 → 给人看的说法）

const WEEK = "日一二三四五六";
/** 「12-21（周一）」 */
export const dayWithWeek = (d: string): string => `${d.slice(5)}（周${WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()]}）`;
/** 计划的标题：知道对哪个交易日生效就写那天（「12-21（周一）的计划」），算不出来写信号日（「12-18 收盘后记下的计划」） */
export const planTitle = (forDay: string | null, signalDay: string): string => forDay ? `${dayWithWeek(forDay)}的计划` : `${signalDay.slice(5)} 收盘后记下的计划`;

/** 战法显示名去掉模式名前缀和版本：「冰点打首板·打首板（v1）」→「打首板」 */
export function shortTactic(name: string): string {
  const n = name.replace(/（v\d+）\s*$/, "").trim();
  const i = n.lastIndexOf("·");
  return (i >= 0 ? n.slice(i + 1) : n).trim() || n;
}

/**
 * 「为什么入选 / 当时因为什么买」缩成一行：「打法 · 当天成交额第 1」。
 * 认得的写法：「按「成交额」从大到小排在该战法当天第 1 名」「二板 · 成交额降序 · 第 2 名」「二板，排第 2 名」；认不出的原样留着。
 */
export function shortBuyReason(strategy: string, rank: string): string {
  const name = shortTactic(strategy);
  const r = rank.trim();
  let m = /^按「(.+?)」(从大到小|从小到大)排在该战法当天第 (\d+) 名$/.exec(r);
  let why = r;
  if (m) why = `当天${m[1]}${m[2] === "从大到小" ? "" : "从小到大"}第 ${m[3]}`;
  else if ((m = /^(.+?) · (.+?)降序 · 第 (\d+) 名$/.exec(r))) why = `${m[1]} · ${m[2]}第 ${m[3]}`;
  else if ((m = /^(.+?)，排第 (\d+) 名$/.exec(r))) why = `${m[1]}第 ${m[2]}`;
  else if (r.startsWith("按涨停分档")) why = "按涨停分档排序";
  return [name, why].filter(Boolean).join(" · ");
}
/** 已经拼好的「战法：排序说明」整句（历史回测逐笔、旧记录）同样缩短 */
export function shortBuyReasonText(text: string): string {
  const i = text.indexOf("：");
  return i < 0 ? text : shortBuyReason(text.slice(0, i), text.slice(i + 1));
}

/**
 * 这天为什么出手 / 不出手的一句人话（不说「仓位档位第 3 档」这类内部说法）：
 * 向导建的模式按这一档自己定的说：不做 →「行情中性这一档你定的是不做」，轻仓 →「…你定的是轻仓，每只减半」，正常不写；
 * 风控、开仓判定这类别的原因照计划原话；别的模式的档位写成「按仓位档位，这天不开新仓 / 仓位上限 x 成」。
 */
export function openReasonPlain(plan: Json | null, regime: { label: string | null; choice: RegimeChoice | null } | null): string {
  if (!plan) return "";
  const raw = typeof plan.open_reason === "string" ? plan.open_reason : "";
  const tierLine = /^仓位(档位是 0 成|上限)/.test(raw);
  if (regime?.choice === "off" && regime.label && plan.open !== true) return `行情${regime.label}这一档你定的是不做`;
  if (regime?.choice === "light" && regime.label) return `行情${regime.label}这一档你定的是轻仓，每只减半`;
  if (!tierLine) return raw;
  if (regime?.choice) return "";
  if (raw.startsWith("仓位档位是 0 成")) return "按这套规矩的仓位档位，这天不开新仓";
  const cap = /^仓位上限 ([^（]+)/.exec(raw)?.[1];
  return cap ? `这天仓位上限 ${cap}` : "";
}

/**
 * 一条打法这天为什么没出票，一句人话（计划里 screening 的 reason 是引擎原话）：
 * 「择时未通过 · 上涨占比 ≥ 70%（实际 29.23%）」→「普涨炸板收强：上涨占比至少 70%，这天 29.23%」。
 * market = 卡在全市场条件（行情）上：failed = 读数有、没满足；missing = 读数没取到，判断不了；null = 行情满足、卡在选股上。
 */
export interface ScreeningLine { text: string; market: "failed" | "missing" | null }
const OP_PLAIN: [RegExp, string][] = [[/ ≥ /g, "至少 "], [/ ≤ /g, "最多 "], [/ > /g, "超过 "], [/ < /g, "不到 "], [/ = /g, "等于 "], [/ 介于 /g, "在 "], [/ 不属于 /g, "不是"], [/ 属于 /g, "是"], [/ 为 /g, "是"]];
const condPlain = (t: string): string => OP_PLAIN.reduce((x, [re, to]) => x.replace(re, to), t.trim());
/** 「A（实际 x），B（实际 y）」逐条拆开；条件文字里可能自带括号（「上个交易日（T−1）…」），按「（实际 」认 */
function checksPlain(rest: string): string[] {
  const out: string[] = [];
  for (const m of rest.matchAll(/(?:^|，)(.+?)（实际 ([^）]*)）/g)) {
    const actual = m[2]!.trim();
    out.push(`${condPlain(m[1]!)}，${actual === "缺数据" || !actual ? "这天没取到" : `这天 ${actual}`}`);
  }
  return out;
}
export function screeningLine(item: Json): ScreeningLine {
  const name = typeof item.name === "string" && item.name ? item.name : "这条打法";
  const reason = typeof item.reason === "string" ? item.reason.trim() : "";
  const timing = /^择时(未通过|数据不足) · (.*)$/.exec(reason);
  if (timing) {
    const checks = checksPlain(timing[2]!);
    const market = timing[1] === "未通过" ? "failed" : "missing";
    return { text: `${name}：${checks.length ? checks.join("；") : market === "failed" ? "这天的行情不符合它的出手条件" : "行情读数没取到，判断不了"}`, market };
  }
  switch (reason) {
    case "未满足模式的战法启用条件": return { text: `${name}：这天的行情不在模式给它定的出手范围里`, market: "failed" };
    case "启用条件缺数据": return { text: `${name}：出手范围要用的行情读数没取到，判断不了`, market: "missing" };
    case "没有股票满足选股条件": return { text: `${name}：行情条件满足，但没有票符合选票条件`, market: null };
    case "剔除连续入选后没有新候选": return { text: `${name}：符合条件的票前几天已经选过，没有新的`, market: null };
    case "部分筛选或排序数据缺失，其余股票未入选": return { text: `${name}：有的票缺数据判断不了，其余的不符合条件`, market: null };
    case "与其他候选重复或超出模式候选上限": return { text: `${name}：选出的票和别的打法重复，或超过模式每天的候选上限`, market: null };
    default: {
      const n = typeof item.shortlist === "number" ? item.shortlist : 0;
      return { text: `${name}：${reason || `${n} 只入围`}`, market: null };
    }
  }
}

/** 休息时括号里的短原因：这一档定的是不做写「行情中性」，仓位档位为 0 写「仓位档位为 0」不写；风控写「风控不开新仓」 */
export function restWhy(plan: Json, regime: { label: string | null; choice: RegimeChoice | null } | null): string | null {
  const raw = typeof plan.open_reason === "string" ? plan.open_reason : "";
  if (regime?.label && regime.choice === "off") return `行情${regime.label}`;
  if (/^仓位档位是 0 成/.test(raw)) return regime?.label ? `行情${regime.label}` : null;
  if (/开仓判定/.test(raw)) return "开仓判定没过";
  return raw ? "风控不开新仓" : null;
}

/**
 * 模拟账户手里的票的卖法，一条一句、价位写进句子里（不再在句尾另挂价）：
 * 「止损价 15.78（买入价下方 6%）」「12-21 开盘卖：断板卖出」「最晚 12-24 收盘卖」。due = 已经触发、下一个交易日要卖的那条。
 */
export function holdSellPlain(c: Json, forDay: string | null): { text: string; price: number | null; due: boolean } {
  const text = typeof c.text === "string" ? c.text : "";
  const price = typeof c.price === "number" && Number.isFinite(c.price) ? c.price : null;
  const p = price === null ? "" : price.toFixed(2);
  const pct = (): string | null => /买入价(上方|下方) ([\d.]+)%/.exec(text)?.[2] ?? null;
  switch (c.type) {
    case "pending": {
      const why = text.replace(/^下一个交易日开盘卖出：/, "").replace(/（跌停卖不出就顺延）$/, "");
      return { text: `${forDay ? forDay.slice(5) : "下一个交易日"} 开盘卖：${why}（跌停卖不出就顺延）`, price: null, due: true };
    }
    case "stop_loss": { const x = pct(); return { text: `止损价 ${p}${x ? `（买入价下方 ${x}%）` : ""}`, price, due: false }; }
    case "take_profit": { const x = pct(); return { text: `止盈价 ${p}${x ? `（买入价上方 ${x}%）` : ""}`, price, due: false }; }
    case "trailing": { const x = /回落 ([\d.]+)%/.exec(text)?.[1]; return { text: `移动止损价 ${p}${x ? `（从买入后最高价回落 ${x}%）` : ""}`, price, due: false }; }
    default: return { text, price, due: false };
  }
}

/** 最晚哪天卖：「最晚 12-24 收盘卖」（日历没覆盖到、按工作日估的写「约」）；已到期写「12-21 到期，开盘 / 收盘卖」 */
export function latestSellPlain(h: Json): string | null {
  const day = typeof h.latest_sell_date === "string" ? h.latest_sell_date : "";
  const raw = typeof h.latest_sell_text === "string" ? h.latest_sell_text : "";
  if (!day) return raw || null;
  const at = raw.includes("开盘价") ? "开盘" : "收盘";
  const est = h.latest_sell_date_estimated === true ? "约 " : "";
  return h.days_left === 0 ? `${est}${day.slice(5)} 到期，${at}卖` : `最晚 ${est}${day.slice(5)} ${at}卖`;
}
