/** 净值从 1 开始，百分比字段已乘 100。每笔贡献的单位是百分点。 */
export interface ReturnPoint {
  date: string;
  nav: number;
  return_pct: number;
  day_pct: number;
  drawdown_pct: number;
  cash_pct: number;
  buys: number;
  sells: number;
  holdings: number;
}

export interface ReturnTrade {
  event_date: string;
  code: string;
  name: string;
  theme: string | null;
  buy_date: string;
  buy_price: number;
  buy_time: string | null;
  sell_date: string | null;
  sell_price: number | null;
  sell_time: string | null;
  exit_reason: string | null;
  weight_pct: number;
  allocated: number;
  return_pct: number;
  contribution_pp: number;
  /** 从买入日到卖出或截止日的累计净回报，按交易日定位。 */
  marks: number[];
}

export interface ReturnPath {
  available: boolean;
  partial?: boolean;
  reason: string | null;
  hold_days: number;
  points: ReturnPoint[];
  trades: ReturnTrade[];
  skipped: number;
  return_pct: number | null;
  max_drawdown_pct: number | null;
  win_rate: number | null;
  closed: number;
  avg_return_pct: number | null;
  avg_position_pct?: number | null;
}

export interface PathStats {
  nav_return_pct?: number | null;
  nav_drawdown_pct?: number | null;
  nav_closed?: number;
  nav_avg_return_pct?: number | null;
  nav_avg_position_pct?: number | null;
  nav_win_rate?: number | null;
  nav_reason?: string | null;
  nav_trades?: number;
  nav_day_count?: number;
}

export type DailyLot = {
  trade: ReturnTrade;
  action: "买入" | "持有" | "卖出";
  returnPct: number;
  contribution: number;
};

/** marks 是逐笔累计收益，逐日差分乘下单份额，即该笔对当天净值增减的贡献。 */
export function dayLots(path: ReturnPath, indices: Map<string, number>, index: number): DailyLot[] {
  const day = path.points[index];
  if (!day) return [];
  const base = path.points[index - 1]?.nav ?? 1;
  const rows: DailyLot[] = [];
  for (const trade of path.trades) {
    const open = indices.get(trade.buy_date);
    if (open === undefined || open > index || (trade.sell_date && trade.sell_date < day.date)) continue;
    const i = index - open;
    const mark = trade.marks[i];
    const prior = i === 0 ? 0 : trade.marks[i - 1];
    if (!Number.isFinite(mark) || !Number.isFinite(prior) || !(base > 0)) continue;
    rows.push({
      trade, action: trade.sell_date === day.date ? "卖出" : i === 0 ? "买入" : "持有",
      returnPct: mark!, contribution: (mark! - prior!) * trade.allocated / base,
    });
  }
  return rows.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
}

export function formatPoints(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0.00";
  if (Math.abs(value) < 0.0001) return value > 0 ? "<+0.0001" : ">-0.0001";
  return (value > 0 ? "+" : "") + value.toFixed(Math.abs(value) < 0.01 ? 4 : 2);
}
