/**
 * 持仓 = **交易流水按日期重放**的结果。台账只存用户写下的每一笔(期初持仓 / 买入 / 卖出 / 现金分红 / 送转拆股),
 * 持有多少、成本多少、已实现盈亏多少都在这里算出来,不另存一份 —— 存两份就会有两个真相。
 *
 * 🔴 两种成本法:先进先出(fifo)按买入批次逐批扣;移动加权平均(average)卖出不改均价。
 *    持有数量两者相同,成本与已实现盈亏不同 —— 界面要写明当前用的是哪一种。
 * 🔴 现金分红单独记为收入,不改持仓成本;费用计入买入成本、从卖出所得里扣。
 * 🔴 数据不对的流水(卖出超过持有、缺价格、比例不对……)逐条写原因、**不参与计算**,不猜也不补。
 *    跳过一笔卖出会让之后的持有数偏大 —— 所以问题清单必须摆在持仓明细旁边,不能藏。
 * 🔴 同一天:先送转(除权日的成交已按新股本计价),其余按录入顺序(created_at)。
 * 🔴 期初持仓的成本可以是负数:分红 / 送转摊薄之后真实存在(开源版 issue #3)。
 * 🔴 按(账户, 代码)分别重放(审查 D #3):两个账户同一只票合在一起算,均价、清仓判断、已实现盈亏全错。
 *    页面按代码合并展示时,各账户分别重放后再合计(股数、成本相加;盈亏各自结转后相加),不先合并流水。
 *    没写账户的送转对这只票的所有账户生效;没写账户的现金分红只有一个账户拿着这只票时记到它名下。
 *
 * 纯函数:不读文件、不取行情。读台账、迁移旧持仓在 `holdings_view.ts`。
 */
import type { LedgerIssue, LedgerRecord } from "../ledger.ts";
import { currentCode, withCurrentCode } from "./bse_codes.ts";

export type CostMethod = "fifo" | "average";
export const COST_METHODS: Record<CostMethod, string> = { fifo: "先进先出", average: "移动加权平均" };
export const TRADE_TYPES = ["opening", "buy", "sell", "dividend", "split"] as const;
export type TradeType = (typeof TRADE_TYPES)[number];

export interface Trade {
  id: string; symbol: string; name: string; account: string; type: string; date: string;
  shares: number | null; price: number | null; fee: number | null; amount: number | null; ratio: number | null;
  note: string; migrated_from: string; created_at: string;
}
export interface TradeIssue { id: string; symbol: string; date: string; type: string; why: string }
/** 先进先出的一个买入批次;unit_cost 已含买入费用、已按送转换算 */
export interface Lot { trade_id: string; date: string; shares: number; unit_cost: number }
export interface HoldingRow {
  symbol: string; name: string; shares: number;
  /** 每股成本(按所选成本法);cost_total = unit_cost × shares */
  unit_cost: number; cost_total: number;
  /** 当前这段持有从哪天开始(清仓后再买从新的一天算) */
  opened_at: string;
  lots: Lot[];
  realized_pnl: number; dividends: number; fees: number; trade_count: number;
}
export interface RealizedRow { trade_id: string; symbol: string; date: string; shares: number; proceeds: number; cost: number; pnl: number }
export interface DividendRow { trade_id: string; symbol: string; date: string; amount: number }
/** 已经卖光、但有过已实现盈亏或分红的代码 */
export interface ClosedRow { symbol: string; name: string; realized_pnl: number; dividends: number; fees: number; last_date: string }
export interface ReplayResult {
  method: CostMethod;
  holdings: HoldingRow[];
  closed: ClosedRow[];
  realized: RealizedRow[];
  dividends: DividendRow[];
  issues: TradeIssue[];
}

/** 浮点余量:卖出 100 股、买入时是 33.333…×3 这类,差一点点不该报「卖超」 */
const EPS = 1e-8;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// 🔴 先判 NaN:`2025-13-01` 这种月份不存在的,new Date 得到 Invalid Date,toISOString 会直接抛错(导入预览 500)
const realDay = (s: string) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** 台账记录、导入草稿读成流水只有这一个入口。代码一律是现在的：北交所换代码前后的成交算同一只股票（见 bse_codes.ts） */
export function tradeOf(r: LedgerRecord): Trade {
  return {
    id: r.id, symbol: currentCode(str(r.symbol)), name: str(r.name), account: str(r.account), type: str(r.type), date: str(r.date),
    shares: num(r.shares), price: num(r.price), fee: num(r.fee), amount: num(r.amount), ratio: num(r.ratio),
    note: str(r.note), migrated_from: str(r.migrated_from), created_at: str(r.created_at),
  };
}

/** 重放顺序:日期 → 同日先送转 → 录入顺序 → id(保证同输入同输出) */
export function replayOrder(a: Trade, b: Trade): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const sa = a.type === "split" ? 0 : 1, sb = b.type === "split" ? 0 : 1;
  if (sa !== sb) return sa - sb;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 单笔流水自身的字段是否够算(不看前后文)。返回原因;够算返回 null */
/**
 * B 股(沪 900、深 200 开头)按美元、港元计价,而六位代码在这里一律按 A 股、人民币算 ——
 * 记进来会把美元、港元金额直接加进人民币合计(第四轮审计 C1)。支持之前先明确拒收。
 */
export const B_SHARE = /^(?:900|200)\d{3}$/;
export const B_SHARE_UNSUPPORTED = "B 股（900、200 开头）暂不支持：按美元、港元计价，并进人民币合计会算错";

export function tradeProblem(t: Trade): string | null {
  if (!t.symbol) return "没有代码";
  if (B_SHARE.test(t.symbol)) return B_SHARE_UNSUPPORTED;
  if (!(TRADE_TYPES as readonly string[]).includes(t.type)) return `类型「${t.type || "空"}」不认识`;
  if (!realDay(t.date)) return `日期「${t.date || "空"}」不是有效日期`;
  const pos = (v: number | null) => v !== null && v > 0;
  const feeOk = t.fee === null || t.fee >= 0;
  switch (t.type as TradeType) {
    case "opening":
      if (!pos(t.shares)) return "期初持仓要写大于 0 的数量";
      if (t.price === null) return "期初持仓要写每股成本";
      return null;
    case "buy":
    case "sell":
      if (!pos(t.shares)) return `${t.type === "buy" ? "买入" : "卖出"}要写大于 0 的数量`;
      if (!pos(t.price)) return `${t.type === "buy" ? "买入" : "卖出"}要写大于 0 的成交价`;
      if (!feeOk) return "费用不能是负数";
      return null;
    case "dividend":
      if (!pos(t.amount)) return "现金分红要写大于 0 的到账金额";
      return null;
    case "split":
      if (!pos(t.ratio)) return "送转拆股要写大于 0 的比例（每 1 股变成几股，如 10 转 5 写 1.5）";
      return null;
  }
}

interface Book {
  account: string; symbol: string; name: string;
  lots: Lot[]; // fifo
  shares: number; cost: number; // average:总股数、总成本
  opened_at: string;
  realized: number; dividends: number; fees: number; trades: number; last: string;
}

const heldShares = (b: Book, method: CostMethod) => (method === "fifo" ? b.lots.reduce((s, l) => s + l.shares, 0) : b.shares);

/** 重放分组键:账户 + 代码 */
export const bookKey = (account: string, symbol: string) => `${account}\u0000${symbol}`;

/**
 * 没写账户的卖出记到哪一本(持仓页和交易日志同一条规则):
 * - 无账户那一本自己就够卖:照旧在无账户那一本里配对(全在页面上录的流水都走这里);
 * - 否则只有一个写了账户的本子拿着这只票:记到它名下(旧持有记录迁移成期初流水时带了账户,页面录的卖出没有账户);
 * - 多个账户都拿着:不猜,报出来让用户写明账户;
 * - 都没拿着:落回无账户那一本,照常报卖超。
 */
export function sellAccountFor(n: number, holders: readonly { account: string; held: number }[]): { account: string } | { why: string } {
  const own = holders.find((h) => !h.account);
  if (own && own.held >= n - EPS) return { account: "" };
  const named = holders.filter((h) => h.account && h.held > EPS);
  if (named.length === 1) return { account: named[0]!.account };
  if (named.length > 1) return { why: `卖出没写账户，有多个账户（${named.map((h) => h.account).join("、")}）持有这只票，请在这笔卖出里写明账户` };
  return { account: "" };
}

/**
 * 没写账户的买入:无账户那一本空着、而只有一个写了账户的本子拿着这只票时,记到它名下 ——
 * 否则「期初带账户 + 页面上补仓 + 一次卖光」会被拆成两本,卖出凑不够任何一本(以前按代码合并时是对的)。
 */
export function buyAccountFor(holders: readonly { account: string; held: number }[]): string {
  if ((holders.find((h) => !h.account)?.held ?? 0) > EPS) return "";
  const named = holders.filter((h) => h.account && h.held > EPS);
  return named.length === 1 ? named[0]!.account : "";
}

export function replayTrades(trades: readonly Trade[], method: CostMethod): ReplayResult {
  const books = new Map<string, Book>();
  const realized: RealizedRow[] = [];
  const dividends: DividendRow[] = [];
  const issues: TradeIssue[] = [];
  const issue = (t: Trade, why: string) => issues.push({ id: t.id, symbol: t.symbol, date: t.date, type: t.type, why });
  const bookOf = (account: string, symbol: string): Book => {
    const k = bookKey(account, symbol);
    let b = books.get(k);
    if (!b) { b = { account, symbol, name: "", lots: [], shares: 0, cost: 0, opened_at: "", realized: 0, dividends: 0, fees: 0, trades: 0, last: "" }; books.set(k, b); }
    return b;
  };
  const booksOf = (symbol: string) => [...books.values()].filter((x) => x.symbol === symbol);

  for (const t of [...trades].sort(replayOrder)) {
    const bad = tradeProblem(t);
    if (bad) { issue(t, bad); continue; }
    if (t.type === "split" && !t.account) {
      // 没写账户的送转是公司行为:这只票的每个账户都按比例变;一个账户都没有时照旧记一本(见下)
      const all = booksOf(t.symbol);
      for (const b of all.length ? all : [bookOf("", t.symbol)]) {
        const held = heldShares(b, method), r = t.ratio!;
        for (const lot of b.lots) { lot.shares *= r; lot.unit_cost /= r; }
        if (held > EPS) b.shares *= r;
        if (t.name) b.name = t.name;
        b.trades += 1; b.last = t.date;
      }
      continue;
    }
    let account = t.account;
    if (t.type === "dividend" && !account) {
      const all = booksOf(t.symbol);
      if (all.length === 1) account = all[0]!.account;
    }
    if ((t.type === "sell" || t.type === "buy" || t.type === "opening") && !account) {
      const holders = booksOf(t.symbol).map((x) => ({ account: x.account, held: heldShares(x, method) }));
      if (t.type === "sell") {
        const pick = sellAccountFor(t.shares!, holders);
        if ("why" in pick) { issue(t, pick.why); continue; }
        account = pick.account;
      } else account = buyAccountFor(holders);
    }
    const b = bookOf(account, t.symbol);
    const held = heldShares(b, method);
    if (t.type === "opening" || t.type === "buy") {
      const n = t.shares!, fee = t.type === "buy" ? (t.fee ?? 0) : 0;
      const total = n * t.price! + fee;
      if (held <= EPS) { b.opened_at = t.date; b.lots = []; b.shares = 0; b.cost = 0; }
      b.lots.push({ trade_id: t.id, date: t.date, shares: n, unit_cost: total / n });
      b.shares += n; b.cost += total; b.fees += fee;
    } else if (t.type === "sell") {
      const n = t.shares!, fee = t.fee ?? 0;
      if (n > held + EPS) { issue(t, `卖出 ${n} 股，超过当时持有的 ${round(held)} 股（之前的买入或送转可能没录）`); continue; }
      let cost = 0;
      if (method === "fifo") {
        let left = n;
        while (left > EPS && b.lots.length) {
          const lot = b.lots[0]!;
          const take = Math.min(lot.shares, left);
          cost += take * lot.unit_cost; lot.shares -= take; left -= take;
          if (lot.shares <= EPS) b.lots.shift();
        }
      } else {
        cost = b.shares > EPS ? (b.cost / b.shares) * n : 0;
      }
      // 两种成本法都维护总股数(fifo 也要,送转 / 清仓判断用同一个数)
      b.cost -= method === "average" ? cost : 0;
      b.shares -= n;
      const proceeds = n * t.price! - fee;
      realized.push({ trade_id: t.id, symbol: t.symbol, date: t.date, shares: n, proceeds, cost, pnl: proceeds - cost });
      b.realized += proceeds - cost; b.fees += fee;
      if (heldShares(b, method) <= EPS || b.shares <= EPS) { b.lots = []; b.shares = 0; b.cost = 0; }
    } else if (t.type === "dividend") {
      dividends.push({ trade_id: t.id, symbol: t.symbol, date: t.date, amount: t.amount! });
      b.dividends += t.amount!;
    } else if (t.type === "split") {
      // 空仓时也照收、不改股数:港美股算收益率时要靠它把拆股前的价格还原(卖光后拆股、之后又买回)
      const r = t.ratio!;
      for (const lot of b.lots) { lot.shares *= r; lot.unit_cost /= r; }
      if (held > EPS) b.shares *= r; // 平均法总成本不变
    }
    if (t.name) b.name = t.name;
    b.trades += 1; b.last = t.date;
  }

  // 各账户分别重放完,再按代码合计给页面:股数、成本相加,已实现盈亏 / 分红 / 费用各自结转后相加
  const holdings: HoldingRow[] = [];
  const closed: ClosedRow[] = [];
  const bySymbol = new Map<string, Book[]>();
  for (const b of books.values()) bySymbol.set(b.symbol, [...(bySymbol.get(b.symbol) ?? []), b]);
  for (const [symbol, group] of [...bySymbol].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const name = group.reduce((nm, b) => (b.name && (!nm.last || b.last >= nm.last) ? { name: b.name, last: b.last } : nm), { name: "", last: "" }).name;
    const sum = (f: (b: Book) => number) => group.reduce((a, b) => a + f(b), 0);
    const realizedPnl = sum((b) => b.realized), divs = sum((b) => b.dividends), fees = sum((b) => b.fees);
    const open = group.filter((b) => heldShares(b, method) > EPS);
    if (open.length) {
      const shares = sum((b) => (heldShares(b, method) > EPS ? heldShares(b, method) : 0));
      const costTotal = open.reduce((a, b) => a + (method === "fifo" ? b.lots.reduce((s, l) => s + l.shares * l.unit_cost, 0) : b.cost), 0);
      const lots = method === "fifo" ? open.flatMap((b) => b.lots.map((l) => ({ ...l }))).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)) : [];
      holdings.push({ symbol, name, shares, unit_cost: costTotal / shares, cost_total: costTotal, opened_at: open.map((b) => b.opened_at).sort()[0]!,
        lots, realized_pnl: realizedPnl, dividends: divs, fees, trade_count: sum((b) => b.trades) });
    } else if (realizedPnl !== 0 || divs !== 0) {
      closed.push({ symbol, name, realized_pnl: realizedPnl, dividends: divs, fees, last_date: group.map((b) => b.last).sort().at(-1)! });
    }
  }
  return { method, holdings, closed, realized, dividends, issues };
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** 算「现在持有什么」要读的台账种类(`heldFromLedger` 用) */
export const HELD_KINDS = ["trade", "position"] as const;
/** 持有 + 自选 */
export const MY_STOCK_KINDS = [...HELD_KINDS, "watch"] as const;

/**
 * 现在持有哪些代码(候选池「我的持仓」、事件日历、判据回看用):流水重放后数量 > 0 的,
 * 加上还没迁移成流水的旧持有记录(迁移冲突留着没处理的那些,用户眼里仍是持有)。
 * 🔴 字段不合台账规则的流水不算(与持仓页同口径):issues 传台账快照里的问题清单。
 */
export function heldFromLedger(recs: Readonly<Record<string, readonly LedgerRecord[]>>, issues: Readonly<Record<string, readonly LedgerIssue[]>> = {}): { symbol: string; name: string }[] {
  const trades = (recs.trade ?? []).map(tradeOf);
  const bad = new Set((issues.trade ?? []).map((i) => i.id));
  const out = new Map<string, string>();
  for (const h of replayTrades(trades.filter((t) => !bad.has(t.id)), "average").holdings) out.set(h.symbol, h.name);
  const migrated = new Set(trades.map((t) => t.migrated_from).filter(Boolean));
  for (const r of (recs.position ?? []).map(withCurrentCode)) {
    const s = str(r.symbol);
    if (!s || migrated.has(r.id) || !((num(r.shares) ?? 0) > 0)) continue;
    if (!out.has(s) || !out.get(s)) out.set(s, str(r.name) || out.get(s) || "");
  }
  return [...out].map(([symbol, name]) => ({ symbol, name })).sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
}
