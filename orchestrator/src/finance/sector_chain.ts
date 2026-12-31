/**
 * 产业链盘面:把一条产业链拆成环节,每个环节对到题材名单里的板块,数出某个交易日收盘(或此刻)各环节的涨停、涨跌家数和成分股。
 *
 * - 环节怎么分:knowledge/chains/chains.json,只写「哪个环节看哪几个板块」,不写任何个股。成分股一律来自每天更新的题材名单
 *   (shortline/theme_universe.ts):板块里进了新票、退了旧票,这里跟着变;板块改名或下线时把对不上的名字列出来(missing),不静默少算。
 * - 收盘读数:回测面板(tactics/panel,交易日 17:30 更新)当天每只一行:涨跌幅、涨停 / 跌停 / 炸板、连板数、首封时刻、涨停原因标签。
 * - 此刻读数:全市场扫描的报价和涨停梯队。本进程算过就用本进程的(themesSnapshot),只读快照的 API 进程读后台进程发布的报价(watch/quotes)。
 *   这里不取数、不扫全市场。
 * - 没带日期 = 最新一天:有比收盘读数更新的此刻报价就用它,没有就用最新一份收盘读数。
 * - 全是程序数出来的事实,不经过模型;不读任何人的自选、持仓。取不到写明原因(available=false),不显示成 0。
 *
 * 内存:请求路径上只留最近几天压过的逐只事实(每天几千个小对象)和各天的涨停名单;回测面板原文解析完就丢。
 */
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { ServiceError, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { clockOf } from "./shortline/intraday.ts";
import { limitStateOf, rolesOf, type LadderInfo } from "./shortline/theme_calc.ts";
import { readUniverse, universeDates, universeFile, type Universe } from "./shortline/theme_universe.ts";
import { themesSnapshot, type SharedQuotes } from "./shortline/watch_themes.ts";
import { readWarm, readsOnly } from "./shortline/watch_warm.ts";

// ---------------------------------------------------------------- 环节表

export interface ChainSegmentDef { name: string; concepts: string[]; whole: boolean }
export interface ChainStageDef { name: string; segments: ChainSegmentDef[] }
export interface ChainDef { key: string; umbrella: string[]; stages: ChainStageDef[] }

const KEY_RE = /^[a-z][a-z0-9-]{1,39}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 校验并读出环节表。写错了直接抛(带哪一条、错在哪),不带病运行 */
export function parseChains(raw: unknown): ChainDef[] {
  const bad = (why: string): never => { throw new Error(`产业链环节表有误:${why}`); };
  const names = (v: unknown, where: string, allowEmpty = false): string[] => {
    if (!Array.isArray(v) || (!allowEmpty && !v.length) || v.some((x) => typeof x !== "string" || !x.trim())) bad(`${where} 要是板块名的数组`);
    const out = (v as string[]).map((x) => x.trim());
    if (new Set(out.map(normName)).size !== out.length) bad(`${where} 里有重复的板块名`);
    return out;
  };
  const list = isRecord(raw) ? raw.chains : null;
  if (!Array.isArray(list) || !list.length) return bad("没有 chains");
  const keys = new Set<string>();
  return list.map((c: unknown, i): ChainDef => {
    if (!isRecord(c) || typeof c.key !== "string" || !KEY_RE.test(c.key)) return bad(`第 ${i + 1} 条的 key 不对`);
    const key = c.key;
    if (keys.has(key)) bad(`${key} 重复了`);
    keys.add(key);
    const umbrella = names(c.umbrella, `${key}.umbrella`, true);
    if (!Array.isArray(c.stages) || !c.stages.length) bad(`${key} 没有 stages`);
    const segNames = new Set<string>();
    const stages = (c.stages as unknown[]).map((s, si): ChainStageDef => {
      if (!isRecord(s) || typeof s.name !== "string" || !s.name.trim()) return bad(`${key} 第 ${si + 1} 段没有名字`);
      if (!Array.isArray(s.segments) || !s.segments.length) bad(`${key}.${s.name} 没有 segments`);
      return { name: s.name.trim(), segments: (s.segments as unknown[]).map((g, gi): ChainSegmentDef => {
        if (!isRecord(g) || typeof g.name !== "string" || !g.name.trim()) return bad(`${key}.${String(s.name)} 第 ${gi + 1} 个环节没有名字`);
        const name = g.name.trim();
        // 环节名在一条链里唯一(展开全部按名字取);「~」开头留给「总概念里的其余成分」
        if (segNames.has(name) || name.startsWith("~") || name.length > 24) bad(`${key} 的环节名「${name}」重复或不合法`);
        segNames.add(name);
        if (g.whole !== undefined && typeof g.whole !== "boolean") bad(`${key}.${name}.whole 要是 true / false`);
        const whole = g.whole === true;
        if (!whole && !umbrella.length) bad(`${key}.${name} 没写 whole,这条链又没有总概念(umbrella),不知道取哪些成分`);
        return { name, concepts: names(g.concepts, `${key}.${name}.concepts`), whole };
      }) };
    });
    return { key, umbrella, stages };
  });
}

export interface ChainTable { list: ChainDef[]; byKey: Map<string, ChainDef>; stamp: string }
export const chainsFile = (repoRoot: string) => path.join(repoRoot, "knowledge", "chains", "chains.json");
const tables = new Map<string, ChainTable>();
/** 环节表(按文件修改时间记着;改了文件下一次请求就用新的) */
export function loadChains(repoRoot: string): ChainTable {
  const file = chainsFile(repoRoot);
  const stamp = `${fs.statSync(file).mtimeMs}`;
  const hit = tables.get(file);
  if (hit && hit.stamp === stamp) return hit;
  const list = parseChains(JSON.parse(fs.readFileSync(file, "utf8")));
  const table = { list, byKey: new Map(list.map((c) => [c.key, c])), stamp };
  tables.set(file, table);
  return table;
}

// ---------------------------------------------------------------- 题材名单 → 每条链、每个环节的成分股

/** 板块名对名字时不看全角半角括号和空白(源站自己就混着写) */
export function normName(s: string): string {
  return s.replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, "");
}

/** 环节对到的一个源站板块:名字、代码(链到题材页)、板块里有几只 */
export interface BoardRef { name: string; code: string; members: number }
interface SegmentIndex { stage: string; name: string; whole: boolean; boards: BoardRef[]; syms: string[] }
interface ChainIndex {
  key: string; umbrella: BoardRef[];
  /** 环节表里写了、这份名单里没有的板块名 */
  missing: string[];
  segments: SegmentIndex[];
  /** 这条链的全部成分(总概念 ∪ 各环节) */
  all: string[];
  /** 在总概念里、没归进任何环节的 */
  rest: string[];
  /** 成分股 → 它在这条链的哪几个环节 */
  segmentsOf: Map<string, string[]>;
}
export interface UniverseIndex {
  date: string; built_at: string; source: string;
  /** 这份名单里东财补充了几个板块;0 = 那次没补上(有的环节成分会比平时少),null = 名单没记这一项 */
  em_boards: number | null;
  chains: Map<string, ChainIndex>;
  /** 至少在一条链里的成分股 */
  covered: Set<string>;
  /** 名单里的股票名(当天行情里没有这只时用) */
  names: Map<string, string>;
  /** 成分股 → 申万二级行业名(只记链上的票) */
  industry: Map<string, string>;
  /** 名单里的概念板块(成分 5–250 只):用来说明「不在这些链里的涨停集中在哪」 */
  concepts: { name: string; code: string; syms: string[] }[];
}

const CONCEPT_MIN = 5, CONCEPT_MAX = 250;

/** 按环节表把一份题材名单拆成每条链、每个环节的成分股(纯函数) */
export function indexUniverse(u: Universe, chains: readonly ChainDef[]): UniverseIndex {
  const pool = new Map<string, string>();
  const intern = (s: string) => { const hit = pool.get(s); if (hit !== undefined) return hit; pool.set(s, s); return s; };
  const byName = new Map<string, Universe["themes"]>();
  for (const t of u.themes) { const k = normName(t.name); const a = byName.get(k); if (a) a.push(t); else byName.set(k, [t]); }
  const resolve = (boardNames: readonly string[], missing: string[]): { boards: BoardRef[]; syms: Set<string> } => {
    const boards: BoardRef[] = [], syms = new Set<string>();
    for (const n of boardNames) {
      const hits = byName.get(normName(n));
      if (!hits) { missing.push(n); continue; }
      for (const t of hits) { boards.push({ name: t.name, code: t.code, members: t.members.length }); for (const m of t.members) syms.add(intern(m)); }
    }
    return { boards, syms };
  };
  const covered = new Set<string>();
  const out = new Map<string, ChainIndex>();
  for (const c of chains) {
    const missing: string[] = [];
    const umb = resolve(c.umbrella, missing);
    const all = new Set(umb.syms), inSeg = new Set<string>();
    const segmentsOf = new Map<string, string[]>();
    const segments: SegmentIndex[] = [];
    for (const st of c.stages) for (const g of st.segments) {
      const got = resolve(g.concepts, missing);
      const syms = g.whole ? [...got.syms] : [...got.syms].filter((s) => umb.syms.has(s));
      for (const s of syms) { all.add(s); inSeg.add(s); const a = segmentsOf.get(s); if (a) a.push(g.name); else segmentsOf.set(s, [g.name]); }
      segments.push({ stage: st.name, name: g.name, whole: g.whole, boards: got.boards, syms });
    }
    for (const s of all) covered.add(s);
    out.set(c.key, { key: c.key, umbrella: umb.boards, missing: [...new Set(missing)], segments, all: [...all], rest: [...umb.syms].filter((s) => !inSeg.has(s)), segmentsOf });
  }
  const names = new Map<string, string>(), industry = new Map<string, string>();
  for (const s of covered) { const n = u.stocks[s]?.[0]; if (n) names.set(s, n); }
  for (const t of u.themes) if (t.kind === "industry2") for (const m of t.members) if (covered.has(m)) industry.set(intern(m), t.name);
  const concepts = u.themes.filter((t) => t.kind === "concept" && t.members.length >= CONCEPT_MIN && t.members.length <= CONCEPT_MAX)
    .map((t) => ({ name: t.name, code: t.code, syms: t.members.map(intern) }));
  return { date: u.date, built_at: u.built_at, source: u.source, em_boards: u.counts.em_concept ?? null, chains: out, covered, names, industry, concepts };
}

const indexes = new Map<string, UniverseIndex>();
const INDEX_KEEP = 3;
/** 某一天名单的索引。按名单文件的修改时间记着,记着的时候不解析名单文件 */
function indexFor(root: string, date: string, table: ChainTable, have?: Universe): UniverseIndex | null {
  let mtime: number;
  try { mtime = fs.statSync(universeFile(root, date)).mtimeMs; } catch { if (!have) return null; mtime = 0; }
  const key = `${root}|${date}|${mtime}|${table.stamp}`;
  const hit = indexes.get(key);
  if (hit) { indexes.delete(key); indexes.set(key, hit); return hit; }
  const u = have && have.date === date ? have : readUniverse(root, date);
  if (!u) return null;
  const idx = indexUniverse(u, table.list);
  indexes.set(key, idx);
  while (indexes.size > INDEX_KEEP) indexes.delete(indexes.keys().next().value!);
  return idx;
}

// ---------------------------------------------------------------- 每只票当天(或此刻)的事实

/**
 * ST(含 *ST)。涨停、炸板、位置(龙一 / 龙二 / 领涨)都不算它,跌停算 —— 和盯盘、复盘同一口径(东财涨停池不含 ST);
 * 也免得连板多的 ST 被标成一条链的龙一。
 */
const isSt = (name: string) => /ST/i.test(name);
export interface StockFact {
  name: string; pct: number | null;
  /** 涨停(不含 ST) */
  zt: boolean; dt: boolean;
  /** 炸板:触及涨停价、没封住(不含 ST) */
  broke: boolean; halted: boolean;
  /** ST 封在涨停价:不计入涨停只数,名单里照样标出来 */
  st_up: boolean;
  /** 连板数(没涨停是 0;此刻涨停、梯队里还没有它的也先记 0,由 withBoards 按上一交易日推算) */
  boards: number;
  /** 首封时刻 HH:MM */
  seal: string | null;
  /** 流通市值(亿元) */
  cap: number | null;
  amount: number | null;
  /** 涨停原因标签(源站归因,收盘定稿后才有) */
  tags: string[] | null;
}
export interface DayFacts {
  date: string; live: boolean;
  /** 此刻读数的扫描时刻(ISO);收盘读数是 null */
  as_of: string | null;
  /** 此刻读数带没带涨停梯队(连板、首封从那里来);收盘读数恒为 true */
  ladder: boolean;
  rows: ReadonlyMap<string, StockFact>;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
/** 首封时刻统一成 HH:MM(回测面板是 937 这样的整数,涨停梯队是 093700 这样的字符串) */
export function sealOf(v: unknown): string | null {
  let d: string;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) d = String(Math.trunc(v));
  else if (typeof v === "string") d = v.replace(/\D/g, "");
  else return null;
  if (d.length === 3 || d.length === 5) d = `0${d}`;
  if (d.length !== 4 && d.length !== 6) return null;
  const hh = d.slice(0, 2), mm = d.slice(2, 4);
  return hh <= "23" && mm <= "59" ? `${hh}:${mm}` : null;
}

/** 回测面板某一天的原文 → 每只票的事实(纯函数)。不是这一天的、缺列的返回 null */
export function panelFacts(raw: unknown, date: string): DayFacts | null {
  if (!isRecord(raw) || raw.date !== date || !Array.isArray(raw.cols) || !Array.isArray(raw.rows)) return null;
  const cols = raw.cols as unknown[];
  const ix = (n: string) => cols.indexOf(n);
  const [code, mkt, name, pc, c, zt, dt] = ["code", "mkt", "name", "pc", "c", "zt", "dt"].map(ix) as [number, number, number, number, number, number, number];
  if ([code, mkt, pc, c, zt, dt].some((i) => i < 0)) return null;
  const [zb, halt, lb, seal, cap, amt, tags] = ["zb", "halt", "lb", "first_seal", "float_cap", "amt", "tags"].map(ix) as [number, number, number, number, number, number, number];
  const rows = new Map<string, StockFact>();
  for (const r of raw.rows as unknown[][]) {
    const sym = `${String(r[mkt])}${String(r[code])}`;
    if (!/^(?:sh|sz|bj)\d{6}$/.test(sym)) continue;
    const halted = halt >= 0 && r[halt] === true;
    const p = Number(r[pc]), cl = Number(r[c]), title = name >= 0 && typeof r[name] === "string" ? (r[name] as string) : sym.slice(2);
    const st = isSt(title), sealed = r[zt] === true && !halted, isZt = sealed && !st;
    const tg = tags >= 0 && Array.isArray(r[tags]) ? (r[tags] as unknown[]).filter((t): t is string => typeof t === "string" && t.trim() !== "").slice(0, 4) : [];
    rows.set(sym, {
      name: title,
      pct: !halted && p > 0 && cl > 0 ? round2((cl / p - 1) * 100) : null,
      zt: isZt, dt: r[dt] === true && !halted, broke: zb >= 0 && r[zb] === true && !halted && !st, halted, st_up: sealed && st,
      boards: isZt ? (lb >= 0 && typeof r[lb] === "number" && (r[lb] as number) > 0 ? (r[lb] as number) : 1) : 0,
      seal: isZt && seal >= 0 ? sealOf(r[seal]) : null,
      cap: cap >= 0 && typeof r[cap] === "number" && (r[cap] as number) > 0 ? round2(r[cap] as number) : null,
      amount: amt >= 0 && typeof r[amt] === "number" ? (r[amt] as number) : null,
      tags: isZt && tg.length ? tg : null,
    });
  }
  return rows.size ? { date, live: false, as_of: null, ladder: true, rows } : null;
}

/** 一份报价的精简行(和后台发布的报价快照同序的前几列就够):名字、现价、涨跌幅、最高、昨收、成交额、涨停价、跌停价、流通市值 */
export interface LiveQuote { name: string; price: number | null; pct: number | null; high: number | null; last_close: number | null; amount: number | null; limit_up: number | null; limit_down?: number | null; float_cap?: number | null }
const EPS = 1e-6;
/** 此刻的报价和涨停梯队 → 每只票的事实(纯函数)。涨停 / 跌停按现价在不在涨跌停价上判;炸板 = 最高到过涨停价、现在不在 */
export function liveFacts(day: string, asOf: string | null, quotes: Iterable<[string, LiveQuote]>, ladder: ReadonlyMap<string, Pick<LadderInfo, "boards" | "first_seal">> | null): DayFacts {
  const rows = new Map<string, StockFact>();
  for (const [sym, q] of quotes) {
    // 上市头几天没有涨跌幅限制的新股,源站把涨停价给成 -1:不判涨跌停(不然「现价 ≥ -1」恒成立,跌着的也算涨停)
    const unlimited = q.limit_up !== null && q.limit_up <= 0;
    const state = unlimited ? null : limitStateOf({ symbol: sym, name: q.name, price: q.price, last_close: q.last_close, limit_up: q.limit_up, limit_down: q.limit_down ?? null });
    const st = isSt(q.name), zt = state === "up" && !st, lad = zt ? ladder?.get(sym.slice(2)) ?? null : null;
    rows.set(sym, {
      name: q.name || sym.slice(2), pct: q.pct === null ? null : round2(q.pct), zt, dt: state === "down",
      broke: !zt && !st && q.high !== null && q.limit_up !== null && q.limit_up > 0 && q.high >= q.limit_up - EPS,
      halted: false, st_up: state === "up" && st, boards: zt && lad && lad.boards > 0 ? lad.boards : 0, seal: lad ? sealOf(lad.first_seal) : null,
      cap: typeof q.float_cap === "number" && q.float_cap > 0 ? round2(q.float_cap) : null, amount: q.amount, tags: null,
    });
  }
  return { date: day, live: true, as_of: asOf, ladder: ladder !== null, rows };
}

const boarded = new WeakMap<DayFacts, { prev: ZtDay | null; out: DayFacts }>();
/**
 * 此刻涨停、梯队里还没有它的(刚封上,或梯队这次没取到):连板数按上一交易日的收盘记录推算 —— 上一日 n 板,今天涨停就是 n+1 板。
 * 上一日不在涨停名单里、或那天的记录没有,按 1 板。
 */
export function withBoards(facts: DayFacts, prev: ZtDay | null): DayFacts {
  if (!facts.live) return facts;
  const hit = boarded.get(facts);
  if (hit && hit.prev === prev) return hit.out;
  let rows: Map<string, StockFact> | null = null;
  for (const [sym, r] of facts.rows) if (r.zt && r.boards === 0) { rows ??= new Map(facts.rows); rows.set(sym, { ...r, boards: (prev?.get(sym) ?? 0) + 1 }); }
  const out = rows ? { ...facts, rows } : facts;
  boarded.set(facts, { prev, out });
  return out;
}

// ---------------------------------------------------------------- 读回测面板:最近几天的完整事实 + 各天的涨停名单

const unzip = promisify(gunzip);
const panelDir = (root: string) => path.join(root, "tactics", "panel");
const panelFile = (root: string, date: string) => path.join(panelDir(root), date.slice(0, 4), `${date}.json.gz`);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const dateLists = new Map<string, { at: number; dates: string[] }>();
const DATES_TTL_MS = 30_000;
/** 回测面板里有哪些交易日(升序;半分钟内不重新列目录) */
async function panelDates(root: string, nowMs: number): Promise<string[]> {
  const hit = dateLists.get(root);
  if (hit && nowMs - hit.at < DATES_TTL_MS && nowMs >= hit.at) return hit.dates;
  const dates: string[] = [];
  const years = await fs.promises.readdir(panelDir(root)).catch(() => [] as string[]);
  for (const y of years) if (/^\d{4}$/.test(y)) for (const f of await fs.promises.readdir(path.join(panelDir(root), y)).catch(() => [] as string[])) {
    const m = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(f);
    if (m && m[1]!.startsWith(y)) dates.push(m[1]!);
  }
  dates.sort();
  dateLists.set(root, { at: nowMs, dates });
  return dates;
}

/** 涨停名单:带市场前缀的代码 → 连板数 */
export type ZtDay = ReadonlyMap<string, number>;
const fullDays = new Map<string, { stamp: number; facts: DayFacts }>();
const ztDays = new Map<string, { stamp: number; zt: ZtDay }>();
const FULL_KEEP = 3, ZT_KEEP = 24;
const loading = new Map<string, Promise<DayFacts | null>>();
const keep = <V>(m: Map<string, V>, key: string, v: V, max: number): void => { m.delete(key); m.set(key, v); while (m.size > max) m.delete(m.keys().next().value!); };
const ztOf = (f: DayFacts): ZtDay => new Map([...f.rows].flatMap(([s, r]) => (r.zt ? [[s, r.boards] as const] : [])));

async function parsePanel(file: string, date: string): Promise<DayFacts | null> {
  const going = loading.get(file);
  if (going) return going;
  const p = (async () => {
    try { return panelFacts(JSON.parse((await unzip(await fs.promises.readFile(file))).toString("utf8")), date); } catch { return null; }
  })().finally(() => loading.delete(file));
  loading.set(file, p);
  return p;
}
const stampOf = async (file: string): Promise<number | null> => { try { return (await fs.promises.stat(file)).mtimeMs; } catch { return null; } };

/** 某个交易日收盘的完整事实;面板里没有这一天、读不出来都是 null */
async function settledFacts(root: string, date: string): Promise<DayFacts | null> {
  const file = panelFile(root, date), stamp = await stampOf(file);
  if (stamp === null) return null;
  const hit = fullDays.get(file);
  if (hit && hit.stamp === stamp) { keep(fullDays, file, hit, FULL_KEEP); return hit.facts; }
  const facts = await parsePanel(file, date);
  if (!facts) return null;
  keep(fullDays, file, { stamp, facts }, FULL_KEEP);
  keep(ztDays, file, { stamp, zt: ztOf(facts) }, ZT_KEEP);
  return facts;
}
/** 某个交易日的涨停名单(只留名单,不留整天的事实) */
async function settledZt(root: string, date: string): Promise<ZtDay | null> {
  const file = panelFile(root, date), stamp = await stampOf(file);
  if (stamp === null) return null;
  const hit = ztDays.get(file);
  if (hit && hit.stamp === stamp) return hit.zt;
  const full = fullDays.get(file);
  const facts = full && full.stamp === stamp ? full.facts : await parsePanel(file, date);
  if (!facts) return null;
  const zt = ztOf(facts);
  keep(ztDays, file, { stamp, zt }, ZT_KEEP);
  return zt;
}

// ---------------------------------------------------------------- 此刻读数从哪来

export interface LiveSource { facts: DayFacts; universe: { date: string; have?: Universe } }
const liveBuilt = new WeakMap<object, DayFacts>();
/**
 * 此刻的全市场读数:本进程算过用本进程的;只读快照的 API 进程读后台进程发布的报价(只认今天发布的)。
 * 都没有返回 null(这时只给收盘读数)。不取数。
 */
async function liveNow(ctx: ServiceContext, now: Date): Promise<LiveSource | null> {
  const snap = themesSnapshot(ctx);
  if (snap) {
    let facts = liveBuilt.get(snap.qmap);
    if (!facts) { facts = liveFacts(snap.day, snap.scanned_at, snap.qmap, snap.ladder); liveBuilt.set(snap.qmap, facts); }
    return { facts, universe: { date: snap.u.date, have: snap.u } };
  }
  const root = ctx.dataRoot;
  if (!readsOnly(root)) return null;
  const got = await readWarm<SharedQuotes>(root, "quotes", true).catch(() => null);
  const view = got?.file.view;
  if (!view || view.date !== clockOf(now).day || !view.quotes || !DAY_RE.test(view.day)) return null;
  let facts = liveBuilt.get(view);
  if (!facts) {
    const quotes = function* (): Generator<[string, LiveQuote]> {
      for (const [sym, r] of Object.entries(view.quotes)) yield [sym, { name: r[0], price: r[1], pct: r[2], high: r[4], last_close: r[6], amount: r[7], limit_up: r[8], limit_down: r[9], float_cap: r[10] }];
    };
    const ladder = view.ladder ? new Map(Object.entries(view.ladder).map(([code, l]) => [code, { boards: l[0], first_seal: l[2] }])) : null;
    facts = liveFacts(view.day, view.scanned_at, quotes(), ladder);
    liveBuilt.set(view, facts);
  }
  return { facts, universe: { date: view.universe.date } };
}

// ---------------------------------------------------------------- 数出来

export interface Stat {
  /** 名单里的只数 */
  stocks: number;
  /** 有涨跌幅的只数(停牌、当天没行情的不算) */
  priced: number;
  up: number; down: number; limit_up: number; limit_down: number; broke: number; halted: number;
  /** 平均涨跌幅(等权,%) */
  avg_pct: number | null;
  /** 最高连板 */
  highest: number;
}
export interface StockRow {
  /** 六位代码 */
  code: string; name: string; pct: number | null;
  limit: "up" | "down" | null; boards: number; first_seal: string | null; broke: boolean; halted: boolean;
  /** ST 封在涨停价(不计入涨停只数,limit 是 null) */
  st_up: boolean;
  /** 流通市值(亿元) */
  cap_yi: number | null;
  /** 近几个交易日(含这一天)涨停次数;null = 前几天的记录没读全 */
  recent: number | null;
  /** 涨停原因标签(源站归因) */
  reasons: string[];
  /** 链上的位置:龙一 / 龙二 / 领涨(规则和题材页一致) */
  roles: string[];
  facts: string[];
  /** 在这条链的哪几个环节 */
  segments: string[];
}
export interface TrendDay { date: string; limit_up: number | null }
export interface SegmentBody {
  name: string; whole: boolean; boards: BoardRef[]; stat: Stat;
  /** 近几个交易日各自的涨停只数(成分股用这一天的名单) */
  trend: TrendDay[];
  /** 前几只:涨停在前(连板多、首封早),其余按涨幅 */
  stocks: StockRow[];
  /** 没列出来的还有几只 */
  more: number;
}
/** 上一个有记录的交易日涨停的一只,这一天怎么走 */
export interface FollowRow { code: string; name: string; prev_boards: number; pct: number | null; limit: "up" | "down" | null; boards: number; broke: boolean; halted: boolean }
/** 接力反馈:上一个有记录的交易日这条链上涨停的那几只,这一天整体怎么走 */
export interface Follow {
  /** 哪天涨停的 */
  date: string;
  /** 那天涨停几只(下面各数都是在这几只里数的) */
  count: number;
  limit_up: number; limit_down: number; broke: number; up: number; down: number; halted: number; avg_pct: number | null;
  /** 那天连板高的在前 */
  stocks: FollowRow[]; more: number;
}
export interface FallenRow { code: string; name: string; segments: string[]; /** 上一日是几板(0 = 上一日没涨停) */ prev_boards: number }
export interface ChainBody {
  key: string; umbrella: BoardRef[]; missing: string[]; totals: Stat; trend: TrendDay[];
  /** 上一日涨停的今天怎么样;上一日没有记录、或这条链上没有涨停是 null */
  follow: Follow | null;
  /** 跌停的(流通市值大的在前) */
  fallen: FallenRow[];
  /** 这条链上的前排:有位置或事实标签的几只 */
  lead: StockRow[];
  /** 这条链的涨停股里,各个涨停原因标签出现了几次(源站归因;收盘读数才有) */
  reasons: { tag: string; count: number }[];
  stages: { name: string; segments: SegmentBody[] }[];
  rest: { stat: Stat; stocks: StockRow[]; more: number; industries: { name: string; stocks: number; limit_up: number }[] } | null;
}
export interface ChainBrief { key: string; stocks: number; limit_up: number; limit_down: number; up: number; down: number; priced: number; highest: number; avg_pct: number | null; top_segment: { name: string; limit_up: number } | null }
export interface Uncovered { name: string; code: string; members: number; limit_up: number; stocks: { code: string; name: string }[] }

/** 近几个交易日(含看的这一天)的涨停名单,升序;某天没读到是 null */
export interface RecentDays { dates: string[]; zt: (ZtDay | null)[] }
export const RECENT_DAYS = 5;
const TOP = 8, TOP_MAX = 16, LEAD_MAX = 6, FOLLOW_TOP = 8, FALLEN_TOP = 8, REST_TOP = 12, INDUSTRY_TOP = 8, UNCOVERED_TOP = 4, UNCOVERED_MIN = 3, REASON_TOP = 8;
/** 「总概念里的其余成分」在展开全部时的名字 */
export const REST_SEGMENT = "~rest";

export function statOf(syms: readonly string[], rows: ReadonlyMap<string, StockFact>): Stat {
  let priced = 0, up = 0, down = 0, zt = 0, dt = 0, broke = 0, halted = 0, sum = 0, highest = 0;
  for (const s of syms) {
    const r = rows.get(s);
    if (!r) continue;
    if (r.halted) { halted++; continue; }
    if (r.zt) { zt++; if (r.boards > highest) highest = r.boards; }
    if (r.dt) dt++;
    if (r.broke) broke++;
    if (r.pct !== null) { priced++; sum += r.pct; if (r.pct > 0) up++; else if (r.pct < 0) down++; }
  }
  return { stocks: syms.length, priced, up, down, limit_up: zt, limit_down: dt, broke, halted, avg_pct: priced ? round2(sum / priced) : null, highest };
}

const trendOf = (syms: readonly string[], recent: RecentDays): TrendDay[] =>
  recent.dates.map((date, i) => { const zt = recent.zt[i]; return { date, limit_up: zt ? syms.reduce((n, s) => n + (zt.has(s) ? 1 : 0), 0) : null }; });

const rankOf = (r: StockRow) => (r.limit === "up" ? 0 : r.halted ? 3 : r.pct === null ? 2 : 1);
const byStrength = (a: StockRow, b: StockRow) =>
  rankOf(a) - rankOf(b)
  || (a.limit === "up" ? b.boards - a.boards || (a.first_seal ?? "99:99").localeCompare(b.first_seal ?? "99:99") : 0)
  || (b.pct ?? -999) - (a.pct ?? -999) || a.code.localeCompare(b.code);
const topCount = (total: number, limitUp: number) => Math.min(total, Math.max(TOP, Math.min(limitUp, TOP_MAX)));

/** 一条链的盘面(纯函数):各环节的家数、近几日涨停、前几只,链上的前排,总概念里没归进环节的 */
export function chainBody(index: UniverseIndex, key: string, facts: DayFacts, recent: RecentDays, expand?: string): { chain: ChainBody; expanded: { name: string; stocks: StockRow[] } | null } | null {
  const ci = index.chains.get(key);
  if (!ci) return null;
  const allDays = recent.zt.every((z) => z !== null);
  const recentOf = (sym: string): number | null => (allDays ? recent.zt.reduce((n, z) => n + (z!.has(sym) ? 1 : 0), 0) : null);
  // 位置(龙一 / 龙二 / 领涨)按整条链排,规则用题材页那一套
  const present = ci.all.flatMap((sym) => { const f = facts.rows.get(sym); return f && !f.halted ? [{ sym, f }] : []; });
  const inRank = present.filter(({ f }) => !isSt(f.name));
  const roles = rolesOf(inRank.map(({ sym, f }) => ({ code: sym, pct: f.pct, zt: f.zt, boards: f.boards, first_seal: f.seal, recent: recentOf(sym), amount: f.amount })), RECENT_DAYS);
  const zts = present.filter((x) => x.f.zt);
  const maxBoards = zts.reduce((m, x) => Math.max(m, x.f.boards), 0);
  const firstSeal = zts.map((x) => x.f.seal).filter((s): s is string => s !== null).sort()[0] ?? null;
  const topPct = inRank.reduce((m, x) => (!x.f.zt && x.f.pct !== null && x.f.pct > m ? x.f.pct : m), 0);
  const maxRecent = allDays ? inRank.reduce((m, x) => Math.max(m, recentOf(x.sym) ?? 0), 0) : 0;
  const rowOf = (sym: string): StockRow => {
    const f = facts.rows.get(sym) ?? null, code = sym.slice(2), rc = recentOf(sym);
    const notes: string[] = [];
    if (f && !f.halted && !isSt(f.name)) {
      if (f.zt && maxBoards >= 2 && f.boards === maxBoards) notes.push(`链上最高 ${maxBoards} 板`);
      if (f.zt && firstSeal !== null && f.seal === firstSeal) notes.push(`首封最早 ${firstSeal}`);
      if (!f.zt && topPct > 0 && f.pct === topPct) notes.push("未涨停里涨幅第一");
      if (maxRecent >= 2 && rc === maxRecent) notes.push(`近 ${RECENT_DAYS} 日涨停 ${rc} 次，链上最多`);
    }
    return {
      code, name: f?.name || index.names.get(sym) || code, pct: f ? f.pct : null,
      limit: f?.zt ? "up" : f?.dt ? "down" : null, boards: f?.boards ?? 0, first_seal: f?.seal ?? null, broke: f?.broke ?? false, halted: f?.halted ?? false, st_up: f?.st_up ?? false,
      cap_yi: f?.cap ?? null, recent: rc, reasons: f?.tags ?? [], roles: roles.get(sym)?.roles ?? [], facts: notes, segments: ci.segmentsOf.get(sym) ?? [],
    };
  };
  const ranked = (syms: readonly string[]) => syms.map(rowOf).sort(byStrength);
  let expanded: { name: string; stocks: StockRow[] } | null = null;
  const stages: ChainBody["stages"] = [];
  for (const seg of ci.segments) {
    const stat = statOf(seg.syms, facts.rows), rows = ranked(seg.syms), n = topCount(rows.length, stat.limit_up);
    if (expand === seg.name) expanded = { name: seg.name, stocks: rows };
    let stage = stages.at(-1);
    if (!stage || stage.name !== seg.stage) { stage = { name: seg.stage, segments: [] }; stages.push(stage); }
    stage.segments.push({ name: seg.name, whole: seg.whole, boards: seg.boards, stat, trend: trendOf(seg.syms, recent), stocks: rows.slice(0, n), more: rows.length - n });
  }
  // 未涨停里涨幅第一只算整条链的一只;「链上的前排」按 龙一 → 龙二 → 领涨 → 其余有标签的 排
  const leadRank = (r: StockRow) => (r.roles.includes("龙一") ? 0 : r.roles.includes("龙二") ? 1 : r.roles.includes("领涨") ? 2 : 3);
  // 当天在跌的不算前排(「近几日涨停最多」的票今天可能正在退潮)
  const lead = ci.all.map(rowOf).filter((r) => r.roles.length || (r.facts.length && (r.pct ?? 0) > 0)).sort((a, b) => leadRank(a) - leadRank(b) || byStrength(a, b)).slice(0, LEAD_MAX);
  let rest: ChainBody["rest"] = null;
  if (ci.rest.length) {
    const rows = ranked(ci.rest), stat = statOf(ci.rest, facts.rows), n = Math.min(rows.length, Math.max(REST_TOP, Math.min(stat.limit_up, TOP_MAX)));
    if (expand === REST_SEGMENT) expanded = { name: REST_SEGMENT, stocks: rows };
    const groups = new Map<string, { stocks: number; limit_up: number }>();
    for (const sym of ci.rest) {
      const name = index.industry.get(sym) ?? "其他", g = groups.get(name) ?? { stocks: 0, limit_up: 0 };
      g.stocks++; if (facts.rows.get(sym)?.zt) g.limit_up++;
      groups.set(name, g);
    }
    const industries = [...groups].map(([name, g]) => ({ name, ...g })).sort((a, b) => b.limit_up - a.limit_up || b.stocks - a.stocks || a.name.localeCompare(b.name)).slice(0, INDUSTRY_TOP);
    rest = { stat, stocks: rows.slice(0, n), more: rows.length - n, industries };
  }
  // 接力:上一日涨停的,这一天怎么走
  const prev = recent.zt.at(-2) ?? null;
  let follow: Follow | null = null;
  const was = prev ? ci.all.filter((s) => prev.has(s)) : [];
  if (prev && was.length) {
    const st = statOf(was, facts.rows);
    const rows = was.map((sym): FollowRow => {
      const f = facts.rows.get(sym) ?? null;
      return { code: sym.slice(2), name: f?.name || index.names.get(sym) || sym.slice(2), prev_boards: prev.get(sym)!, pct: f ? f.pct : null, limit: f?.zt ? "up" : f?.dt ? "down" : null, boards: f?.boards ?? 0, broke: f?.broke ?? false, halted: f?.halted ?? false };
    }).sort((a, b) => b.prev_boards - a.prev_boards || Number(b.limit === "up") - Number(a.limit === "up") || (b.pct ?? -999) - (a.pct ?? -999) || a.code.localeCompare(b.code));
    follow = { date: recent.dates.at(-2)!, count: was.length, limit_up: st.limit_up, limit_down: st.limit_down, broke: st.broke, up: st.up, down: st.down, halted: st.halted, avg_pct: st.avg_pct, stocks: rows.slice(0, FOLLOW_TOP), more: Math.max(0, rows.length - FOLLOW_TOP) };
  }
  const fallen = present.filter((x) => x.f.dt).sort((a, b) => (b.f.cap ?? 0) - (a.f.cap ?? 0) || a.sym.localeCompare(b.sym)).slice(0, FALLEN_TOP)
    .map(({ sym, f }): FallenRow => ({ code: sym.slice(2), name: f.name, segments: ci.segmentsOf.get(sym) ?? [], prev_boards: prev?.get(sym) ?? 0 }));
  const tagCount = new Map<string, number>();
  for (const x of zts) for (const tag of x.f.tags ?? []) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  const reasons = [...tagCount].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, REASON_TOP);
  return { chain: { key, umbrella: ci.umbrella, missing: ci.missing, totals: statOf(ci.all, facts.rows), trend: trendOf(ci.all, recent), follow, fallen, lead, reasons, stages, rest }, expanded };
}

/** 每条链一行:只数、涨停、最高板、涨停最多的环节(纯函数) */
export function chainBriefs(index: UniverseIndex, facts: DayFacts): ChainBrief[] {
  return [...index.chains.values()].map((ci) => {
    const t = statOf(ci.all, facts.rows);
    let top: ChainBrief["top_segment"] = null;
    for (const seg of ci.segments) {
      const n = seg.syms.reduce((k, s) => k + (facts.rows.get(s)?.zt ? 1 : 0), 0);
      if (n > 0 && (!top || n > top.limit_up)) top = { name: seg.name, limit_up: n };
    }
    return { key: ci.key, stocks: t.stocks, limit_up: t.limit_up, limit_down: t.limit_down, up: t.up, down: t.down, priced: t.priced, highest: t.highest, avg_pct: t.avg_pct, top_segment: top };
  });
}

/** 全市场涨停(不含 ST)里有多少在这些链上;不在链上的集中在哪几个概念板块(纯函数) */
export function coverageOf(index: UniverseIndex, facts: DayFacts): { market_limit_up: number; on_chains: number; uncovered: Uncovered[] } {
  const outside = new Set<string>();
  let total = 0;
  for (const [sym, r] of facts.rows) if (r.zt) { total++; if (!index.covered.has(sym)) outside.add(sym); }
  const hits: (Uncovered & { all: string[] })[] = [];
  if (outside.size >= UNCOVERED_MIN) for (const c of index.concepts) {
    const got = c.syms.filter((s) => outside.has(s));
    if (got.length < UNCOVERED_MIN) continue;
    hits.push({ name: c.name, code: c.code, members: c.syms.length, limit_up: got.length, all: got, stocks: got.slice(0, 4).map((s) => ({ code: s.slice(2), name: facts.rows.get(s)?.name ?? s.slice(2) })) });
  }
  hits.sort((a, b) => b.limit_up - a.limit_up || a.members - b.members || a.name.localeCompare(b.name));
  // 同一批票常常同时在好几个板块里:只留第一个(涨停多的、板块小的在前),后面的要带来没列过的票才留
  const shown = new Set<string>(), picked: Uncovered[] = [];
  for (const h of hits) {
    if (picked.length >= UNCOVERED_TOP) break;
    const fresh = h.all.filter((sym) => !shown.has(sym));
    if (!fresh.length) continue;
    for (const sym of h.all) shown.add(sym);
    const { all: _all, ...rest } = h;
    picked.push(rest);
  }
  return { market_limit_up: total, on_chains: total - outside.size, uncovered: picked };
}

// ---------------------------------------------------------------- 视图

export const SECTOR_CHAIN_SOURCE = "环节划分是产品维护的对应表；成分股来自题材名单（腾讯板块、东财板块，每个交易日收盘后更新）；涨跌幅、涨停、连板、首封时刻、涨停原因来自收盘行情和涨停池，盘中来自全市场报价";
export const SETTLE_HINT = "交易日 17:30 之后更新";

export interface SectorChainBody {
  available: boolean;
  /** available=false 时的原因 */
  reason: string | null;
  /** 读数是哪个交易日的 */
  date: string | null;
  /** true = 此刻的报价(盘中或收盘后定稿前);false = 收盘定稿 */
  live: boolean;
  /** 今天开着市、却只能先给更早那天的收盘读数时的说明(页面放在最上面,免得当成今天的);其余是 null */
  behind: string | null;
  as_of: string | null;
  universe: { date: string; source: string } | null;
  source: string;
  /** 近几个交易日的日期(升序,最后一个是 date) */
  days: string[];
  chains: ChainBrief[];
  chain: ChainBody | null;
  /** 带了 seg 时:这个环节的全部成分 */
  expanded: { name: string; stocks: StockRow[] } | null;
  coverage: { market_limit_up: number; on_chains: number; uncovered: Uncovered[] } | null;
  notes: string[];
}

export interface SectorChainDeps {
  now?: () => Date;
  /** 此刻读数从哪来(测试替换);不给 = liveNow */
  live?: (ctx: ServiceContext, now: Date) => Promise<LiveSource | null>;
}

const unavailable = (reason: string, notes: string[] = []): SectorChainBody =>
  ({ available: false, reason, date: null, live: false, behind: null, as_of: null, universe: null, source: SECTOR_CHAIN_SOURCE, days: [], chains: [], chain: null, expanded: null, coverage: null, notes });

/** 报价是收盘以后扫的:当天 15:00 起,或扫描那天已经不是这份读数的那天(休市日、第二天盘前) */
function afterClose(facts: Pick<DayFacts, "date" | "as_of">): boolean {
  if (!facts.as_of) return false;
  const at = clockOf(new Date(facts.as_of));
  return at.day !== facts.date || at.hm >= "15:00";
}

/**
 * 这一天之前的几个交易日,以交易日历为准:收盘读数缺了哪天,那天就是没有(近几日涨停先空着、接力不列),
 * 不拿更早的一天顶上 —— 不然「上个交易日涨停的」说的其实是好几天前。日历没盖到那么早的,按已有的收盘读数排。
 */
function priorDays(day: string, panel: readonly string[], calendar: readonly string[]): string[] {
  const want = RECENT_DAYS - 1, known = calendar.filter((d) => d < day);
  return (known.length >= want ? known : panel.filter((d) => d < day)).slice(-want);
}

/**
 * 产业链盘面。query:key = 哪条链(不给只回每条链一行)、date = 哪个交易日(不给 = 最新:有比收盘读数更新的此刻报价就用它)、
 * seg = 展开哪个环节的全部成分。
 */
export async function sectorChainView(ctx: ServiceContext, query: Record<string, string>, _signal?: AbortSignal, deps: SectorChainDeps = {}): Promise<SectorChainBody> {
  const now = (deps.now ?? (() => new Date()))();
  let table: ChainTable;
  try { table = loadChains(ctx.repoRoot); } catch { return unavailable("产业链的环节表读不出来，稍后再试"); }
  const key = query.key || undefined, seg = query.seg || undefined, asked = query.date || undefined;
  if (key !== undefined && !table.byKey.has(key)) throw new ServiceError("bad_query", "没有这条产业链。");
  if (asked !== undefined && !DAY_RE.test(asked)) throw new ServiceError("bad_query", "请指定有效的日期。");
  if (seg !== undefined) {
    const def = key ? table.byKey.get(key)! : null;
    if (!def || (seg !== REST_SEGMENT && !def.stages.some((s) => s.segments.some((g) => g.name === seg)))) throw new ServiceError("bad_query", "没有这个环节。");
  }
  const root = ctx.dataRoot;
  const dates = await panelDates(root, now.getTime());
  const latestPanel = dates.at(-1) ?? null;
  const live = await (deps.live ?? liveNow)(ctx, now).catch(() => null);
  const liveIsNewer = live !== null && (latestPanel === null || live.facts.date > latestPanel);
  const notes: string[] = [];
  let facts: DayFacts | null = null, have: Universe | undefined, wantUniverse: string | null = null, behind: string | null = null;
  if (liveIsNewer && (asked === undefined || asked === live.facts.date)) {
    facts = live.facts; wantUniverse = live.universe.date; have = live.universe.have;
  } else {
    const day = asked ?? latestPanel;
    if (day === null) return unavailable(`收盘读数还没有（${SETTLE_HINT}）`);
    if (!dates.includes(day)) return unavailable(latestPanel !== null && day > latestPanel ? `${day} 的收盘读数还没出来（${SETTLE_HINT}），现在最新到 ${latestPanel}` : `${day} 没有收盘读数（不是交易日，或早于已有的数据）`);
    facts = await settledFacts(root, day);
    if (!facts) return unavailable(`${day} 的收盘读数没读出来，稍后再试`);
    // 没指定日期、今天开市且已经开盘、却没有此刻的报价(后台在恢复):写明显示的是哪天,不让人当成今天的
    const { day: today, hm } = clockOf(now);
    if (asked === undefined && today > day && hm >= "09:15" && cachedCalendar(root, today, hm)?.facts.is_today_trading_day === true)
      behind = live === null ? `今天的读数暂时没取到，先显示 ${day} 的收盘读数` : `今天的收盘读数还没出来（${SETTLE_HINT}），先显示 ${day} 的`;
  }
  const day = facts.date;
  // 名单:不晚于这一天的最近一份;这一天之前一份都没有(名单是后来才开始留的)就用最早的一份并写明
  const listed = universeDates(root);
  const uDate = wantUniverse ?? listed.filter((d) => d <= day).at(-1) ?? listed[0] ?? null;
  const index = uDate ? indexFor(root, uDate, table, have) : null;
  if (!index) return unavailable("题材名单还没建好（每个交易日收盘后更新），稍后再试");
  if (index.date > day) notes.push(`成分股用的是 ${index.date} 的名单（${day} 当天的名单没有留存）`);
  const clock = clockOf(now);
  const prior = priorDays(day, dates, cachedCalendar(root, clock.day, clock.hm)?.tradingDates ?? []);
  const before = await Promise.all(prior.map((d) => settledZt(root, d)));
  const bare = facts.live && !facts.ladder;
  facts = withBoards(facts, before.at(-1) ?? null);
  const recent: RecentDays = { dates: [...prior, day], zt: [...before, ztOf(facts)] };
  if (recent.zt.some((z) => z === null)) notes.push("前几个交易日的涨停记录没读全，「近几日涨停」那一栏先空着");
  if (prior.length > 0 && before.at(-1) === null) notes.push(`${prior.at(-1)} 的收盘读数还没有，上个交易日涨停的今天怎么样先不列`);
  if (facts.live) notes.push(`${afterClose(facts) ? "这是收盘时的报价" : "这是此刻的报价"}：炸板按「到过涨停价、现在没封住」算；涨停原因、定稿的连板数要等收盘读数`);
  if (bare) notes.push(before.at(-1) ? "涨停梯队暂时没取到：连板数按上一个交易日的收盘记录推算，首封时刻先空着" : "涨停梯队暂时没取到，上个交易日的收盘记录也没有：连板数先都按 1 板写，首封时刻先空着");
  if (index.em_boards === 0) notes.push(`${index.date} 的名单缺东财的补充板块，有的环节成分股会比平时少`);
  const body = key ? chainBody(index, key, facts, recent, seg) : null;
  if (body?.chain.missing.length) notes.push(`这几个板块在 ${index.date} 的名单里没找到，没算进来：${body.chain.missing.join("、")}`);
  return {
    available: true, reason: null, date: day, live: facts.live, behind, as_of: facts.as_of,
    universe: { date: index.date, source: index.source }, source: SECTOR_CHAIN_SOURCE, days: recent.dates,
    chains: chainBriefs(index, facts), chain: body?.chain ?? null, expanded: body?.expanded ?? null,
    coverage: coverageOf(index, facts), notes,
  };
}

/** 测试用:清掉本进程记着的 */
export function resetSectorChain(): void { tables.clear(); indexes.clear(); dateLists.clear(); fullDays.clear(); ztDays.clear(); loading.clear(); }

registerView({ id: "sector_chain", label: "产业链盘面", run: (ctx, query, signal) => sectorChainView(ctx, query, signal) });
