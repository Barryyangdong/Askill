export interface VisiblePlayer {
  id: string;
  name: string;
  rank: number | null;
  totalReturn: number | null;
  dayReturn: number | null;
  exposure: number | null;
  symbols: string[];
  holdingsState: string;
}

type SortField = "rank" | "dayReturn" | "totalReturn" | "exposure";

export const returnLabels = ["跌幅 ≥ 5%", "跌幅 < 5%", "持平", "涨幅 < 5%", "涨幅 ≥ 5%"];
export const exposureLabels = ["仓位为零", "0 < 仓位 ≤ 30%", "30% < 仓位 ≤ 70%", "70% < 仓位 ≤ 100%", "仓位 > 100%"];

export function visiblePlayerList(rows: VisiblePlayer[], search: string, field: SortField) {
  const term = search.trim().toLowerCase();
  return rows.filter(row => row.name.toLowerCase().includes(term) || row.id.toLowerCase().includes(term))
    .sort((a, b) => {
      const x = a[field], y = b[field];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (field === "rank" ? x - y : y - x) || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id);
    });
}

export function visibleDistributions(rows: VisiblePlayer[]) {
  const returns = [0, 0, 0, 0, 0], exposures = [0, 0, 0, 0, 0];
  for (const row of rows) {
    const r = row.dayReturn, e = row.exposure;
    if (r != null && Number.isFinite(r)) {
      const i = r <= -.05 ? 0 : r < 0 ? 1 : r === 0 ? 2 : r < .05 ? 3 : 4;
      returns[i] = returns[i]! + 1;
    }
    if (e != null && Number.isFinite(e) && e >= 0) {
      const i = e === 0 ? 0 : e <= .3 ? 1 : e <= .7 ? 2 : e <= 1 ? 3 : 4;
      exposures[i] = exposures[i]! + 1;
    }
  }
  return [
    {title:"当日收益分布", labels:returnLabels, counts:returns},
    {title:"收盘仓位分布", labels:exposureLabels, counts:exposures},
  ];
}

export function visibleHoldings(row: VisiblePlayer) {
  if (row.holdingsState === "empty") return "明确空仓";
  if (row.holdingsState === "partial") return row.symbols.length ? "部分可见 · " + row.symbols.join("、") : "部分遮挡";
  return row.symbols.length ? row.symbols.join("、") : "未披露或不可见";
}
