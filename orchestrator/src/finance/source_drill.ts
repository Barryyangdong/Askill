/**
 * 来源演练开关:临时关掉一个来源(东财 / 同花顺 / 腾讯 / 新浪),看候补能不能顶上。
 *
 * 写 `<数据根>/state/source-drill.json`({来源: 到期时间 ISO}),一次最长 2 小时,到点自动失效(过期的条目读的时候就不算)。
 * - 取数层(Python,.agents/skills/data-access/scripts/source_drill.py)每次请求前看这个文件:请求的主机属于关掉的来源就当连不上,
 *   由候补接手;拦下的来源写进信封 extra.drill_blocked,这次失败不记成来源故障。
 * - 编排器这边的候补(source_fallback.ts 的 cooling)把关掉的来源当作暂时不可用、不去请求,原因写「演练中」。
 * - 编排器自己没有直接向这几个来源发请求的代码(都经取数层);以后要加,发请求前按 DRILL_SOURCES 的主机查一下 activeDrills。
 *
 * 命令行:
 *   node orchestrator/src/finance/source_drill.ts on <来源> <时长>    来源:东财 / 同花顺 / 腾讯 / 新浪(或 eastmoney / ths / tencent / sina);
 *                                                                    时长:30m、1h、1h30m、90 分钟、2 小时,最长 2 小时
 *   node orchestrator/src/finance/source_drill.ts off [来源]          不给来源就全部结束
 *   node orchestrator/src/finance/source_drill.ts status
 *   (都可加 --data-root <dir>;默认按产品配置找数据根)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { dateFormat } from "../intl_cache.ts";

export type DrillSource = "eastmoney" | "ths" | "tencent" | "sina";
export const DRILL_SOURCES: Record<DrillSource, { label: string; aliases: readonly string[]; hosts: readonly string[] }> = {
  eastmoney: { label: "东财", aliases: ["东财", "东方财富", "em"], hosts: ["eastmoney.com"] },
  ths: { label: "同花顺", aliases: ["同花顺", "10jqka"], hosts: ["10jqka.com.cn", "hexin.cn"] },
  tencent: { label: "腾讯", aliases: ["腾讯", "tx", "qq"], hosts: ["qq.com", "gtimg.cn"] },
  sina: { label: "新浪", aliases: ["新浪"], hosts: ["sina.com.cn", "sinajs.cn"] },
};
export const DRILL_MAX_MS = 2 * 3600_000;
/** 拦下时的原因都带这几个字(取数层的报错同样以它开头) */
export const DRILL_MARK = "演练中";
export const drillFile = (dataRoot: string): string => path.join(dataRoot, "state", "source-drill.json");

export interface DrillEntry { source: DrillSource; label: string; until: string; left_ms: number }

const isDrillSource = (x: string): x is DrillSource => Object.prototype.hasOwnProperty.call(DRILL_SOURCES, x);
const cache = new Map<string, { stamp: string; raw: Record<string, string> }>();

function readRaw(dataRoot: string): Record<string, string> {
  const file = drillFile(dataRoot);
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { cache.delete(file); return {}; }
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit.raw;
  let raw: Record<string, string> = {};
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (j && typeof j === "object" && !Array.isArray(j)) raw = Object.fromEntries(Object.entries(j).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch { raw = {}; }
  cache.set(file, { stamp, raw });
  return raw;
}

/** 此刻在演练里的来源(过期的、到期时间离现在超过 2 小时的、不认识的都不算) */
export function activeDrills(dataRoot: string, nowMs = Date.now()): DrillEntry[] {
  const out: DrillEntry[] = [];
  for (const [k, v] of Object.entries(readRaw(dataRoot))) {
    if (!isDrillSource(k)) continue;
    const until = Date.parse(v);
    if (!Number.isFinite(until) || until <= nowMs || until > nowMs + DRILL_MAX_MS + 60_000) continue;
    out.push({ source: k, label: DRILL_SOURCES[k].label, until: new Date(until).toISOString(), left_ms: until - nowMs });
  }
  return out.sort((a, b) => a.until.localeCompare(b.until));
}

export function drillOf(dataRoot: string, source: DrillSource, nowMs = Date.now()): DrillEntry | null {
  return activeDrills(dataRoot, nowMs).find((d) => d.source === source) ?? null;
}

/** 来源状态里的编号(tencent / em_push2 / em_relay / em_push2ex / em_search / ths / sina)属于哪个演练来源;本机聚合不属于任何来源 */
export function drillGroupOf(sourceId: string): DrillSource | null {
  if (sourceId.startsWith("em_") || sourceId === "eastmoney") return "eastmoney";
  return isDrillSource(sourceId) ? sourceId : null;
}

const hm = (iso: string) => dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
/** 给人看的一句:「演练中：腾讯已临时关掉（到 14:30）」(和取数层的报错同一个说法) */
export const drillText = (d: DrillEntry): string => `${DRILL_MARK}：${d.label}已临时关掉（到 ${hm(d.until)}）`;

function write(dataRoot: string, raw: Record<string, string>): void {
  const file = drillFile(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache.delete(file);
}

/** 关掉一个来源 ms 毫秒(1 分钟到 2 小时);过期的条目顺手清掉 */
export function setDrill(dataRoot: string, source: DrillSource, ms: number, nowMs = Date.now()): DrillEntry {
  if (!Number.isFinite(ms) || ms < 60_000) throw new Error("演练时长至少 1 分钟");
  if (ms > DRILL_MAX_MS) throw new Error("演练一次最长 2 小时");
  const keep = Object.fromEntries(activeDrills(dataRoot, nowMs).map((d) => [d.source, d.until]));
  const until = new Date(nowMs + ms).toISOString();
  write(dataRoot, { ...keep, [source]: until });
  return { source, label: DRILL_SOURCES[source].label, until, left_ms: ms };
}

/** 结束演练:给了来源只结束它,不给全部结束。返回结束了哪些 */
export function clearDrill(dataRoot: string, source?: DrillSource, nowMs = Date.now()): DrillSource[] {
  const now = activeDrills(dataRoot, nowMs);
  const ended = now.filter((d) => !source || d.source === source).map((d) => d.source);
  const keep = Object.fromEntries(now.filter((d) => !ended.includes(d.source)).map((d) => [d.source, d.until]));
  if (Object.keys(keep).length) write(dataRoot, keep);
  else { try { fs.unlinkSync(drillFile(dataRoot)); } catch { /* 本来就没有 */ } cache.delete(drillFile(dataRoot)); }
  return ended;
}

export function parseDrillSource(text: string): DrillSource | null {
  const t = text.trim().toLowerCase();
  if (isDrillSource(t)) return t;
  return (Object.keys(DRILL_SOURCES) as DrillSource[]).find((s) => DRILL_SOURCES[s].aliases.some((a) => a.toLowerCase() === t)) ?? null;
}

/** 30m / 1h / 1h30m / 90 / 90分钟 / 2小时 → 毫秒;光数字按分钟;认不出 null */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  if (/^\d+$/.test(t)) return Number(t) * 60_000;
  const m = /^(?:(\d+)(?:h|小时|个小时))?(?:(\d+)(?:m|min|分钟|分))?$/.exec(t);
  if (!m || (!m[1] && !m[2])) return null;
  return (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60_000;
}

// ---------------------------------------------------------------- 命令行

function isEntry(argv1: string | undefined): boolean {
  return !!argv1 && path.resolve(argv1) === fileURLToPath(import.meta.url);
}

async function cli(argv: string[]): Promise<number> {
  const i = argv.indexOf("--data-root");
  const given = i >= 0 ? argv[i + 1] : undefined;
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  let dataRoot = given ? path.resolve(given) : "";
  if (!dataRoot) {
    const { loadProductConfig } = await import("../productConfig.ts");
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    dataRoot = path.resolve(loadProductConfig(repoRoot).resolved.dataRoot);
  }
  const show = () => {
    const now = activeDrills(dataRoot);
    console.log(now.length ? now.map((d) => `${drillText(d)}，还剩 ${Math.ceil(d.left_ms / 60_000)} 分钟`).join("\n") : "现在没有演练");
  };
  const [cmd, a1, a2] = args;
  if (cmd === "on") {
    const src = a1 ? parseDrillSource(a1) : null;
    const ms = a2 ? parseDuration(a2) : null;
    if (!src || ms === null) { console.error("用法:node orchestrator/src/finance/source_drill.ts on <东财|同花顺|腾讯|新浪> <时长,如 30m、1h、1h30m,最长 2 小时>"); return 2; }
    try { console.log(`已开始:${drillText(setDrill(dataRoot, src, ms))}。到点自动恢复,提前结束用 off`); }
    catch (e) { console.error(e instanceof Error ? e.message : String(e)); return 2; }
    return 0;
  }
  if (cmd === "off") {
    const src = a1 ? parseDrillSource(a1) : undefined;
    if (a1 && !src) { console.error(`认不出来源「${a1}」:东财 / 同花顺 / 腾讯 / 新浪`); return 2; }
    const ended = clearDrill(dataRoot, src ?? undefined);
    console.log(ended.length ? `已结束:${ended.map((s) => DRILL_SOURCES[s].label).join("、")}` : "没有在演练的来源");
    return 0;
  }
  if (cmd === "status") { show(); return 0; }
  console.error("用法:node orchestrator/src/finance/source_drill.ts on <来源> <时长> | off [来源] | status  [--data-root <dir>]");
  return 2;
}

if (isEntry(process.argv[1])) cli(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(3); });
