/** 炸板、跌停、连板名单上的几句话（纯函数）。画面在 LiveNames.tsx */
import { sectorName } from "./sectorName.ts";
import type { LiveName, LiveNameKind, LiveNames } from "./watchTypes.ts";

/** 名字旁边那句：连板写今天几板；炸板、跌停先写昨天几板（高位的最要紧），再写开过几次、连着跌停几天 */
export function nameNote(kind: LiveNameKind, r: LiveName): string {
  if (kind === "consec") return r.boards ? `${r.boards} 板` : "";
  return [r.boards ? `昨 ${r.boards} 板` : "", r.times && r.times > 1 ? (kind === "broken" ? `开板 ${r.times} 次` : `连着 ${r.times} 天跌停`) : ""].filter(Boolean).join(" · ");
}

/** 名单上面那一句：昨天的涨停股占几只、哪几个行业最多 */
export function namesSummary(kind: LiveNameKind, n: LiveNames): string {
  return [
    kind !== "consec" && n.prev_limit ? `昨天涨停的 ${n.prev_limit} 只` : "",
    n.sectors.length ? `行业最多：${n.sectors.map(s => `${sectorName(s.name)} ${s.count}`).join("、")}` : "",
  ].filter(Boolean).join(" · ");
}

/** 最高板是谁：一只写名字，几只并列写第一只加只数 */
export function topBoardText(n: LiveNames | null | undefined, highest: number | null | undefined): string {
  const top = highest ? n?.rows.filter(r => r.boards === highest) ?? [] : [];
  return !top.length ? "" : top.length === 1 ? top[0]!.name : `${top[0]!.name}等 ${top.length} 只`;
}
