/**
 * 题材体系：一级 / 二级两层题材和各自的成分股，每个交易日收盘后取一次，落盘成 `<数据根>/snapshots/theme_universe-<日期>.json`。
 *
 * 来源是腾讯的板块（tx_board_rank + tx_board_members）：
 * - **一级** = 申万一级行业（约 31 个）。
 * - **二级** = 申万二级行业（约 124 个）+ 概念板块（约 800 个里滤掉属性 / 风格类和太宽、太小的，规则见 watch_config.ts 的 universe）。
 * - **二级归到哪个一级**：数它的成分股落在每个一级行业里各有几只，归到只数最多的那个（并列取代码靠前的）；
 *   同时记下重合比例 parent_overlap = 重合只数 ÷ 它自己的成分股数，低于阈值的标「跨行业」。申万二级行业和概念用同一条规则。
 * 分类全部由这条规则和源站名单推出，不用任何第三方的题材分类表。
 *
 * 盘中的题材读数用**这份名单** × 全市场扫描的报价聚合，不逐题材打源站；名单是「上一次收盘后取到的」，当天新进的成分股第二天才算进去。
 * 快照里每只成分股带当时的流通市值、总市值和现价（给加权和估算总市值用，也给回测留一份逐日的成分股表）。
 */
import fs from "node:fs";
import path from "node:path";

import { withFetchPriority } from "../../fetch_priority.ts";
import { fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import { failedNote, pool } from "../schedule.ts";
import { writePrivateJson } from "./monitor_state.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";

export type ThemeKind = "industry1" | "industry2" | "concept";
export interface ThemeDef {
  code: string; name: string; kind: ThemeKind; level: 1 | 2;
  /** 归到的一级题材代码（一级自己是 null） */
  parent: string | null;
  /** 和归到的一级重合的成分股占自己成分股的比例 */
  parent_overlap: number | null;
  cross: boolean;
  /** 成分股，带市场前缀（sh600000） */
  members: string[];
  /** 这个题材从哪来：没有 = 腾讯板块；eastmoney = 东财独有的概念，按名单规则补进来的（代码是东财 BK 代码），见 theme_em_supplement.ts */
  origin?: "eastmoney";
  /** 按东财同名概念补进来的成分股（腾讯成分明显缺漏时） */
  em_added?: string[];
}
/** [名称, 流通市值(亿元), 总市值(亿元), 取数时的现价] */
export type UniverseStock = [string, number | null, number | null, number | null];
export interface Universe {
  schema: 1;
  /** 这份名单是哪个交易日的（源站行情时间的日期） */
  date: string;
  built_at: string;
  source: string;
  rule: string;
  themes: ThemeDef[];
  stocks: Record<string, UniverseStock>;
  /** 没当成题材的概念板块和原因 */
  excluded: { code: string; name: string; why: string }[];
  /** 成分股没取到的板块 */
  failed: { code: string; name: string; why: string }[];
  counts: { level1: number; level2: number; industry2: number; concept: number; stocks: number; em_concept?: number };
  /** 各源的说明：eastmoney = 东财补充的映射、补的成分和题材、冲突（见 theme_em_supplement.ts 的 applyEmMap） */
  sources?: { eastmoney?: Record<string, unknown> & { updated_at: string | null; note: string } };
}

export const UNIVERSE_SOURCE = "腾讯板块（申万一级 / 二级行业、概念板块）";
export const UNIVERSE_RULE = "一级 = 申万一级行业；二级 = 申万二级行业 + 滤掉属性 / 风格类和过宽过小的概念板块；二级归到成分股重合只数最多的一级行业";
export const UNIVERSE_KEEP = 260;
const MEMBER_BATCH = 30;

export interface RankBoardRow {
  code: string; name: string; kind: ThemeKind; pct: number | null; speed_pct: number | null; amount_wan: number | null;
  float_cap_yi: number | null; total_cap_yi: number | null; main_net_wan: number | null; main_in_wan: number | null; main_out_wan: number | null;
  up: number | null; members: number | null; leader: { symbol: string; name: string; pct: number | null } | null;
}
export interface RankResult { boards: RankBoardRow[]; source_time: string; totals: Record<string, number>; got: Record<string, number> }
interface MemberRow { symbol: string; name: string; price: number | null; pct: number | null; float_cap_yi: number | null; total_cap_yi: number | null; amount_wan: number | null }
interface MembersResult { boards: { code: string; total: number; members: MemberRow[]; error?: string }[] }

type FetchOut = Pick<FetchResult, "envelope">;
export type UniverseFetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<FetchOut>;

const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
export const resultOf = <T>(env: unknown): T | null => {
  const r = (env as { extra?: { result?: unknown } } | null)?.extra?.result;
  return r && typeof r === "object" ? (r as T) : null;
};

// ---------------------------------------------------------------- 纯计算

/** 概念板块当不当题材：返回不当的原因，当就返回 null */
export function conceptExcluded(name: string, members: number | null, cfg: WatchConfig["universe"]): string | null {
  const hit = cfg.concept_name_deny.find((w) => name.includes(w));
  if (hit) return `名字含「${hit}」（属性 / 风格类）`;
  if (members !== null && members > cfg.concept_max_members) return `成分股 ${members} 只，多于 ${cfg.concept_max_members}（太宽）`;
  if (members !== null && members < cfg.concept_min_members) return `成分股 ${members} 只，少于 ${cfg.concept_min_members}`;
  return null;
}

/** 二级题材归到成分股重合只数最多的一级；并列取代码靠前的。一只都不重合时不归（parent = null） */
export function assignParent(members: readonly string[], level1: readonly { code: string; set: ReadonlySet<string> }[]): { parent: string | null; overlap: number | null } {
  let best: string | null = null, bestN = 0;
  for (const p of level1) {
    let n = 0;
    for (const m of members) if (p.set.has(m)) n++;
    if (n > bestN || (n === bestN && n > 0 && best !== null && p.code < best)) { best = p.code; bestN = n; }
  }
  return { parent: bestN > 0 ? best : null, overlap: members.length && bestN > 0 ? Math.round((bestN / members.length) * 1e4) / 1e4 : null };
}

export function assembleUniverse(
  date: string, builtAt: string, boards: readonly RankBoardRow[], membersBy: ReadonlyMap<string, MemberRow[]>, memberErrors: ReadonlyMap<string, string>, cfg: WatchConfig["universe"],
): Universe {
  const stocks: Record<string, UniverseStock> = {};
  const excluded: Universe["excluded"] = [], failedBoards: Universe["failed"] = [];
  const kept: { b: RankBoardRow; members: string[] }[] = [];
  for (const b of boards) {
    if (b.kind === "concept") {
      const why = conceptExcluded(b.name, b.members, cfg);
      if (why) { excluded.push({ code: b.code, name: b.name, why }); continue; }
    }
    const rows = membersBy.get(b.code);
    if (!rows || !rows.length) { failedBoards.push({ code: b.code, name: b.name, why: memberErrors.get(b.code) ?? "成分股没取到" }); continue; }
    for (const m of rows) if (!stocks[m.symbol]) stocks[m.symbol] = [m.name, m.float_cap_yi, m.total_cap_yi, m.price];
    kept.push({ b, members: rows.map((m) => m.symbol) });
  }
  const level1 = kept.filter((k) => k.b.kind === "industry1").map((k) => ({ code: k.b.code, set: new Set(k.members) })).sort((a, b) => a.code.localeCompare(b.code));
  const themes: ThemeDef[] = kept.map(({ b, members }) => {
    if (b.kind === "industry1") return { code: b.code, name: b.name, kind: b.kind, level: 1, parent: null, parent_overlap: null, cross: false, members };
    const { parent, overlap } = assignParent(members, level1);
    return { code: b.code, name: b.name, kind: b.kind, level: 2, parent, parent_overlap: overlap, cross: overlap === null || overlap < cfg.cross_parent_below, members };
  });
  const n = (f: (t: ThemeDef) => boolean) => themes.filter(f).length;
  return {
    schema: 1, date, built_at: builtAt, source: UNIVERSE_SOURCE, rule: UNIVERSE_RULE, themes, stocks, excluded, failed: failedBoards,
    counts: { level1: n((t) => t.level === 1), level2: n((t) => t.level === 2), industry2: n((t) => t.kind === "industry2"), concept: n((t) => t.kind === "concept"), stocks: Object.keys(stocks).length },
  };
}

// ---------------------------------------------------------------- 落盘与读取

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dir = (dataRoot: string) => path.join(dataRoot, "snapshots");
export const universeFile = (dataRoot: string, date: string) => path.join(dir(dataRoot), `theme_universe-${date}.json`);

export function universeDates(dataRoot: string): string[] {
  let names: string[];
  try { names = fs.readdirSync(dir(dataRoot)); } catch { return []; }
  return names.flatMap((n) => { const m = /^theme_universe-(\d{4}-\d{2}-\d{2})\.json$/.exec(n); return m ? [m[1]!] : []; }).sort();
}

const loaded = new Map<string, { stamp: number; u: Universe }>();
export function readUniverse(dataRoot: string, date: string): Universe | null {
  if (!DATE.test(date)) return null;
  const file = universeFile(dataRoot, date);
  let stamp: number;
  try { stamp = fs.statSync(file).mtimeMs; } catch { return null; }
  const hit = loaded.get(file);
  if (hit && hit.stamp === stamp) return hit.u;
  try {
    const u = JSON.parse(fs.readFileSync(file, "utf8")) as Universe;
    if (u?.schema !== 1 || !Array.isArray(u.themes) || !u.stocks) return null;
    loaded.set(file, { stamp, u });
    if (loaded.size > 3) loaded.delete(loaded.keys().next().value!);
    return u;
  } catch { return null; }
}

/** 最近的一份名单（不晚于 onOrBefore）。盘中用的就是它：上一次收盘后取到的 */
export function latestUniverse(dataRoot: string, onOrBefore?: string): Universe | null {
  const dates = universeDates(dataRoot).filter((d) => !onOrBefore || d <= onOrBefore);
  for (let i = dates.length - 1; i >= 0; i--) { const u = readUniverse(dataRoot, dates[i]!); if (u) return u; }
  return null;
}

function prune(dataRoot: string): void {
  const dates = universeDates(dataRoot);
  for (const d of dates.slice(0, Math.max(0, dates.length - UNIVERSE_KEEP))) fs.rmSync(universeFile(dataRoot, d), { force: true });
}

// ---------------------------------------------------------------- 取数

export interface BuildResult { universe: Universe; rank: RankResult }

/**
 * 取一遍板块榜和全部成分股，拼成名单并落盘。约 800 个板块、分 30 个一批、两批并行，两三分钟。
 * 板块榜取不到、或成分股失败超过两成，就不落盘（留着上一份），抛出原因。
 */
export async function buildUniverse(ctx: ServiceContext, signal: AbortSignal, fetch: UniverseFetch = fetchEndpoint, now: () => Date = () => new Date()): Promise<BuildResult> {
  const cfg = (await watchConfig(ctx)).universe;
  const r = await fetch(ctx, { endpoint: "tx_board_rank", args: { board_type: "all" }, consistency: { mode: "fresh" }, signal });
  const rank = resultOf<RankResult>(r.envelope);
  if (failed(r.envelope) || !rank?.boards?.length) throw new Error(failedNote(r.envelope) || "腾讯板块榜没取到");
  const stamp = rank.source_time ?? "";
  if (!/^\d{14}$/.test(stamp)) throw new Error("板块行情时间没取到，不知道这份名单是哪天的");
  const date = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
  const wanted = rank.boards.filter((b) => b.kind !== "concept" || !conceptExcluded(b.name, b.members, cfg));
  const batches: string[][] = [];
  for (let i = 0; i < wanted.length; i += MEMBER_BATCH) batches.push(wanted.slice(i, i + MEMBER_BATCH).map((b) => b.code));
  const membersBy = new Map<string, MemberRow[]>();
  const errors = new Map<string, string>();
  await pool(batches, 2, async (codes) => {
    try {
      const m = await fetch(ctx, { endpoint: "tx_board_members", args: { codes }, consistency: { mode: "fresh" }, signal });
      const res = resultOf<MembersResult>(m.envelope);
      if (failed(m.envelope) || !res) { for (const c of codes) errors.set(c, failedNote(m.envelope) || "成分股没取到"); return; }
      for (const b of res.boards) { if (b.error || !b.members.length) errors.set(b.code, b.error ?? "成分股是空的"); else membersBy.set(b.code, b.members); }
    } catch (e) {
      if (signal.aborted) throw e;
      for (const c of codes) errors.set(c, e instanceof Error ? e.message.slice(0, 80) : "成分股没取到");
    }
  });
  if (membersBy.size < wanted.length * 0.8) throw new Error(`成分股只取到 ${membersBy.size}/${wanted.length} 个板块，这次不落盘`);
  const universe = assembleUniverse(date, now().toISOString(), rank.boards, membersBy, errors, cfg);
  writePrivateJson(universeFile(ctx.dataRoot, date), universe);
  prune(ctx.dataRoot);
  return { universe, rank };
}

const building = new Map<string, Promise<BuildResult>>();
const lastTry = new Map<string, { at: number; error: string | null }>();
/**
 * 在后台取一次名单（同一数据目录同一时刻只跑一份；失败后 10 分钟内不重试）。返回这次有没有新发起。
 * 一份都没有的时候（刚装好第一次打开盯盘），题材那几块全空着、有人在干等：按「当场点开」的档取。照常排队的话，
 * 要跟在情绪、复盘补数一大批后面：2026-12-31 实测 85 秒才开始取、200 秒还差三分之一；按这一档 16 秒就开始，165 秒全好。
 */
export function kickUniverse(ctx: ServiceContext, fetch: UniverseFetch = fetchEndpoint, nowMs = Date.now()): boolean {
  if (building.has(ctx.dataRoot)) return false;
  const last = lastTry.get(ctx.dataRoot);
  if (last && last.error && nowMs - last.at < 10 * 60_000) return false;
  const build = () => buildUniverse(ctx, new AbortController().signal, fetch);
  const run = (universeDates(ctx.dataRoot).length ? build() : withFetchPriority("interactive", build))
    .then((r) => { lastTry.set(ctx.dataRoot, { at: Date.now(), error: null }); return r; })
    .catch((e) => { lastTry.set(ctx.dataRoot, { at: Date.now(), error: e instanceof Error ? e.message.slice(0, 160) : String(e) }); throw e; })
    .finally(() => { building.delete(ctx.dataRoot); });
  building.set(ctx.dataRoot, run);
  void run.catch(() => {});
  return true;
}
export const universeBuilding = (ctx: Pick<ServiceContext, "dataRoot">) => building.has(ctx.dataRoot);
export const universeError = (ctx: Pick<ServiceContext, "dataRoot">) => lastTry.get(ctx.dataRoot)?.error ?? null;
/** 测试用 */
export async function settleUniverse(ctx: Pick<ServiceContext, "dataRoot">): Promise<void> { await building.get(ctx.dataRoot)?.catch(() => {}); }
export function resetUniverse(): void { building.clear(); lastTry.clear(); loaded.clear(); }
