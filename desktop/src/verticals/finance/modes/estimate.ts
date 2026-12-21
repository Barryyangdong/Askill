/**
 * 三步向导的「估算」：在打法目录预先算好的逐笔记录（picks）上，按用户的选择模拟一个账户。
 * 照 backtest/tactics/catalog.py 的 estimate() 逐步重写，数字逐字段对得上 desktop/test/fixtures/modeEstimateGolden.json。
 * 纯程序计算，不联网、不经模型。口径（先卖后买、轮流取、信号日收盘的行情档）见 catalog.py 的说明，改这里要连带改那边。
 */

/** 一笔入选：[信号日, 名次, 买入日（买不进 -1）, 逐日价格, 原规则第几天卖, 原规则卖出收益, 股票, [盘子, 位置, 换手]] */
export type Pick = [number, number, number, PathDay[], number, number | null, number, number[]];
/** 买入后逐日 [开, 低, 收] 或 [开, 低, 收, 标记]，都是相对买入价的涨跌幅（%） */
export type PathDay = [number, number, number] | [number, number, number, number];

export type RegimeChoice = "off" | "light" | "normal";
export interface FilterGroup { key: string; options: unknown[] }
export interface EstimateChoice {
  regimes: RegimeChoice[];
  /** 最多同时拿几只 */
  max_hold: number;
  /** 每只最多几成，0–1 的小数 */
  weight: number;
  /** 亏多少卖（%）；null = 不设 */
  stop: number | null;
  /** 最多拿几天 */
  max_days: number;
  filters?: Partial<Record<string, number>>;
}
export interface EstimateResult {
  days_traded: number; trades: number; closed: number; wins: number;
  win_rate: number | null; total_pct: number; max_dd_pct: number; curve: number[];
  /** 按信号日收盘的行情档拆开（冰点 → 高潮）：出手天数、笔数、已卖出笔数、赚钱笔数占比、平均每笔（%，已扣成本） */
  by_regime: { days: number; trades: number; closed: number; win_rate: number | null; avg_pct: number | null }[];
}

export const COST_PCT = 0.2;
export const LIGHT = 0.5;
const CHOICES: readonly RegimeChoice[] = ["off", "light", "normal"];

/** 四舍五入，正中间的往远离 0 的方向取（和 catalog.py 的 round_half 同一个式子，不出现 −0） */
export function roundHalf(x: number, digits: number): number {
  const scale = 10 ** digits;
  const v = Math.floor(Math.abs(x) * scale + 0.5) / scale;
  return x < 0 && v !== 0 ? -v : v;
}

interface Position { amount: number; buy: number; regime: number; path: PathDay[]; exit_k: number; exit_pct: number | null; stock: number; pending: boolean }

export function estimate(picks: readonly (readonly Pick[])[], tops: readonly number[], regimeOfDay: readonly number[], choice: EstimateChoice,
  filters: readonly FilterGroup[]): EstimateResult {
  const n = regimeOfDay.length;
  const regimes = [...choice.regimes];
  if (regimes.length !== 5 || regimes.some((r) => !CHOICES.includes(r))) throw new Error("regimes 必须是 5 个 off / light / normal");
  const maxHold = Math.trunc(choice.max_hold), weight = choice.weight, stop = choice.stop, maxDays = Math.trunc(choice.max_days);
  if (maxHold < 1 || maxDays < 1 || !(weight > 0 && weight <= 1) || (stop !== null && stop <= 0)) throw new Error("max_hold、max_days 至少 1，weight 在 0 到 1 之间，stop 为正数或 null");
  const keep = 1 - COST_PCT / 100;
  if (tops.length !== picks.length) throw new Error("tops 要和 picks 一一对应");
  const chosen = choice.filters ?? {};
  const wanted = filters.map((g) => Math.trunc(chosen[g.key] || 0));
  if (wanted.some((w, i) => !(w >= 0 && w < filters[i]!.options.length))) throw new Error("filters 的选项下标超出范围");

  // 按买入日归好：byDay[t][a] = 第 a 个打法在 t 日买入的入选（按信号日、名次排）
  const byDay = new Map<number, Pick[][]>();
  picks.forEach((plist, a) => {
    const bySignal = new Map<number, Pick[]>();
    for (const p of plist) {
      if (!wanted.every((w, g) => w === 0 || p[7][g] === w)) continue;
      const list = bySignal.get(p[0]);
      if (list) list.push(p); else bySignal.set(p[0], [p]);
    }
    for (const dayPicks of bySignal.values()) {
      dayPicks.sort((x, y) => x[1] - y[1]);
      for (const p of dayPicks.slice(0, tops[a])) {
        if (p[2] < 0) continue;
        let lists = byDay.get(p[2]);
        if (!lists) { lists = picks.map(() => []); byDay.set(p[2], lists); }
        lists[a]!.push(p);
      }
    }
  });
  for (const lists of byDay.values()) for (const lst of lists) lst.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  let cash = 1, prevEquity = 1;
  let positions: Position[] = [];
  const curve: number[] = [];
  let daysTraded = 0, trades = 0, closed = 0, wins = 0;
  const bins = [0, 1, 2, 3, 4].map(() => ({ days: new Set<number>(), trades: 0, closed: 0, wins: 0, sum: 0 }));
  for (let t = 0; t < n; t++) {
    // 1) 先卖
    const still: Position[] = [];
    for (const pos of positions) {
      const k = t - pos.buy;
      const path = pos.path;
      let price: number | null = null;
      if (k >= 1 && k < path.length) {
        const e = path[k]!;
        const o = e[0], low = e[1], c = e[2];
        const f = e.length > 3 ? e[3]! : 0;
        if (pos.pending) {
          if (f === 0) price = o;
          else if (f === 2) price = c;
          else if (k === pos.exit_k) price = pos.exit_pct;
        } else {
          const cands: number[] = [];
          if (k === pos.exit_k) cands.push(pos.exit_pct as number);
          if (stop !== null && low <= -stop) {
            if (f === 1) pos.pending = true;
            else if (f === 2) cands.push(c);
            else cands.push(Math.min(o, -stop));
          }
          if (cands.length) price = Math.min(...cands);
          else if (k >= maxDays) {
            if (f === 1) pos.pending = true;
            else price = c;
          }
        }
      }
      if (price === null) { still.push(pos); continue; }
      const ret = (1 + price / 100) * keep - 1;
      cash += pos.amount * (1 + ret);
      closed += 1;
      if (ret > 0) wins += 1;
      const bin = bins[pos.regime]!;
      bin.closed += 1; bin.sum += ret * 100;
      if (ret > 0) bin.wins += 1;
    }
    positions = still;
    // 2) 再买
    const lists = byDay.get(t);
    if (lists) {
      const held = new Set(positions.map((pos) => pos.stock));
      let bought = false, stopBuying = false;
      const depth = Math.max(...lists.map((l) => l.length));
      for (let i = 0; i < depth && !stopBuying; i++) {
        for (const lst of lists) {
          if (i >= lst.length) continue;
          if (positions.length >= maxHold) { stopBuying = true; break; }
          const p = lst[i]!;
          const r = regimeOfDay[p[0]]!;
          if (r < 0 || regimes[r] === "off" || held.has(p[6])) continue;
          const amount = Math.min(weight * (regimes[r] === "light" ? LIGHT : 1.0) * prevEquity, cash);
          if (amount <= 1e-9) { stopBuying = true; break; }
          cash -= amount;
          held.add(p[6]);
          bins[r]!.days.add(t); bins[r]!.trades += 1;
          positions.push({ amount, buy: t, regime: r, path: p[3], exit_k: p[4], exit_pct: p[5], stock: p[6], pending: false });
          trades += 1;
          bought = true;
        }
      }
      if (bought) daysTraded += 1;
    }
    // 3) 收盘记账
    let equity = cash;
    for (const pos of positions) {
      const path = pos.path;
      equity += pos.amount * (1 + path[Math.min(t - pos.buy, path.length - 1)]![2] / 100);
    }
    curve.push(equity);
    prevEquity = equity;
  }
  let peak = 1, worst = 0;
  for (const eq of curve) {
    peak = Math.max(peak, eq);
    worst = Math.max(worst, peak > 0 ? (peak - eq) / peak * 100 : 0);
  }
  const total = ((curve.length ? curve[curve.length - 1]! : 1) - 1) * 100;
  return {
    days_traded: daysTraded, trades, closed, wins,
    win_rate: closed ? roundHalf(wins / closed * 100, 1) : null,
    total_pct: roundHalf(total, 2), max_dd_pct: roundHalf(worst, 2),
    curve: curve.map((x) => roundHalf(x, 4)),
    by_regime: bins.map((b) => ({ days: b.days.size, trades: b.trades, closed: b.closed,
      win_rate: b.closed ? roundHalf(b.wins / b.closed * 100, 1) : null, avg_pct: b.closed ? roundHalf(b.sum / b.closed, 2) : null })),
  };
}
