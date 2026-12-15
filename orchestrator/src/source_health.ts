/**
 * 数据源健康统计(请求数、成功率、延迟分位、连续失败、字段异常、「当天还没发布」次数)。
 *
 * 落盘:`state/app.db` 的 `source_health` 表,一个端点一行,每次取数在一个小写事务里读改写这一行。
 * 以前是 `source-health.json`:每次取数(含缓存命中)同步重写整份文件,而且 API 与后台两个进程各拿一份内存副本、
 * 谁后写谁覆盖 —— 另一个进程的计数被静默冲掉。现在两个进程累加到同一行上。
 * 用 `stateDbFast`(synchronous=NORMAL):这是可重建的观测数据,断电最多丢最后几次计数,不为它每次 fsync。
 * 旧的 `source-health.json` 第一次打开时导入,改名为 `source-health.json.migrated` 留着。
 * 统计写不进去不影响取数本身(吞掉错误)。
 */
import fs from "node:fs";
import path from "node:path";

import { stateDbFast, writeTx } from "./state_db.ts";

interface Health { endpoint: string; requests: number; success: number; failed: number; cached: number; consecutive_failures: number; last_ms: number; last_at: string; durations?:number[];
  /** 源站说「这一天的数据还没到发布时刻」的次数(信封 extra.not_yet_published):不算成功也不算失败,不动连续失败 */
  not_yet_published?: number; last_not_yet_published_at?: string;
  /** 取到了、但字段一致性校验没过的条数(如报价字段对不上前收 × 限幅);不算失败,单独记 */
  field_anomalies?: number; last_field_anomaly?: string; last_field_anomaly_at?: string }
/** 信封 extra 里取数层标出的字段异常({代码: [问题]})、「还没发布」标记 */
export interface SourceExtra { field_anomalies?: unknown; not_yet_published?: unknown }

const LEGACY = "source-health.json";

function db(root: string) {
  const d = stateDbFast(root);
  const legacy = path.join(root, LEGACY);
  if (fs.existsSync(legacy)) importLegacy(root, legacy);
  return d;
}

/** 旧文件:逐行导入(库里已有同名端点的不覆盖),然后改名留着 */
function importLegacy(root: string, legacy: string): void {
  let rows: Health[] = [];
  try { rows = JSON.parse(fs.readFileSync(legacy, "utf8")) as Health[]; } catch { rows = []; /* 读不出来:从新的观测窗口开始 */ }
  const d = stateDbFast(root);
  writeTx(d, () => {
    if (!fs.existsSync(legacy)) return; // 另一个进程已导入
    const ins = d.prepare("INSERT OR IGNORE INTO source_health(endpoint, row) VALUES (?, ?)");
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r && typeof r === "object" && typeof r.endpoint === "string" && r.endpoint) ins.run(r.endpoint, JSON.stringify(r));
    }
    try { fs.renameSync(legacy, `${legacy}.migrated`); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  });
}

export function recordSource(root: string, endpoint: string, ok: boolean, cached: boolean, ms: number, extra?: SourceExtra | null) {
  try {
    const d = db(root);
    writeTx(d, () => {
      const hit = d.prepare("SELECT row FROM source_health WHERE endpoint = ?").get(endpoint) as { row: string } | undefined;
      let row: Health = {endpoint,requests:0,success:0,failed:0,cached:0,consecutive_failures:0,last_ms:0,last_at:""};
      if (hit) { try { row = { ...row, ...(JSON.parse(hit.row) as Health) }; } catch { /* 坏行:重新计 */ } }
      row.requests++; if (cached) row.cached++;
      else if (ok) { row.success++; row.consecutive_failures=0; }
      // 源站这一天的数据还没到发布时刻:源站没坏,到点就有 —— 不记失败,也不清零连续失败
      else if (extra?.not_yet_published === true) { row.not_yet_published = (row.not_yet_published ?? 0) + 1; row.last_not_yet_published_at = new Date().toISOString(); }
      else { row.failed++; row.consecutive_failures++; }
      if(!cached&&Number.isFinite(ms)&&ms>=0)row.durations=[...(row.durations??[]),Math.round(ms)].slice(-100);
      const anomalies = !cached && extra?.field_anomalies && typeof extra.field_anomalies === "object" ? Object.entries(extra.field_anomalies as Record<string, unknown>) : [];
      if (anomalies.length) {
        row.field_anomalies = (row.field_anomalies ?? 0) + anomalies.length;
        row.last_field_anomaly = anomalies.slice(0, 5).map(([code, why]) => `${String(code).slice(0, 12)}(${(Array.isArray(why) ? why : [why]).map((w) => String(w).slice(0, 12)).join("/")})`).join(" ");
        row.last_field_anomaly_at = new Date().toISOString();
      }
      row.last_ms=ms; row.last_at=new Date().toISOString();
      d.prepare("INSERT INTO source_health(endpoint, row) VALUES (?, ?) ON CONFLICT(endpoint) DO UPDATE SET row = excluded.row").run(endpoint, JSON.stringify(row));
    });
  } catch { /* Observability must not fail a successful request. */ }
}

function rows(root: string): Health[] {
  try {
    return (db(root).prepare("SELECT row FROM source_health").all() as { row: string }[]).flatMap((r) => {
      try { return [JSON.parse(r.row) as Health]; } catch { return []; }
    });
  } catch { return []; }
}

export function sourceHealth(root:string) { return rows(root).map(({durations,...row})=>{
  const sample=(durations??[]).filter(Number.isFinite).sort((a,b)=>a-b);
  const requests=row.success+row.failed;
  return {...row,success_rate:requests?row.success/requests:null,latency_samples:sample.length,
    p50_ms:sample.length?sample[Math.ceil(sample.length*.5)-1]:null,p95_ms:sample.length?sample[Math.ceil(sample.length*.95)-1]:null};
 }).sort((a,b)=>b.consecutive_failures-a.consecutive_failures); }
