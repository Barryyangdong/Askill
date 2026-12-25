/**
 * 本机标的名单：沪深京 A 股和场内基金的代码、名称放在浏览器里，敲一个字就在本机匹配，不等网络。
 *
 * 名单由 `symbol_index` 视图给（后端 finance/symbol_index.ts：全市场扫描的名单 + 场内基金名单，按成交额从大到小排）；
 * 拼音在本机按字算（lib/pinyin.ts）。能这样找：
 *   - 代码：600519、6005、sh600519、600519.SH；北交所换代码以前的老代码（831832）也找得到现在的那只
 *   - 名称：茅台、贵州茅台、st田野
 *   - 拼音：首字母 gzmt、全拼 guizhoumaotai、混着输 gzmaotai、只拼到一半 guizh
 *   - 输错了也尽量找到：同音字（贵洲茅台）、漏字（贵茅）、错一个字或字母（贵州茅苔 / gzmy）
 *
 * 🔴 排序只看对得多准：完全一致 > 开头一致 > 中间出现 > 同音 > 漏字 > 错一个字；同一档里自己的自选、最近看过的在前，
 *    再按名单顺序（股票在前、基金在后，各按成交额）。场内基金的名称不算「开头一致」这一档：基金都叫「银行ETF××」
 *    「证券ETF××」，主题词永远在开头，股票却是「××银行」；不这样搜「银行」「证券」「黄金」出来的是一排 ETF、看不到股票。
 *    不是推荐，也不代表任何判断。
 * 🔴 港股、美股不在名单里，由联网搜索补（lib/useSymbolSuggest.ts）；搜到过的会记在本机，下次当场出。
 */
import { currentCode, type MarketCode } from "./marketSymbol.ts";
import { foldText, initialsOf, matchPinyin, unitsOf, type Spell, type Unit } from "./pinyin.ts";
import type { SymbolMatch } from "./symbolSearch.ts";

/** 本机名单最多给几个；联网补充后一共最多几个 */
export const LOCAL_LIMIT = 8;
export const TOTAL_LIMIT = 12;

/** 场内基金在名单里的种类写法 */
export const FUND_KIND = "场内基金";

/** 名单里的一行 */
export interface IndexRow {
  symbol: string; name: string; market: MarketCode; kind: string; board: string;
  /** 比对用的名称（去空格、去 *、小写）和代码（小写） */
  key: string; code: string;
  /** 名称逐字的拼法 */
  units: Unit[];
  /** 首字母（主读音，小写）：漏字、错字容忍用 */
  initials: string;
}
export interface SymbolIndex { version: string; rows: IndexRow[]; spell: Spell }

// 🔴 号段逐段写全，不能只看首位：5 开头是沪市基金、900 是沪 B 股、9 开头只有 92 是北交所（同 orchestrator 的 deep_target.ts）
const BOARDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^68[89]\d{3}$/, "科创板"],
  [/^6\d{5}$/, "沪A"],
  [/^30\d{4}$/, "创业板"],
  [/^00\d{4}$/, "深A"],
  [/^(?:[48]\d|92)\d{4}$/, "京A"],
];
/** A 股股票代码 → 板块（和「找标的」工具给的写法一致）；不是 A 股股票的号段返回空串 */
export function boardOf(code: string): string {
  return BOARDS.find(([re]) => re.test(code))?.[1] ?? "";
}

function rowOf(m: SymbolMatch, spell: Spell): IndexRow {
  const units = unitsOf(m.name, spell);
  return { symbol: m.symbol, name: m.name, market: m.market, kind: m.kind, board: m.board, key: foldText(m.name), code: m.symbol.toLowerCase(), units, initials: initialsOf(units).toLowerCase() };
}

/**
 * 把视图的返回整理成名单；形状不对返回 null（当作没取到，照旧联网搜）。
 * 视图给三列：`codes`、`names`（都用换行隔开）、`kinds`（每行一个字符：s 股票、f 场内基金）。
 */
export function buildIndex(payload: unknown, spell: Spell): SymbolIndex | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { version?: unknown; codes?: unknown; names?: unknown; kinds?: unknown };
  if (typeof p.version !== "string" || !p.version || typeof p.codes !== "string" || typeof p.names !== "string" || typeof p.kinds !== "string") return null;
  const codes = p.codes.split("\n"), names = p.names.split("\n"), kinds = p.kinds;
  if (codes.length !== names.length || codes.length !== kinds.length) return null;
  const rows: IndexRow[] = [];
  const seen = new Set<string>();
  codes.forEach((symbol, i) => {
    const name = names[i]!;
    if (!/^\d{6}$/.test(symbol) || !name || seen.has(symbol)) return;
    const fund = kinds[i] === "f";
    const board = fund ? "基金" : boardOf(symbol);
    if (!board) return;
    seen.add(symbol);
    rows.push(rowOf({ symbol, name, market: "CN", kind: fund ? FUND_KIND : "股票", board, pinyin: "" }, spell));
  });
  return rows.length ? { version: p.version, rows, spell } : null;
}

/** 名单后面接上联网搜到过的（港股、美股、名单里还没有的）；名单里已有的代码不重复加 */
export function withExtras(index: SymbolIndex, extras: readonly SymbolMatch[]): SymbolIndex {
  const seen = new Set(index.rows.map((r) => r.symbol));
  const more = extras.filter((m) => m.symbol && m.name && !seen.has(m.symbol) && seen.add(m.symbol)).map((m) => rowOf(m, index.spell));
  return more.length ? { ...index, rows: [...index.rows, ...more] } : index;
}

/** 完全一致 / 开头一致 / 中间出现 */
const grade = (text: string, q: string, exact: number, head: number, inside: number) =>
  text === q ? exact : text.startsWith(q) ? head : text.includes(q) ? inside : 0;

/** q 的字符是不是按顺序都在 text 里（中间可以隔着别的字） */
function inOrder(text: string, q: string): boolean {
  let i = 0;
  for (const ch of text) { if (ch === q[i]) i += 1; if (i === q.length) return true; }
  return false;
}

/** 只差一处：改一个、多一个、少一个，或相邻两个写反了 */
export function oneOff(a: string, b: string): boolean {
  if (a === b) return false;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i += 1;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const HAN = /[\u4e00-\u9fff]/;

/** 对得准的那几档：代码、名称字面、拼音（首字母 / 全拼 / 混输）。0 = 没对上 */
function exactScore(row: IndexRow, q: string, digits: string | null, typed: boolean): number {
  // 场内基金的名称不分开头和中间（见文件头）：代码照常分
  const fund = row.kind === FUND_KIND;
  let best = Math.max(grade(row.key, q, 100, fund ? 60 : 85, 60), digits !== null ? grade(row.code, digits, 100, 80, 50) : grade(row.code, q, 100, 80, 50));
  if (best < 95 && typed) {
    const hit = matchPinyin(row.units, q);
    if (hit) best = Math.max(best, (hit.end - hit.start === row.units.length ? 95 : hit.start > 0 || fund ? 45 : 75) - (hit.alt ? 3 : 0));
  }
  return best;
}

/** 输错了的那几档：同音字、漏字、错一个。只在对得准的不够时才算 */
function looseScore(row: IndexRow, q: string, han: boolean, letters: boolean, spell: Spell): number {
  if (han) {
    const hit = matchPinyin(row.units, q, spell);
    if (hit) return hit.end - hit.start === row.units.length ? 58 : hit.start > 0 || row.kind === FUND_KIND ? 38 : 55;
    if (q.length >= 2 && inOrder(row.key, q)) return 30;
    if (q.length >= 3 && oneOff(row.key, q)) return 20;
    return 0;
  }
  if (!letters) return 0;
  if (q.length >= 3 && inOrder(row.initials, q)) return 30;
  if (q.length >= 4 && oneOff(row.initials, q)) return 20;
  return 0;
}

export interface SuggestOptions {
  limit?: number;
  /** 同一档里排在前面的代码（自己的自选、最近看过的） */
  prefer?: ReadonlySet<string>;
  /** 只要这几个市场的 */
  markets?: readonly MarketCode[];
}

export interface LocalResult {
  matches: SymbolMatch[];
  /** 这些是不是「输错了也尽量找」找出来的（同音、漏字、错一个）：没有对得准的才会有 */
  loose: boolean;
  /** 排最前的那个是不是整名对上的：名称一字不差、代码完整、或整个名称的拼音（首字母、全拼、混输都算） */
  whole: boolean;
}

/**
 * 在本机名单里找，返回最多 `limit` 个、已经排好。
 * 先找对得准的；一个都没有时才按「输错了」再找一遍（不拿猜的去掺对的）。
 */
export function searchLocal(index: SymbolIndex, query: string, opts: SuggestOptions = {}): LocalResult {
  const { limit = LOCAL_LIMIT, prefer, markets } = opts;
  const q = foldText(query);
  if (!q) return { matches: [], loose: false, whole: false };
  const code = /^(?:sh|sz|bj)?(\d{1,6})(?:\.(?:sh|sz|bj))?$/.exec(q);
  const digits = code ? currentCode(code[1]!) : null;
  const han = HAN.test(q);
  const letters = /^[a-z0-9]+$/.test(q) && digits === null;
  // 纯数字只按代码和名称里的数字找；其余只要有字母就按拼音试
  const typed = digits === null && /[a-z]/.test(q);
  type Hit = { row: IndexRow; score: number; at: number };
  let hits: Hit[] = [];
  const rows = markets?.length ? index.rows.filter((row) => markets.includes(row.market)) : index.rows;
  rows.forEach((row, at) => {
    const score = exactScore(row, q, digits, typed);
    if (score) hits.push({ row, score, at });
  });
  const loose = !hits.length && digits === null;
  if (loose) {
    rows.forEach((row, at) => {
      const score = looseScore(row, q, han, letters, index.spell);
      if (score) hits.push({ row, score, at });
    });
  }
  const liked = (h: Hit) => (prefer?.has(h.row.symbol) ? 1 : 0);
  hits.sort((a, b) => b.score - a.score || liked(b) - liked(a) || a.at - b.at);
  hits = hits.slice(0, limit);
  return {
    loose: loose && hits.length > 0,
    // 整名拼音是 95，按非主读音对上的少 3 分
    whole: !loose && hits.length > 0 && hits[0]!.score >= 92,
    matches: hits.map(({ row }) => ({ symbol: row.symbol, name: row.name, market: row.market, kind: row.kind, board: row.board, pinyin: row.initials.toUpperCase() })),
  };
}

/** 同上，只要候选 */
export const suggestLocal = (index: SymbolIndex, query: string, opts: SuggestOptions = {}): SymbolMatch[] => searchLocal(index, query, opts).matches;

/**
 * 合并本机和联网的结果，一共不超过 `total` 个；`markets` 给了就只留这几个市场的。`remote` 传 null = 联网那一路还没回话。
 * - 本机对得准的在前，联网结果里本机没摆出来的接在后面；已经摆出来的不挪位置，回车选中的不会中途变。
 * - 本机只有「猜的」（同音、漏字、错一个）时：先摆猜的，不等联网；联网搜到了（多半是港股、美股，名单里没有的）
 *   就把搜到的排到前面、猜的接在后面 —— 搜到的是对上了的，猜的只是相近。联网没结果时猜的原样不动。
 */
export function mergeMatches(local: LocalResult, remote: SymbolMatch[] | null, markets?: readonly MarketCode[], total = TOTAL_LIMIT): SymbolMatch[] {
  const keep = (m: SymbolMatch) => !markets?.length || markets.includes(m.market);
  const mine = local.matches.filter(keep), online = (remote ?? []).filter(keep);
  const out: SymbolMatch[] = [];
  const seen = new Set<string>();
  for (const m of local.loose ? [...online, ...mine] : [...mine, ...online]) {
    if (out.length >= total) break;
    if (seen.has(m.symbol)) continue;
    seen.add(m.symbol);
    out.push(m);
  }
  return out;
}

/**
 * 这个词还要不要联网：本机没找够、或只找到相近的，才去补。
 * - 名单还没取到（`local` 为 null）：要，和原来一样全靠联网；
 * - 本机找满了：不要；
 * - 整名对上了（贵州茅台、600519、gzmt、guizhoumaotai）：不要 —— 要找的就是这一只，
 *   输完一个词就再问一次是白问。同名的港股因此不会跟着出来，要找它输港股代码；
 * - 只要 A 股（多空辩论这类）、本机已经有对得准的：不要 —— A 股和场内基金名单是全的。
 */
export function needsRemote(local: LocalResult | null, markets?: readonly MarketCode[], limit = LOCAL_LIMIT): boolean {
  if (!local) return true;
  if (local.loose || !local.matches.length) return true;
  if (local.whole || local.matches.length >= limit) return false;
  return !(markets?.length && markets.every((m) => m === "CN"));
}

/** 联网那一路的一次回话：是哪个词的、搜到什么、没搜成的原因 */
export interface RemoteReply { key: string; matches: SymbolMatch[]; error: string }
export interface Suggest {
  /** 当前输入的候选（本机的在前，联网补的在后）；输入一变立刻跟着变，不会留着上一个词的 */
  matches: SymbolMatch[];
  /** 联网那一路要问、还没回话 */
  pending: boolean;
  /** 联网那一路没搜成的原因（有候选时不必显示） */
  error: string;
}

/**
 * 这一刻该摆哪些候选。`key` 是当前输入（searchKey 过的），`ask` 是这个词要不要联网。
 * 🔴 联网的回话只认当前这个词的：改了词、新词还没搜回来时，上一个词的结果一个都不摆 ——
 *    否则这时按回车会选中（自选页还会直接存进）上一个词的结果。
 */
export function composeSuggest(local: LocalResult | null, remote: RemoteReply | null, key: string, ask: boolean, markets?: readonly MarketCode[]): Suggest {
  const live = ask && remote?.key === key ? remote : null;
  return {
    matches: mergeMatches(local ?? { matches: [], loose: false, whole: false }, ask ? live?.matches ?? null : [], markets),
    pending: ask && !live,
    error: live?.error ?? "",
  };
}
