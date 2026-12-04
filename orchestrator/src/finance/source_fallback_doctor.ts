/**
 * 体检项「盯盘取数候补」：读 shortline/source-status.json，按接口写出每个源最近的成败、冷却和改用了谁。
 * 某个接口所有记录过的源都不可用时是 warn；有源顶上（比如东财 push2 502、已用腾讯或东财数据页转发）是 ok，照样把不可用的那条写出来。
 */
import { IFACE_LABEL, describeRecord, sourceRecords, type Iface } from "./shortline/source_fallback.ts";

export function sourceFallbackCheck(dataRoot: string, nowMs = Date.now()): { id: string; title: string; status: string; detail: string; fix?: string } {
  const recs = sourceRecords(dataRoot);
  if (!recs.length) return { id: "watch_sources", title: "盯盘取数候补", status: "skip", detail: "还没有记录（盯盘页打开过、或持续监测跑过以后才有）" };
  const byIface = new Map<Iface, typeof recs>();
  for (const r of recs) byIface.set(r.iface, [...(byIface.get(r.iface) ?? []), r]);
  const dead = [...byIface].filter(([, rs]) => rs.every((r) => !r.ok)).map(([i]) => IFACE_LABEL[i]);
  const lines = [...recs].sort((a, b) => Number(a.ok) - Number(b.ok)).map((r) => describeRecord(r, nowMs));
  return {
    id: "watch_sources", title: "盯盘取数候补", status: dead.length ? "warn" : "ok",
    detail: lines.join("；"),
    fix: dead.length ? `${dead.join("、")}：记录过的源都取不到。检查网络 / 代理；东财 push2 在部分网络按地域拦（502），这时会自动用腾讯或东财数据页转发` : undefined,
  };
}
