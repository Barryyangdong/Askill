/**
 * 题材名单的东财补充：题材分类只有我们这一套（腾讯的申万一级 / 二级 + 过滤后的概念，题材代码不变），
 * 东财的板块只按**名称**映射过来做三件事：
 *
 * 1. **映射表**：我们的题材代码 → 同名的东财板块（申万一级 / 二级对东财一级 / 二级行业，概念对概念；名字去掉「概念」「板块」、罗马数字后缀再比）。
 *    盯盘取题材的板块指数分时 / 日线时，腾讯取不到就按它找东财的板块指数。
 * 2. **补成分**：同名概念里，腾讯的成分股不到东财的六成（东财家数用上涨 + 下跌 + 平盘估）时，取东财成分来比；
 *    腾讯的成分有七成以上在东财里（确认是同一个概念），把东财多出来的票补进去；重合不到三成记成冲突、不补，中间的也记冲突、不补。
 * 3. **补题材**：东财有、腾讯没有（腾讯名单和腾讯滤掉的名单里都没有同名）的概念，按同一套过滤（名字黑名单、成分股家数）后当二级题材补进名单，
 *    代码就是东财的 BK 代码；和腾讯某个概念成分重合（Jaccard）到 0.8 的，视为同一个题材换了名字，不补。
 *
 * **不跳变**：映射和补进来的东财题材落在 `<数据根>/snapshots/theme_em_map.json`，一直沿用 —— 某天东财取不到时，照上一次取到的东财成分合并，
 * 名单里的题材不会因为当天取不到东财就少了一批；文件里写明东财成分是哪天取的。腾讯以后有了同名概念时，那个东财题材退下（记在 retired 里）。
 * 合并是幂等的：名单里由东财补的成分、东财题材都带标记，重新合并前先去掉。
 *
 * 东财板块榜和成分走 em_board_list / em_board_members（数据页转发 → push2），每天收盘后补一次（约 150 个板块的成分，几分钟），
 * 映射表第一次建之前在任何时候都可以补。来源健康和冷却见 source_fallback.ts（接口 em_boards）。
 */
import fs from "node:fs";
import path from "node:path";

import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { failedNote } from "../schedule.ts";
import { writePrivateJson } from "./monitor_state.ts";
import { humanReason, runChain, SourceStepError, type SourceId } from "./source_fallback.ts";
import { assignParent, conceptExcluded, resultOf, type ThemeDef, type Universe, type UniverseFetch } from "./theme_universe.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";

export type EmKind = "concept" | "industry1" | "industry2" | "industry3";
export interface EmBoardRow { code: string; name: string; kind: EmKind; pct: number | null; main_net_yuan: number | null; members_est: number | null }
export interface EmMemberRow { code: string; mkt: number | null; name: string; main_net_yuan: number | null }
export interface EmMap {
  schema: 1;
  updated_at: string | null;
  /** 东财板块数据是哪天的（行情时间的日期） */
  date: string | null;
  route: string | null;
  /** 我们的题材代码 → 同名的东财板块 */
  map: Record<string, { em_code: string; em_name: string }>;
  /** 东财有、腾讯没有的概念：作为二级题材补进名单（代码 = 东财 BK 代码） */
  extra: Record<string, { name: string; members: string[]; first_seen: string; as_of: string }>;
  /** 成分明显缺漏、按东财补进去的成分 */
  patched: Record<string, { em_code: string; em_name: string; added: string[]; as_of: string }>;
  conflicts: { code: string; name: string; em_code: string; em_name: string; why: string }[];
  /** 东财概念里没当成题材的（被过滤、和腾讯重复）及原因 */
  dropped: { code: string; name: string; why: string }[];
  /** 腾讯后来有了同名概念、退下的东财题材 */
  retired: { code: string; name: string; why: string; at: string }[];
  /** 最近一次补的时候出的错（取不到东财等）；null = 最近一次正常 */
  error: string | null;
  tried_at: string | null;
}
export interface EmSummary { date: string | null; updated_at: string | null; route: string | null; mapped: number; extra: number; patched: number; conflicts: number; error: string | null; tried_at: string | null }

export const EM_MAP_RULE = "东财板块按名称（去掉「概念」「板块」和罗马数字后缀）映射到题材；同名概念腾讯成分不到东财六成、且腾讯成分七成以上在东财里时补东财多出的成分；东财独有的概念按同一套过滤后补成二级题材（代码 = 东财 BK 代码），和腾讯某概念成分重合到 0.8 的视为同一题材不补";
const PATCH_BELOW = 0.6, SAME_OVERLAP = 0.7, CONFLICT_BELOW = 0.3, DUP_JACCARD = 0.8, MIN_EXTRA_GAIN = 4;
// 转发那一路一个板块一次请求、东财请求全局串行（间隔 ≥1 秒），实测约 3 秒一个；取数进程 180 秒超时，一批取 12 个留足余量（2026-12-04 一批 40 个超时过）
const MEMBER_BATCH = 12;

export const emMapFile = (dataRoot: string) => path.join(dataRoot, "snapshots", "theme_em_map.json");
const EMPTY = (): EmMap => ({ schema: 1, updated_at: null, date: null, route: null, map: {}, extra: {}, patched: {}, conflicts: [], dropped: [], retired: [], error: null, tried_at: null });

export function readEmMap(dataRoot: string): EmMap {
  try {
    const j = JSON.parse(fs.readFileSync(emMapFile(dataRoot), "utf8")) as EmMap;
    return j?.schema === 1 && j.map && j.extra && j.patched ? { ...EMPTY(), ...j } : EMPTY();
  } catch { return EMPTY(); }
}
export const emSummary = (m: EmMap): EmSummary => ({ date: m.date, updated_at: m.updated_at, route: m.route, mapped: Object.keys(m.map).length, extra: Object.keys(m.extra).length,
  patched: Object.keys(m.patched).length, conflicts: m.conflicts.length, error: humanReason(m.error), tried_at: m.tried_at });

/** 名字归一：全角括号换半角，去掉末尾的罗马数字、「概念股 / 概念 / 板块」，转小写 */
export function normName(n: string): string {
  return n.replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, "").replace(/(?:Ⅱ|Ⅲ|III|II)$/u, "").replace(/(?:概念股|概念|板块)$/u, "").toLowerCase();
}

/** 东财的市场号 → 带前缀的代码：1 是沪；0 是深或北，用名单里有没有这只来定（不按代码首位猜） */
export function emSymbol(code: string, mkt: number | null, has: (sym: string) => boolean): string | null {
  if (!/^\d{6}$/.test(code)) return null;
  if (mkt === 1) return has(`sh${code}`) ? `sh${code}` : null;
  if (mkt === 0) return has(`sz${code}`) ? `sz${code}` : has(`bj${code}`) ? `bj${code}` : null;
  return null;
}

const KIND_OF: Record<string, EmKind> = { industry1: "industry1", industry2: "industry2", concept: "concept" };

// ---------------------------------------------------------------- 合并（纯计算，幂等）

/** 把名单里东财补的东西去掉，回到腾讯那一份 */
export function stripEm(u: Universe): Universe {
  if (!u.sources?.eastmoney && !u.themes.some((t) => t.origin === "eastmoney" || t.em_added?.length)) return u;
  const themes = u.themes.filter((t) => t.origin !== "eastmoney").map((t) => {
    if (!t.em_added?.length) return t;
    const drop = new Set(t.em_added);
    const { em_added: _, ...rest } = t;
    return { ...rest, members: t.members.filter((m) => !drop.has(m)) };
  });
  const { eastmoney: _e, ...sources } = u.sources ?? {};
  return { ...u, themes, excluded: u.excluded.filter((x) => !x.code.startsWith("BK")), sources, counts: countsOf(themes, u.stocks) };
}

function countsOf(themes: ThemeDef[], stocks: Universe["stocks"]): Universe["counts"] {
  const n = (f: (t: ThemeDef) => boolean) => themes.filter(f).length;
  return { level1: n((t) => t.level === 1), level2: n((t) => t.level === 2), industry2: n((t) => t.kind === "industry2"), concept: n((t) => t.kind === "concept"),
    stocks: Object.keys(stocks).length, em_concept: n((t) => t.origin === "eastmoney") };
}

/** 腾讯名单 + 东财映射表 → 合并后的名单。cross_parent_below 用来给补进来的东财题材标「跨行业」 */
export function applyEmMap(base: Universe, m: EmMap, cfg: WatchConfig["universe"]): Universe {
  const u = stripEm(base);
  const has = (s: string) => s in u.stocks;
  const tencentNames = new Set([...u.themes.filter((t) => t.kind === "concept").map((t) => normName(t.name)), ...u.excluded.map((x) => normName(x.name))]);
  const themes: ThemeDef[] = u.themes.map((t) => {
    const p = m.patched[t.code];
    if (!p) return t;
    const own = new Set(t.members);
    const add = p.added.filter((s) => has(s) && !own.has(s));
    return add.length ? { ...t, members: [...t.members, ...add], em_added: add } : t;
  });
  const level1 = themes.filter((t) => t.level === 1).map((t) => ({ code: t.code, set: new Set(t.members) })).sort((a, b) => a.code.localeCompare(b.code));
  const retired: { code: string; name: string }[] = [];
  for (const [code, x] of Object.entries(m.extra).sort(([a], [b]) => a.localeCompare(b))) {
    if (tencentNames.has(normName(x.name))) { retired.push({ code, name: x.name }); continue; }
    const members = x.members.filter(has);
    if (members.length < cfg.concept_min_members) continue;
    const { parent, overlap } = assignParent(members, level1);
    themes.push({ code, name: x.name, kind: "concept", level: 2, parent, parent_overlap: overlap, cross: overlap === null || overlap < cfg.cross_parent_below, members, origin: "eastmoney" });
  }
  const excluded = [...u.excluded, ...m.dropped.map((d) => ({ code: d.code, name: d.name, why: `东财概念：${d.why}` }))];
  return {
    ...u, themes, excluded, counts: countsOf(themes, u.stocks),
    sources: { ...(u.sources ?? {}), eastmoney: { ...emSummary(m), rule: EM_MAP_RULE, conflicts: m.conflicts, retired: [...m.retired, ...retired.map((r) => ({ ...r, why: "腾讯有了同名概念，用腾讯的", at: u.date }))],
      patched: Object.entries(m.patched).map(([code, p]) => ({ code, em_code: p.em_code, em_name: p.em_name, added: p.added.length, as_of: p.as_of })),
      note: m.date ? `东财成分是 ${m.date} 取的${m.error ? `；最近一次没取到：${humanReason(m.error)}；沿用这一份` : ""}` : m.error ? `东财还没取到过：${humanReason(m.error)}；名单只有腾讯这一份` : "东财还没补过，名单只有腾讯这一份" } },
  };
}

// ---------------------------------------------------------------- 取数（收盘后一次）

type Fetch = UniverseFetch;
const ROUTE_OF: Record<string, SourceId> = { push2: "em_push2", relay: "em_relay" };

export async function emCall<T>(ctx: ServiceContext, fetch: Fetch, endpoint: string, args: Record<string, unknown>, allowed: SourceId[], signal: AbortSignal): Promise<{ data: T; used: SourceId; errors: Partial<Record<SourceId, string>> }> {
  const routes = allowed.map((s) => (s === "em_push2" ? "push2" : "relay"));
  const r = await fetch(ctx, { endpoint, args: { ...args, routes }, consistency: { mode: "fresh" }, signal });
  const res = resultOf<T & { route?: string; route_errors?: Record<string, string> }>(r.envelope);
  const errors: Partial<Record<SourceId, string>> = {};
  for (const [k, v] of Object.entries(res?.route_errors ?? {})) if (ROUTE_OF[k]) errors[ROUTE_OF[k]!] = v;
  const env = r.envelope as { status?: unknown } | null;
  if (!res || env?.status === "failed" || !res.route || !ROUTE_OF[res.route]) {
    const note = failedNote(r.envelope) || "东财没取到";
    throw new SourceStepError(note, Object.fromEntries(allowed.map((s) => [s, errors[s] ?? note])));
  }
  return { data: res, used: ROUTE_OF[res.route]!, errors };
}

export interface RefreshDeps { fetch?: Fetch; now?: () => Date }

/** 取一遍东财板块和需要的成分，更新映射表（落盘）。取不到时保留原来的映射，只记错误 */
export async function refreshEmMap(ctx: ServiceContext, u: Universe, signal: AbortSignal, deps: RefreshDeps = {}): Promise<EmMap> {
  const fetch = deps.fetch ?? fetchEndpoint;
  const now = deps.now ?? (() => new Date());
  const cfg = (await watchConfig(ctx)).universe;
  const prev = readEmMap(ctx.dataRoot);
  const base = stripEm(u);
  const fail = (why: string): EmMap => { const m = { ...prev, error: why.slice(0, 200), tried_at: now().toISOString() }; writePrivateJson(emMapFile(ctx.dataRoot), m); return m; };

  // 1. 板块榜：概念带家数，行业只要名字
  const boards: EmBoardRow[] = [];
  let date: string | null = null, route: string | null = null;
  for (const [board_type, with_counts] of [["concept", true], ["industry1", false], ["industry2", false]] as const) {
    const res = await runChain(ctx.dataRoot, "em_boards", [{ sources: ["em_relay", "em_push2"], run: (allowed) => emCall<{ boards: EmBoardRow[]; source_time: string }>(ctx, fetch, "em_board_list", { board_type, with_counts }, allowed, signal) }], () => now().getTime());
    if (!res.data) return fail(`东财板块榜（${board_type}）没取到：${res.reason}`);
    boards.push(...res.data.boards);
    const st = res.data.source_time;
    if (/^\d{14}$/.test(st)) date = `${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}`;
    route = res.used;
  }

  // 2. 按名字映射；挑出要取成分的
  const ours = new Map<string, ThemeDef[]>();
  for (const t of base.themes) { const k = `${t.kind}|${normName(t.name)}`; ours.set(k, [...(ours.get(k) ?? []), t]); }
  const excludedNames = new Set(base.excluded.map((x) => normName(x.name)));
  const map: EmMap["map"] = {};
  const patchWant: { t: ThemeDef; b: EmBoardRow }[] = [];
  const extraWant: EmBoardRow[] = [];
  const dropped: EmMap["dropped"] = [];
  const deny = [...cfg.concept_name_deny, ...cfg.em_extra_name_deny];
  for (const b of boards) {
    const kind = KIND_OF[b.kind];
    if (!kind) continue;
    const hit = ours.get(`${kind}|${normName(b.name)}`)?.[0];
    if (hit) {
      map[hit.code] = { em_code: b.code, em_name: b.name };
      if (kind === "concept" && b.members_est !== null && hit.members.length < b.members_est * PATCH_BELOW && b.members_est - hit.members.length >= MIN_EXTRA_GAIN) patchWant.push({ t: hit, b });
      continue;
    }
    if (kind !== "concept") continue;
    if (excludedNames.has(normName(b.name))) { dropped.push({ code: b.code, name: b.name, why: "腾讯有同名概念，已按规则滤掉" }); continue; }
    const hitDeny = deny.find((w) => b.name.includes(w));
    if (hitDeny) { dropped.push({ code: b.code, name: b.name, why: `名字含「${hitDeny}」（属性 / 风格类）` }); continue; }
    const why = conceptExcluded(b.name, b.members_est, { ...cfg, concept_name_deny: [] });
    if (why) { dropped.push({ code: b.code, name: b.name, why }); continue; }
    extraWant.push(b);
  }

  // 3. 取成分（每批 MEMBER_BATCH 个板块）
  const want = [...patchWant.map((p) => p.b.code), ...extraWant.map((b) => b.code)];
  const membersBy = new Map<string, string[]>();
  const has = (s: string) => s in base.stocks;
  let memberErr: string | null = null;
  for (let i = 0; i < want.length; i += MEMBER_BATCH) {
    if (signal.aborted) return fail("取消了");
    const codes = want.slice(i, i + MEMBER_BATCH);
    const res = await runChain(ctx.dataRoot, "em_boards", [{ sources: ["em_relay", "em_push2"], run: (allowed) => emCall<{ boards: { code: string; members: EmMemberRow[]; error?: string }[] }>(ctx, fetch, "em_board_members", { codes }, allowed, signal) }], () => now().getTime());
    if (!res.data) { memberErr = res.reason; continue; }
    for (const b of res.data.boards) if (!b.error) membersBy.set(b.code, [...new Set(b.members.flatMap((m) => { const s = emSymbol(m.code, m.mkt, has); return s ? [s] : []; }))]);
  }
  if (want.length && !membersBy.size) return fail(`东财成分没取到：${memberErr ?? "原因不明"}`);

  // 4. 补成分 / 冲突
  const day = date ?? now().toISOString().slice(0, 10);
  const patched: EmMap["patched"] = {};
  const conflicts: EmMap["conflicts"] = [];
  for (const { t, b } of patchWant) {
    const em = membersBy.get(b.code);
    if (!em) { if (prev.patched[t.code]) patched[t.code] = prev.patched[t.code]!; continue; }
    const emSet = new Set(em);
    const inEm = t.members.filter((s) => emSet.has(s)).length / (t.members.length || 1);
    if (inEm >= SAME_OVERLAP) {
      const own = new Set(t.members);
      const added = em.filter((s) => !own.has(s));
      if (added.length) patched[t.code] = { em_code: b.code, em_name: b.name, added, as_of: day };
    } else conflicts.push({ code: t.code, name: t.name, em_code: b.code, em_name: b.name,
      why: `名字相同，腾讯 ${t.members.length} 只里只有 ${Math.round(inEm * 100)}% 在东财 ${em.length} 只里${inEm < CONFLICT_BELOW ? "，不像同一个概念" : "，不确定是不是同一个概念"}，不补` });
  }

  // 5. 东财独有的概念
  const kept = base.themes.filter((t) => t.kind === "concept").map((t) => ({ t, set: new Set(t.members) }));
  const extra: EmMap["extra"] = {};
  for (const b of extraWant) {
    const em = membersBy.get(b.code);
    if (!em) { if (prev.extra[b.code]) extra[b.code] = prev.extra[b.code]!; continue; }
    if (em.length < cfg.concept_min_members) { dropped.push({ code: b.code, name: b.name, why: `能对上的成分股只有 ${em.length} 只` }); continue; }
    const dup = kept.find(({ set }) => { let n = 0; for (const s of em) if (set.has(s)) n++; return n / (set.size + em.length - n) >= DUP_JACCARD; });
    if (dup) { dropped.push({ code: b.code, name: b.name, why: `和腾讯「${dup.t.name}」成分重合到 ${DUP_JACCARD}，视为同一个题材` }); continue; }
    extra[b.code] = { name: b.name, members: em, first_seen: prev.extra[b.code]?.first_seen ?? day, as_of: day };
  }
  // 以前补过、这次东财榜上没有了的：沿用（名单不跳变），as_of 写的还是旧日子
  for (const [code, x] of Object.entries(prev.extra)) if (!extra[code] && !boards.some((b) => b.code === code)) extra[code] = x;

  const m: EmMap = { schema: 1, updated_at: now().toISOString(), date, route, map, extra, patched, conflicts, dropped, retired: prev.retired.slice(-50),
    error: memberErr ? `部分成分没取到：${memberErr}` : null, tried_at: now().toISOString() };
  writePrivateJson(emMapFile(ctx.dataRoot), m);
  return m;
}

// ---------------------------------------------------------------- 后台

const running = new Map<string, Promise<EmMap | null>>();
const lastKick = new Map<string, number>();
export const emMapRunning = (ctx: Pick<ServiceContext, "dataRoot">) => running.has(ctx.dataRoot);

/**
 * 在后台补一次（同一数据目录同时只跑一份；上次失败后 30 分钟内不再试）。补完把 onDone 交回去（重写名单文件用）。
 * 返回这次有没有新发起。
 */
export function kickEmMap(ctx: ServiceContext, u: Universe, onDone: (m: EmMap) => void, deps: RefreshDeps = {}, nowMs = Date.now()): boolean {
  if (running.has(ctx.dataRoot)) return false;
  const last = lastKick.get(ctx.dataRoot) ?? 0;
  if (nowMs - last < 30 * 60_000) return false;
  lastKick.set(ctx.dataRoot, nowMs);
  const run = refreshEmMap(ctx, u, new AbortController().signal, deps)
    .then((m) => { try { onDone(m); } catch { /* 名单下次再合 */ } return m; }, () => null)
    .finally(() => running.delete(ctx.dataRoot));
  running.set(ctx.dataRoot, run);
  return true;
}
/** 测试用 */
export async function settleEmMap(ctx: Pick<ServiceContext, "dataRoot">): Promise<void> { await running.get(ctx.dataRoot); }
export function resetEmMap(): void { running.clear(); lastKick.clear(); }
