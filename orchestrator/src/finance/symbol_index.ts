/**
 * 本机标的名单：沪深京 A 股和场内基金的代码、名称，一次交给页面，页面在本机匹配(敲一个字当场出候选，
 * 拼音也在页面上算，见页面的 lib/symbolIndex.ts)。
 *
 * 原来每搜一个没缓存的词都要另起一次取数去问东财联想，一次 1–2 秒，还限同时 4 个；
 * 名单一天才变一次，没必要每敲一个词都问。
 *
 * - A 股名单用全市场扫描每天取的那份(market_scan.ts)；没人扫(只在晚上、周末开着)或那份缺了页时自己取一遍。
 * - 场内基金(ETF、LOF)不在全市场扫描里，这里每天取一遍(新浪，20 来页)。
 * - 顺序：股票在前、基金在后，各按成交额从大到小(没有成交额的按代码)。只用来给同样匹配的候选排先后，不是推荐。
 * - `version` 只跟代码和名称走：页面带着它来问(`?v=`)，没变就只回一句「没变」，不重新下载。
 * - 后台和接口不在一个进程时：后台服务 `finance-symbol-index` 取名单、整理好存成 `symbol-index/index.json`，
 *   接口进程只读这一个小文件(不取数，也不去读几兆的全市场扫描文件)；同一个进程时由页面的请求带着取。
 *
 * 🔴 只有公开的代码和名称，不含任何个人数据(自选、持仓不进这里)。
 * 🔴 港股、美股不在这份名单里，仍由「找股票」联网搜。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { backgroundInSeparateProcess, registerBackgroundService } from "../background_services.ts";
import type { ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { fetchInventory, marketInventory, marketQuotes, marketScanDone } from "./shortline/market_scan.ts";
import { writePrivateJson } from "./shortline/monitor_state.ts";
import { cachedNames } from "./shortline/stock_cache.ts";

type Stock = { symbol: string; name: string; amount?: number };
interface Listed { stocks: Stock[]; at: string | null; total?: number }
/** 三列(换行隔开)：代码、名称；`kinds` 每只一个字符(s 股票、f 场内基金) */
export interface SymbolIndexBody { version: string; as_of: string | null; count: number; codes: string; names: string; kinds: string }

/** 少于这么多只不算一份完整的名单(沪深京 A 股五千多只、场内基金两千来只) */
const MIN_STOCKS = 1000;
const MIN_FUNDS = 300;
/** A 股名单比这还旧、又没人在扫全市场：自己去取一遍 */
export const STOCKS_STALE_MS = 3 * 24 * 3_600_000;
/** 场内基金名单隔这么久取一遍 */
export const FUNDS_STALE_MS = 20 * 3_600_000;
/** 最多隔这么久看一眼名单文件变没变(一天才变一两次，不必每个请求都去看) */
const RECHECK_MS = 60_000;
const dir = (ctx: ServiceContext) => path.join(ctx.dataRoot, "symbol-index");
const stocksFile = (ctx: ServiceContext) => path.join(dir(ctx), "stocks.json");
const fundsFile = (ctx: ServiceContext) => path.join(dir(ctx), "funds.json");
const indexFile = (ctx: ServiceContext) => path.join(dir(ctx), "index.json");

/** 名称的显示写法：全角转半角、去掉源站夹在字中间的空格(「万 科Ａ」→「万科A」) */
export const cleanName = (name: string) => name.normalize("NFKC").replace(/\s+/g, "");

/**
 * 名单 → 交给页面的那一份。`amounts`：股票代码(带前缀) → 成交额，用来排先后；基金用名单里自带的成交额。
 * 纯函数，测试直接调。
 */
export function buildSymbolIndex(stocks: readonly Stock[], funds: readonly Stock[], asOf: string | null = null, amounts: ReadonlyMap<string, number> = new Map()): SymbolIndexBody {
  const seen = new Set<string>();
  const pick = (list: readonly Stock[], kind: "s" | "f", amountOf: (s: Stock) => number) => {
    const out: { code: string; name: string; kind: "s" | "f"; amount: number }[] = [];
    for (const s of list) {
      const m = /^(?:sh|sz|bj)(\d{6})$/.exec(typeof s.symbol === "string" ? s.symbol : "");
      const name = typeof s.name === "string" ? cleanName(s.name) : "";
      if (!m || !name || seen.has(m[1]!)) continue;
      seen.add(m[1]!);
      out.push({ code: m[1]!, name, kind, amount: amountOf(s) });
    }
    return out.sort((a, b) => b.amount - a.amount || (a.code < b.code ? -1 : 1));
  };
  const rows = [
    ...pick(stocks, "s", (s) => amounts.get(s.symbol) ?? -1),
    ...pick(funds, "f", (s) => (typeof s.amount === "number" && Number.isFinite(s.amount) ? s.amount : -1)),
  ];
  // 指纹只看代码和名称(按代码排好再算)：成交额天天变，不该让页面天天重新下载
  const byCode = [...rows].sort((a, b) => (a.code < b.code ? -1 : 1));
  const version = crypto.createHash("sha1").update(byCode.map((x) => `${x.kind}${x.code}\t${x.name}`).join("\n")).digest("hex").slice(0, 16);
  return {
    version, as_of: asOf, count: rows.length,
    codes: rows.map((x) => x.code).join("\n"), names: rows.map((x) => x.name).join("\n"), kinds: rows.map((x) => x.kind).join(""),
  };
}

function readListed(file: string): Listed | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Listed>;
    return Array.isArray(raw.stocks) && typeof raw.at === "string" ? { stocks: raw.stocks, at: raw.at, ...(typeof raw.total === "number" ? { total: raw.total } : {}) } : null;
  } catch { return null; }
}
const when = (l: Listed | null) => (l?.at ? Date.parse(l.at) || 0 : 0);
/** 取全了没有：源站报的总数基本都拿到了(一页 100 只，缺一页就不算；没记总数的当它全) */
const whole = (l: Listed) => typeof l.total !== "number" || l.stocks.length >= l.total * 0.995;

/** A 股名单两份(全市场扫描的那份、这里自己取的那份)里挑一份：先挑取全了的，都全或都不全再挑新的 */
function newestStocks(ctx: ServiceContext): Listed | null {
  const scan = marketInventory(ctx);
  const a: Listed | null = scan.stocks.length >= MIN_STOCKS ? { stocks: scan.stocks, at: scan.inventory_at, ...(scan.expected ? { total: scan.expected } : {}) } : null;
  const own = readListed(stocksFile(ctx));
  const b = own && own.stocks.length >= MIN_STOCKS ? own : null;
  if (!a || !b) return a ?? b;
  if (whole(a) !== whole(b)) return whole(a) ? a : b;
  return when(a) >= when(b) ? a : b;
}

interface Built { stamp: string; checked: number; body: SymbolIndexBody }
const built = new Map<string, Built>();

/** 从名单现算(名单变了才重算)；还没有 A 股名单返回 null。只读内存和已存的文件，不取数 */
function buildCurrent(ctx: ServiceContext, now: number): Built | null {
  const root = ctx.dataRoot;
  const hit = built.get(root);
  if (hit && now - hit.checked >= 0 && now - hit.checked < RECHECK_MS) return hit;
  const stocks = newestStocks(ctx);
  if (!stocks) return null;
  const funds = readListed(fundsFile(ctx));
  const amounts = new Map<string, number>();
  for (const q of marketQuotes(ctx)) if (typeof q.amount === "number") amounts.set(q.symbol, q.amount);
  // 成交额从没有到有也算变了：第一次扫描名单先到、报价后到，等报价到了按成交额重排一次
  const stamp = `${stocks.at}:${stocks.stocks.length}:${funds?.at ?? ""}:${funds?.stocks.length ?? 0}:${amounts.size ? 1 : 0}`;
  if (hit?.stamp === stamp) { hit.checked = now; return hit; }
  const next = { stamp, checked: now, body: buildSymbolIndex(stocks.stocks, funds?.stocks ?? [], stocks.at, amounts) };
  built.set(root, next);
  return next;
}

const published = new Map<string, { mtime: number; checked: number; body: SymbolIndexBody | null }>();
const isBody = (v: Partial<SymbolIndexBody> | null): v is SymbolIndexBody =>
  !!v && typeof v.version === "string" && !!v.version && typeof v.codes === "string" && typeof v.names === "string" && typeof v.kinds === "string" && typeof v.count === "number";

/** 读后台存好的那一份(文件变了才重读)；还没有返回 null */
function readPublished(ctx: ServiceContext, now: number): SymbolIndexBody | null {
  const root = ctx.dataRoot;
  const hit = published.get(root);
  if (hit && now - hit.checked >= 0 && now - hit.checked < RECHECK_MS) return hit.body;
  let mtime = 0;
  try { mtime = fs.statSync(indexFile(ctx)).mtimeMs; } catch { /* 还没有 */ }
  if (hit && hit.mtime === mtime) { hit.checked = now; return hit.body; }
  let body: SymbolIndexBody | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(indexFile(ctx), "utf8")) as Partial<SymbolIndexBody> | null;
    if (isBody(raw)) body = { version: raw.version, as_of: raw.as_of ?? null, count: raw.count, codes: raw.codes, names: raw.names, kinds: raw.kinds };
  } catch { /* 还没有 */ }
  published.set(root, { mtime, checked: now, body });
  return body;
}

/** 现成的那一份；还没有返回 null。后台在别的进程时读它存好的文件，否则从名单现算。都不取数 */
export function currentSymbolIndex(ctx: ServiceContext, now = Date.now(), env: NodeJS.ProcessEnv = process.env): SymbolIndexBody | null {
  return backgroundInSeparateProcess(env) ? readPublished(ctx, now) : buildCurrent(ctx, now)?.body ?? null;
}

const nameTables = new WeakMap<SymbolIndexBody, Map<string, string>>();
/** 代码 → 名称(沪深京 A 股和场内基金),从现成的名单里查,不取数;还没有名单 = 空表 */
export function indexedNames(ctx: ServiceContext, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  const body = currentSymbolIndex(ctx, now, env);
  if (!body) return new Map();
  let table = nameTables.get(body);
  if (!table) {
    const names = body.names.split("\n");
    table = new Map(body.codes.split("\n").map((code, i) => [code, names[i] ?? ""]));
    nameTables.set(body, table);
  }
  return table;
}

/** 只读现成的名字:盘后存的名字表、找股票的全市场名单;都没有 = 空串。不取数 */
export function knownNames(ctx: ServiceContext): (code: string) => string {
  const saved = cachedNames(ctx), index = indexedNames(ctx);
  return (code) => saved[code] || index.get(code) || "";
}

const written = new Map<string, string>();
/** 后台进程：名单整理好存成文件给接口进程读(内容没变不重写)。返回这次写没写 */
export function publishSymbolIndex(ctx: ServiceContext, now = Date.now()): boolean {
  const cur = buildCurrent(ctx, now);
  const root = ctx.dataRoot;
  if (!cur || written.get(root) === cur.stamp) return false;
  writePrivateJson(indexFile(ctx), cur.body);
  written.set(root, cur.stamp);
  return true;
}

/** 取数入口(测试换成假的) */
export const symbolIndexDeps: { fetchInventory: typeof fetchInventory } = { fetchInventory };
const refreshing = new Map<string, Promise<void>>();

/**
 * 把该取的名单取一遍存下来：场内基金过了一天就取；A 股只在手上那份没有、太旧或缺了页时才取。
 * 同一时间只跑一趟；某一份没取成就留着旧的，下一趟再试。
 */
export function refreshSymbolIndex(ctx: ServiceContext, signal: AbortSignal, now = Date.now()): Promise<void> {
  const root = ctx.dataRoot;
  const running = refreshing.get(root);
  if (running) return running;
  const task = (async () => {
    const save = (file: string, stocks: Stock[], total?: number) => writePrivateJson(file, { stocks, at: new Date(now).toISOString(), ...(total ? { total } : {}) } satisfies Listed);
    const have = newestStocks(ctx);
    if (!have || !whole(have) || now - when(have) > STOCKS_STALE_MS) {
      try {
        const inv = await symbolIndexDeps.fetchInventory(ctx, signal);
        // 这次取到的也缺页、还不如手上那份多：不存
        if (inv.stocks.length >= MIN_STOCKS && (!have || whole(have) || inv.stocks.length > have.stocks.length)) save(stocksFile(ctx), inv.stocks, inv.total);
      } catch { /* 留着旧的，下一趟再试 */ }
    }
    if (now - when(readListed(fundsFile(ctx))) > FUNDS_STALE_MS) {
      try {
        const etf = await symbolIndexDeps.fetchInventory(ctx, signal, undefined, "etf_hq_fund");
        // LOF 没取到不耽误 ETF
        const lof = await symbolIndexDeps.fetchInventory(ctx, signal, undefined, "lof_hq_fund").catch(() => ({ stocks: [] as Stock[] }));
        if (etf.stocks.length >= MIN_FUNDS) save(fundsFile(ctx), [...etf.stocks, ...lof.stocks]);
      } catch { /* 留着旧的，下一趟再试 */ }
    }
    built.delete(root);
  })().finally(() => { refreshing.delete(root); });
  refreshing.set(root, task);
  return task;
}

/** 接口和后台同一个进程时，页面请求带着取数：两次之间至少隔这么久 */
const SELF_REFRESH_MS = 10 * 60_000;
const selfRefreshed = new Map<string, number>();
const stale = (ctx: ServiceContext, have: SymbolIndexBody | null, now: number) =>
  !have || now - (Date.parse(have.as_of ?? "") || 0) > STOCKS_STALE_MS || now - when(readListed(fundsFile(ctx))) > FUNDS_STALE_MS;

/**
 * 页面来取。带着 `v` 且名单没变：只回 `{ version, unchanged: true }`。
 * 一份名单都没有时：后台在别的进程里就回空名单(页面照旧联网搜、过会儿再来)；同一个进程里就等这一趟取完。
 */
export async function symbolIndexView(ctx: ServiceContext, query: Record<string, string> = {}, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<SymbolIndexBody | { version: string; unchanged: true }> {
  let have = currentSymbolIndex(ctx, now, env);
  if (!backgroundInSeparateProcess(env)) {
    const root = ctx.dataRoot;
    if (now - (selfRefreshed.get(root) ?? 0) > SELF_REFRESH_MS && stale(ctx, have, now)) {
      selfRefreshed.set(root, now);
      // 不跟着这一次页面请求取消：先来的人关了页面，名单照样取完
      const task = refreshSymbolIndex(ctx, AbortSignal.timeout(180_000), now);
      if (have) void task; else { await task; have = currentSymbolIndex(ctx, now, env); }
    }
  }
  if (!have) return { version: "", as_of: null, count: 0, codes: "", names: "", kinds: "" };
  return query.v && query.v === have.version ? { version: have.version, unchanged: true } : have;
}

/** 测试用 */
export function resetSymbolIndex(): void { built.clear(); published.clear(); written.clear(); refreshing.clear(); selfRefreshed.clear(); }

registerView({ id: "symbol_index", label: "本机标的名单", run: (ctx, query) => symbolIndexView(ctx, query) });

/** 后台每隔这么久看一眼名单要不要重取、存好的那一份要不要换 */
const SERVICE_EVERY_MS = 30 * 60_000;
registerBackgroundService("finance-symbol-index", (ctx) => {
  const controller = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    try {
      // 第一次启动:全市场扫描正在取同一份 A 股名单,等它取完直接用,不再从头取五十多页
      await marketScanDone(ctx);
      if (closed) return;
      await refreshSymbolIndex(ctx, AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]));
      if (!closed) publishSymbolIndex(ctx);
    } catch { /* 下一趟再试 */ }
    if (!closed) { timer = setTimeout(() => void loop(), SERVICE_EVERY_MS); timer.unref(); }
  };
  // 起来先等一会儿，让盯盘常备先起
  timer = setTimeout(() => void loop(), 45_000); timer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); };
}, { workerOnly: true });
