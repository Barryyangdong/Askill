/**
 * 模式页的纯函数：数字怎么写、打法体检怎么拆、三步向导的选择怎么变成估算入参和保存入参、四句规矩怎么说。
 * 不取数、不碰界面，测试直接调。说法只用 SPEC §3 的名词；数字照实，亏的照样写，取不到写原因不写 0。
 */
import { estimate, type EstimateChoice, type EstimateResult } from "./estimate";
import type { CatalogArchetype, HistoryView, ModeCatalog, PerTrade, RegimeChoice, TradeTuple, WizardBacktest, WizardInput, WizardLoad, FirstPlanState } from "./types";

// ---------------------------------------------------------------- 数字

/** 百分数：正数带加号；取不到是「—」 */
export function pct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}
/** 涨红跌绿 */
export const tone = (v: number | null | undefined): string => v === null || v === undefined || v === 0 || !Number.isFinite(v) ? "text-1" : v > 0 ? "text-up" : "text-down";
/** 金额（元）：带千分位 */
export const yuan = (v: number | null | undefined): string => v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Math.round(v).toLocaleString("zh-CN")} 元`;
/** 价格 */
export const price = (v: number | null | undefined): string => v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(2);
/** 「2026-12-16」→「12-16」 */
export const md = (day: string | null | undefined): string => day ? day.slice(5) : "—";
/** 两个日子之间大约几年（至少 1） */
export function yearsBetween(first: string, last: string): number {
  const ms = Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(1, Math.round(ms / 86_400_000 / 365)) : 1;
}

export const REGIME_LABELS = ["冰点", "低迷", "中性", "活跃", "高潮"] as const;
export const CHOICE_LABEL: Record<RegimeChoice, string> = { off: "不做", light: "轻仓", normal: "正常" };
/** 出手日少于这么多天，结论标「样本少」 */
export const FEW_DAYS = 30;
export const NO_AI = "程序按规矩算出，不经过 AI";
export const STATEMENT = "历史统计不代表未来收益，不构成投资建议";
/** 每个出现计划、符合规矩的票、卖法的地方，底部都写这一句 */
export const sourceLine = (name: string, version: number): string => `出自「${name}」第 ${version} 版 · ${NO_AI} · ${STATEMENT}`;

// ---------------------------------------------------------------- 打法体检（首屏）

export interface PerTradeSummary { days: number; trades: number; win_rate: number | null; avg_pct: number | null }

/** 把几档的逐笔统计合在一起：出手天数、笔数相加，赚钱笔数占比和平均每笔按已卖出的笔数加权 */
export function mergeRegimes(rows: readonly PerTrade[]): PerTradeSummary {
  let days = 0, trades = 0, closed = 0, wins = 0, sum = 0;
  for (const r of rows) {
    days += r.days; trades += r.trades;
    if (r.closed && r.win_rate !== null && r.avg_pct !== null) { closed += r.closed; wins += r.win_rate * r.closed; sum += r.avg_pct * r.closed; }
  }
  return { days, trades, win_rate: closed ? Math.round(wins / closed * 10) / 10 : null, avg_pct: closed ? Math.round(sum / closed * 100) / 100 : null };
}

export interface Checkup {
  /** 最大的那句结论 */
  headline: string;
  years: number;
  range: { first: string; last: string };
  everyDay: PerTradeSummary;
  /** 挑行情做：只算落在这几档的那些笔；一档都不赚时是 null */
  picky: { regimes: number[]; summary: PerTradeSummary } | null;
  byRegime: (PerTradeSummary & { label: string; few: boolean })[];
  loses: boolean;
}

export function checkup(a: CatalogArchetype): Checkup {
  const b = a.baseline;
  const years = yearsBetween(a.range.first, a.range.last);
  const byRegime = b.by_regime.map((r, i) => ({ label: REGIME_LABELS[i] ?? "", days: r.days, trades: r.trades, win_rate: r.win_rate, avg_pct: r.avg_pct, few: r.days < FEW_DAYS }));
  const loses = b.every_regime_loses ?? b.by_regime.every((r) => r.avg_pct === null || r.avg_pct <= 0);
  const picked = a.suggested.regimes.flatMap((c, i) => c === "off" ? [] : [i]);
  const everyDay = { days: b.all.days, trades: b.all.trades, win_rate: b.all.win_rate, avg_pct: b.all.avg_pct };
  const avg = b.all.avg_pct;
  const headline = loses ? `过去 ${years} 年，每一档行情平均每笔都是亏的`
    : avg === null ? "过去这段时间没有成交，说不出每笔赚亏"
    : `每天都做，平均每笔${avg >= 0 ? "赚" : "亏"} ${Math.abs(avg).toFixed(2)}%`;
  return {
    headline, years, range: a.range, everyDay, loses, byRegime,
    picky: !loses && picked.length ? { regimes: picked, summary: mergeRegimes(picked.map((i) => b.by_regime[i]!)) } : null,
  };
}

/** 「冰点、低迷」 */
export const regimeNames = (idx: readonly number[]): string => idx.map((i) => REGIME_LABELS[i]).join("、");

// ---------------------------------------------------------------- 战绩 · 历史回测

/** 同期上证：每一天相对「第一天前一个交易日收盘」的涨跌（%），和打法目录同一口径；对不上日子的是 null */
export function indexSeries(days: readonly string[], catalog: Pick<ModeCatalog, "dates" | "benchmark">): (number | null)[] {
  const at = new Map(catalog.dates.map((d, i) => [d, i]));
  const first = days.length ? at.get(days[0]!) : undefined;
  const base = first === undefined ? null : first > 0 ? catalog.benchmark.close[first - 1] ?? null : catalog.benchmark.prev_close ?? null;
  return days.map((d) => {
    const i = at.get(d);
    const close = i === undefined ? null : catalog.benchmark.close[i] ?? null;
    return base && close ? Math.round((close / base - 1) * 10000) / 100 : null;
  });
}

/** 出手天数：有买入的日子数 */
export const buyDays = (rows: readonly TradeTuple[]): number => new Set(rows.map((r) => r[0])).size;

/**
 * 历史回测逐笔按行情冷热分档：看买入前一个交易日（选出这只票那天）收盘的档位，开盘前就知道，和打法目录同一口径。
 * 买入日不在打法数据里（太新或太早）的算进 outside，不硬归档。
 */
export function tradesByRegime(rows: readonly TradeTuple[], catalog: Pick<ModeCatalog, "dates" | "regime_of_day">): { rows: PerTrade[]; outside: number } {
  const at = new Map(catalog.dates.map((d, i) => [d, i]));
  const bins = REGIME_LABELS.map(() => ({ days: new Set<string>(), trades: 0, closed: 0, wins: 0, sum: 0 }));
  let outside = 0;
  for (const r of rows) {
    const i = at.get(r[0]);
    const band = i !== undefined && i > 0 ? catalog.regime_of_day[i - 1] ?? -1 : -1;
    const bin = bins[band];
    if (!bin) { outside++; continue; }
    bin.days.add(r[0]); bin.trades++;
    if (r[6] !== null) { bin.closed++; bin.sum += r[6]; if (r[6] > 0) bin.wins++; }
  }
  return { outside, rows: bins.map((b) => ({ days: b.days.size, trades: b.trades, closed: b.closed,
    win_rate: b.closed ? Math.round(b.wins / b.closed * 1000) / 10 : null, avg_pct: b.closed ? Math.round(b.sum / b.closed * 100) / 100 : null })) };
}

/** 往前数几个月的那天（「2026-12-18」往前 3 个月 →「2026-09-18」） */
const monthsBefore = (day: string, n: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

/** 我的模式的历史回测要知道的事（内置模式用打法目录里写好的）：样本少、近 3 个月亏损，各一句白话 */
export function historyNotes(h: Pick<HistoryView, "curve">, daysTraded: number): string[] {
  const notes: string[] = [];
  if (daysTraded < FEW_DAYS) notes.push(`出手只有 ${daysTraded} 天，样本太少，这个结果还不能当真`);
  const last = h.curve.at(-1);
  if (last) {
    const cut = monthsBefore(last.day, 3);
    const from = [...h.curve].reverse().find((p) => p.day <= cut);
    // 曲线太稀（找到的点比 3 个月前早一个月以上）就不说，免得把整段说成近 3 个月
    if (from && from.day >= monthsBefore(last.day, 4)) {
      const recent = ((1 + last.return_pct / 100) / (1 + from.return_pct / 100) - 1) * 100;
      if (recent < 0) notes.push(`最近 3 个月是亏的（${pct(recent)}）`);
    }
  }
  return notes;
}

/**
 * 保存以后页面顶上那一句话：第一份计划怎么样（后端 first_plan.note 原话，日子由后端定），
 * 没开始记就写原因（record_note 原话），再说历史回测起没起。
 */
export function savedLine(s: { record_note: string | null; first_plan?: FirstPlanState; backtest: WizardBacktest | null }): string {
  const record = s.first_plan ? `定好了。${s.first_plan.note}` : s.record_note ? `定好了，但还没开始记：${s.record_note}` : "定好了";
  const run = !s.backtest ? "" : s.backtest.status === "running" ? "历史回测正在跑，跑完在「战绩」里看" : `历史回测这次没跑：${s.backtest.note}`;
  return [record, run].filter(Boolean).join("；") + "。";
}

// ---------------------------------------------------------------- 三步向导

export interface WizardState {
  name: string;
  /** 用户自己改过名字就不再自动起名 */
  named: boolean;
  archetypes: string[];
  filters: { cap: number; pos: number; turnover: number };
  regimes: RegimeChoice[];
  /** 用户自己动过五档就不再跟着打法换默认值 */
  regimesTouched: boolean;
  max_holdings: number;
  per_stock: number;
  stop_loss: number | null;
  max_hold: number;
  /** 用户自己动过「最多拿几天」就不再跟着打法换默认值 */
  holdTouched?: boolean;
}

/**
 * 打法自己的卖法和天数：取 wizard_load.archetypes，没读到时取打法目录里的同名字段（目录没有时两项都缺）。
 * hold_days = 第 3 步「最多拿几天」的默认值；sell = 打法原来的卖法逐条大白话（不含最多拿几天）。
 */
export interface ArchetypeRules { archetypes: readonly { key: string; hold_days?: number | null; sell?: readonly string[] }[]; options?: { max_hold: number } }

/** 「最多拿几天」的默认值：打法自己的天数（几个打法取最长），没有就用 wizard_load 给的通用默认，再没有是 10 天 */
export function defaultHold(keys: readonly string[], rules: ArchetypeRules | null | undefined): number {
  const own = keys.map((k) => rules?.archetypes.find((a) => a.key === k)?.hold_days).filter((x): x is number => typeof x === "number");
  return own.length ? Math.max(...own) : rules?.options?.max_hold ?? 10;
}

export const HOLDINGS = [1, 2, 3, 4, 5] as const;
export const PER_STOCK = [1, 2, 3, 5, 10] as const;
export const STOPS = [null, 5, 7, 10] as const;
export const HOLD_DAYS = [1, 3, 5, 10] as const;
const MAX_ARCHETYPES = 3;
export const NAME_MAX = 24;

/**
 * 几个打法合起来的默认五档：任一个打法建议做的档就做，都不建议的不做（历史上亏钱的档默认不做）。
 * 五档都亏的打法没有「不亏的档」可挑，默认五档都正常（照实提示它每档都亏），不让人一进来就是 0 天。
 */
export function defaultRegimes(keys: readonly string[], catalog: Pick<ModeCatalog, "archetypes">): RegimeChoice[] {
  const picked = keys.map((k) => catalog.archetypes.find((a) => a.key === k)).filter((a): a is CatalogArchetype => !!a);
  const own = (a: CatalogArchetype): RegimeChoice[] => a.suggested.regimes.every((c) => c === "off") ? REGIME_LABELS.map(() => "normal") : a.suggested.regimes;
  return REGIME_LABELS.map((_, i) => picked.some((a) => own(a)[i] !== "off") ? "normal" : "off");
}

/**
 * 第 2 步「过去平均每笔」：按第 1 步的打法和「再挑一挑」现算，仓位用体检「每天都做」那一套（5 只、每只 2 成、按原卖法），
 * 按选出那天收盘的行情档拆开。没选筛选时和打法目录的基线逐字段一样。逐笔数据没到是 null。
 */
export function regimeTable(s: WizardState, catalog: ModeCatalog, picks: Record<string, unknown[] | undefined>): EstimateResult["by_regime"] | null {
  const picked = s.archetypes.map((k) => catalog.archetypes.find((a) => a.key === k)).filter((a): a is CatalogArchetype => !!a);
  if (!picked.length) return null;
  const lists = picked.map((a) => picks[a.key]);
  if (lists.some((l) => !l)) return null;
  const base = picked[0]!.baseline.choice;
  const filters: Record<string, number> = {};
  for (const [k, v] of Object.entries(s.filters)) if (v) filters[k] = v;
  return estimate(lists as Parameters<typeof estimate>[0], picked.map((a) => a.top), catalog.regime_of_day,
    { regimes: REGIME_LABELS.map(() => "normal"), max_hold: base.max_hold, weight: base.weight, stop: base.stop, max_days: base.max_days, ...(Object.keys(filters).length ? { filters } : {}) },
    catalog.filters).by_regime;
}

/** 一档档看都不赚（没成交的档不算赚） */
export const everyRegimeLoses = (rows: readonly { avg_pct: number | null }[]): boolean => rows.every((r) => r.avg_pct === null || r.avg_pct <= 0);

/** 估算的一句人话：20 万按这套选择过去 N 年会变成多少 */
export const CAPITAL = 200_000;
export function estimateHeadline(e: { years: number; total_pct: number; benchmark_pct: number | null }, hide: boolean): string {
  const end = CAPITAL * (1 + e.total_pct / 100);
  // 剩不到 0.1 万时写「0.0 万」像出了错，照实说几乎亏光（隐私模式照旧遮住，不透露剩多少）
  if (!hide && end < 1_000) return `照这样做，过去 ${e.years} 年 20 万几乎亏光，剩不到 0.1 万`;
  const money = hide ? "••••" : `${(end / 10_000).toFixed(1)} 万`;
  return `照这样做，过去 ${e.years} 年 20 万会变成 ${money}` + (e.total_pct >= 0 && e.benchmark_pct !== null ? `，同期上证 ${pct(e.benchmark_pct)}` : "");
}

export function autoName(keys: readonly string[], catalog: Pick<ModeCatalog, "archetypes">): string {
  const labels = keys.map((k) => catalog.archetypes.find((a) => a.key === k)?.label ?? k);
  return labels.length ? `我的${labels.join(" + ")}`.slice(0, NAME_MAX) : "我的模式";
}

/** 新建：照首屏选的打法给默认值（和体检「每天都做」同一套仓位：5 只、每只 2 成、不另设止损、最多 10 天） */
export function newWizard(keys: readonly string[], catalog: Pick<ModeCatalog, "archetypes">, rules?: ArchetypeRules | null): WizardState {
  const archetypes = keys.filter((k) => catalog.archetypes.some((a) => a.key === k)).slice(0, MAX_ARCHETYPES);
  return {
    name: autoName(archetypes, catalog), named: false, archetypes,
    filters: { cap: 0, pos: 0, turnover: 0 },
    regimes: defaultRegimes(archetypes, catalog), regimesTouched: false,
    max_holdings: 5, per_stock: 2, stop_loss: null, max_hold: defaultHold(archetypes, rules),
  };
}

/** 改规矩：带着现值进向导 */
export function fromLoad(load: WizardLoad): WizardState {
  const o = load.options;
  return {
    name: o.name, named: true, archetypes: [...o.archetypes],
    filters: { cap: o.filters?.cap ?? 0, pos: o.filters?.pos ?? 0, turnover: o.filters?.turnover ?? 0 },
    regimes: [...o.regimes], regimesTouched: true,
    max_holdings: o.max_holdings, per_stock: o.per_stock, stop_loss: o.stop_loss, max_hold: o.max_hold, holdTouched: true,
  };
}

/** 选一个打法 / 取消一个；最多 3 个。没动过五档的跟着换默认值，没改过名字的跟着换名字 */
export function toggleArchetype(s: WizardState, key: string, catalog: Pick<ModeCatalog, "archetypes">, rules?: ArchetypeRules | null): WizardState {
  const on = s.archetypes.includes(key);
  if (!on && s.archetypes.length >= MAX_ARCHETYPES) return s;
  const archetypes = on ? s.archetypes.filter((k) => k !== key) : [...s.archetypes, key];
  return {
    ...s, archetypes,
    regimes: s.regimesTouched ? s.regimes : defaultRegimes(archetypes, catalog),
    name: s.named ? s.name : autoName(archetypes, catalog),
    max_hold: s.holdTouched || !rules ? s.max_hold : defaultHold(archetypes, rules),
  };
}

/** 估算入参 */
export function choiceOf(s: WizardState): EstimateChoice {
  const filters: Record<string, number> = {};
  for (const [k, v] of Object.entries(s.filters)) if (v) filters[k] = v;
  return { regimes: [...s.regimes], max_hold: s.max_holdings, weight: s.per_stock / 10, stop: s.stop_loss, max_days: s.max_hold, ...(Object.keys(filters).length ? { filters } : {}) };
}

/** 保存入参（和后端 checkWizard 收的一样；「再挑一挑」没选的组不写） */
export function payloadOf(s: WizardState): WizardInput {
  const filters: NonNullable<WizardInput["filters"]> = {};
  if (s.filters.cap) filters.cap = s.filters.cap;
  if (s.filters.pos) filters.pos = s.filters.pos;
  if (s.filters.turnover) filters.turnover = s.filters.turnover;
  return {
    name: s.name.trim(), archetypes: [...s.archetypes], regimes: [...s.regimes],
    max_holdings: s.max_holdings, per_stock: s.per_stock, stop_loss: s.stop_loss, max_hold: s.max_hold,
    ...(Object.keys(filters).length ? { filters } : {}),
  };
}

/**
 * 买卖一个来回的成本（%）：打法目录逐笔记录里的买入价已含买入滑点 0.1%，估算每笔卖出再扣目录的 cost_pct
 * （卖出滑点、印花税、两边佣金），合起来就是往返成本，和正式回测一致。
 */
export const BUY_SLIPPAGE_PCT = 0.1;
export const roundTripCost = (catalog: Pick<ModeCatalog, "cost_pct">): string => `${Math.round((catalog.cost_pct + BUY_SLIPPAGE_PCT) * 100) / 100}%`;
/** 页面上说成本的那半句 */
export const costLine = (catalog: Pick<ModeCatalog, "cost_pct">): string => `每笔已扣买卖成本（往返约 ${roundTripCost(catalog)}）`;

export interface Estimate extends EstimateResult { benchmark_pct: number | null; years: number; first: string; last: string; /** 每笔卖出扣的成本（%），取自打法目录 */ cost_pct: number }

/** 按现在的选择估算（选中的打法逐笔数据都到了才算；没到是 null，界面写「正在算」） */
export function estimateOf(s: WizardState, catalog: ModeCatalog, picks: Record<string, unknown[] | undefined>): Estimate | null {
  if (!s.archetypes.length) return null;
  const lists = s.archetypes.map((k) => picks[k]);
  if (lists.some((l) => !l)) return null;
  const tops = s.archetypes.map((k) => catalog.archetypes.find((a) => a.key === k)?.top ?? 5);
  const r = estimate(lists as Parameters<typeof estimate>[0], tops, catalog.regime_of_day, choiceOf(s), catalog.filters);
  const first = catalog.dates[0] ?? catalog.panel.first, last = catalog.dates.at(-1) ?? catalog.panel.last;
  return { ...r, benchmark_pct: benchmarkPct(catalog), years: yearsBetween(first, last), first, last, cost_pct: catalog.cost_pct };
}

/** 同期上证：整段从第一天前一天收盘到最后一天收盘 */
export function benchmarkPct(catalog: Pick<ModeCatalog, "benchmark">): number | null {
  const base = catalog.benchmark.prev_close ?? catalog.benchmark.close[0];
  const end = catalog.benchmark.close.at(-1);
  if (!base || end === null || end === undefined) return null;
  return Math.round((end / base - 1) * 10000) / 100;
}

// ---------------------------------------------------------------- 四句规矩（确认屏）

// 打法原来的止损那一句，和后端 sellPlain（orchestrator/src/finance/mode_plain.ts）的写法一样
const OWN_STOP = /^跌 [\d.]+% 止损$/;

/** 这几句卖法里有没有打法原来的止损（几个打法时句子前面带「打法名：」） */
export const hasOwnStop = (lines: readonly string[]): boolean => lines.some((t) => OWN_STOP.test(t.replace(/^[^：]*：/, "")));

/**
 * 「怎么卖」逐条：打法原来的卖法一条一行（几个打法时前面带打法名，同一句只写一次），再加第 3 步的止损和天数。
 * 第 3 步设了「亏多少卖」就换掉打法原来的止损那一句：保存时（后端 tunedTactic）也是换掉，不是另加一条。
 * 打法的卖法没读到（wizard_load 和目录都没有）时退回一句「按打法原来的卖法」。
 */
export function sellLines(s: Pick<WizardState, "stop_loss" | "max_hold">, picked: readonly Pick<CatalogArchetype, "key" | "label">[], rules?: ArchetypeRules | null): string[] {
  const own = picked.map((a) => ({ label: a.label, sell: rules?.archetypes.find((x) => x.key === a.key)?.sell }));
  const known = own.length > 0 && own.every((o) => Array.isArray(o.sell));
  const lines: string[] = [];
  if (known) {
    const all = own.flatMap((o) => o.sell!.filter((t) => s.stop_loss === null || !OWN_STOP.test(t)).map((t) => ({ label: o.label, t })));
    const same = (t: string) => all.filter((x) => x.t === t).length === own.length;
    for (const { label, t } of all) {
      const line = own.length > 1 && !same(t) ? `${label}：${t}` : t;
      if (!lines.includes(line)) lines.push(line);
    }
  } else lines.push("按打法原来的卖法");
  if (s.stop_loss !== null) lines.push(`跌 ${s.stop_loss}% 止损`);
  lines.push(`最多拿 ${s.max_hold} 天，到期收盘卖`);
  return lines;
}

export interface PlainRule { key: "when" | "what" | "sell" | "size"; title: string; text: string }

export function fourRules(s: WizardState, catalog: Pick<ModeCatalog, "archetypes" | "filters">, rules?: ArchetypeRules | null): PlainRule[] {
  const picked = s.archetypes.map((k) => catalog.archetypes.find((a) => a.key === k)).filter((a): a is CatalogArchetype => !!a);
  const group = (c: RegimeChoice) => s.regimes.flatMap((r, i) => r === c ? [i] : []);
  const normal = group("normal"), light = group("light");
  const when = !normal.length && !light.length ? "五档都选了不做：这套规矩不会出手"
    : [normal.length ? `${regimeNames(normal)}正常出手` : "", light.length ? `${regimeNames(light)}轻仓（每只减半）` : "",
      normal.length + light.length < 5 ? "其余休息" : ""].filter(Boolean).join("，");
  const narrowed = catalog.filters.flatMap((g) => {
    const i = s.filters[g.key as keyof WizardState["filters"]] ?? 0;
    return i ? [`${g.label}${g.options[i]?.label ?? ""}`] : [];
  });
  const what = picked.map((a) => `${a.label}：${a.blurb}`).join("；") + (narrowed.length ? `；只挑${narrowed.join("、")}的` : "");
  const sell = sellLines(s, picked, rules).join("\n");
  const size = `最多同时拿 ${s.max_holdings} 只，每只最多 ${s.per_stock} 成（模拟本金 20 万）`;
  return [
    { key: "when", title: "什么行情出手", text: when },
    { key: "what", title: "买什么", text: what || "还没选打法" },
    { key: "sell", title: "怎么卖", text: sell },
    { key: "size", title: "下多大注", text: size },
  ];
}

/**
 * 「当时因为什么买」缩成一行（和后端 mode_plain.ts 的 shortBuyReasonText 同一规则；内置模式的逐笔是静态文件，页面上缩）：
 * 「冰点打首板·打首板（v1）：按「成交额」从大到小排在该战法当天第 1 名」→「打首板 · 当天成交额第 1」。已经缩过的、认不出的原样留着。
 */
export function shortBuyReason(text: string): string {
  const i = text.indexOf("：");
  if (i < 0) return text;
  const raw = text.slice(0, i).replace(/（v\d+）\s*$/, "").trim();
  const j = raw.lastIndexOf("·");
  const name = (j >= 0 ? raw.slice(j + 1) : raw).trim() || raw;
  const r = text.slice(i + 1).trim();
  let m = /^按「(.+?)」(从大到小|从小到大)排在该战法当天第 (\d+) 名$/.exec(r);
  let why = r;
  if (m) why = `当天${m[1]}${m[2] === "从大到小" ? "" : "从小到大"}第 ${m[3]}`;
  else if ((m = /^(.+?) · (.+?)降序 · 第 (\d+) 名$/.exec(r))) why = `${m[1]} · ${m[2]}第 ${m[3]}`;
  else if ((m = /^(.+?)，排第 (\d+) 名$/.exec(r))) why = `${m[1]}第 ${m[2]}`;
  else if (r.startsWith("按涨停分档")) why = "按涨停分档排序";
  return [name, why].filter(Boolean).join(" · ");
}
