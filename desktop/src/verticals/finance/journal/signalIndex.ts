import type { SignalMatch, TradingSignals } from "./tradeProfile.ts";

interface History {
  dates: string[]; snapshot_id: string;
  presets: Record<string, { name: string; rules_hash: string }>;
}
interface Choices {
  schema: number; snapshot_id: string; dates: string[];
  presets: Record<string, { rules_hash: string; picks: Record<string, string[]> }>;
}

/** 按入选日的下一个交易日反查。绝不把当晚才公布的名单算进当天，也不以模拟成交或最终收益筛选。 */
export function signalIndex(data: Choices, archive: History): TradingSignals | null {
  const dates = data.dates, first = dates[1], last = dates.at(-1);
  if (!first || !last || data.schema !== 1 || !data.snapshot_id || data.snapshot_id !== archive.snapshot_id
    || dates.length !== archive.dates.length || dates.some((d, i) => d !== archive.dates[i] || (i > 0 && d <= dates[i - 1]!))) return null;
  const prior = new Map(dates.slice(1).map((d, i) => [d, dates[i]!]));
  const presets = Object.entries(data.presets);
  if (!presets.length || presets.length !== Object.keys(archive.presets).length) return null;
  for (const [id, p] of presets) {
    if (!p.rules_hash || p.rules_hash !== archive.presets[id]?.rules_hash) return null;
  }
  return {
    start: first, end: last, count: presets.length,
    lookup(date, symbol) {
      const previous = prior.get(date);
      if (!previous) return null;
      const hits: SignalMatch[] = [];
      for (const [id, p] of presets) {
        const rank = p.picks[previous]?.indexOf(symbol) ?? -1;
        if (rank >= 0) hits.push({ id, name: archive.presets[id]!.name, hash: p.rules_hash, rank: rank + 1 });
      }
      return { previous, hits };
    },
  };
}
