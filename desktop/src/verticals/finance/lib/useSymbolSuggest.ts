/**
 * 全站共用的找股票联想：搜索框（SymbolSearch）、命令面板（CommandPalette）、游资「拿一只票来问」、首次辩论核对股票都用这一个。
 *
 * 1. 本机名单（lib/symbolIndex.ts：沪深京 A 股 + 场内基金）敲一个字当场出候选，不发请求、不等网络；
 * 2. 本机没找够（少于 8 个）才联网（「找标的」工具，一次约 1–2 秒），补港股、美股和名单里还没有的；
 *    已经摆出来的不挪位置。联网搜到过的港股、美股记在本机，下次当场出；
 * 3. 名单还没取到（第一次打开的头一两秒、服务端名单还在准备）时候选全部来自联网，和原来一样。
 *
 * 名单：打开页面后空闲时取一次、记在浏览器里（IndexedDB），之后带着版本问，没变就不重新下载。
 * 拼音表（lib/pinyinTable.ts）是单独的一块，和名单一起按需取。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { backend, callBackend } from "./backend.ts";
import type { MarketCode } from "./marketSymbol.ts";
import { makeSpell, type Spell } from "./pinyin.ts";
import { hydrateLastSeen, remembered } from "./query/lastSeen.ts";
import { loadRecents } from "./recents.ts";
import {
  buildIndex, composeSuggest, mergeMatches, needsRemote, searchLocal, withExtras,
  type LocalResult, type RemoteReply, type Suggest, type SymbolIndex,
} from "./symbolIndex.ts";
import { parseSearch, QUERY_MAX_LEN, searchKey, type SearchReply, type SymbolMatch } from "./symbolSearch.ts";
import { loadWatch } from "./watchlist.ts";

/** 停手这么久才联网（本机结果不等它） */
export const REMOTE_DEBOUNCE_MS = 250;
/** 联网结果记十分钟：同一个词来回改不必每次再等 */
const REMOTE_CACHE_MS = 10 * 60_000;
const REMOTE_CACHE_MAX = 200;
/** 名单一天变一次（新股上市、改名）：隔这么久带着版本问一次有没有变 */
export const RECHECK_MS = 4 * 3_600_000;
/** 没取到（服务端名单还在准备、网络断了）隔这么久再试 */
const RETRY_MS = 30_000;
/** 联网搜到过的港股、美股最多记这么多个（先记的先丢） */
export const EXTRAS_MAX = 300;
export const SEARCH_FAILED = "名称搜索暂不可用，请稍后重试，或输入完整代码";

interface Kept { version: string; codes: string; names: string; kinds: string }
interface KeptExtras { list: SymbolMatch[] }
// 记在浏览器里的两份（lib/query/lastSeen.ts）
const keptIndex = () => remembered<Kept>(["symbol-index", 2]);
const keptExtras = () => remembered<KeptExtras>(["symbol-extras", 1]);

/** 名单本身、接上「联网搜到过的」之后的那一份（页面用后一份） */
let base: SymbolIndex | null = null;
let current: SymbolIndex | null = null;
let extras: SymbolMatch[] = [];
let restored = false;
let nextCheck = 0;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };

function adopt(index: SymbolIndex | null = base) {
  base = index;
  current = index ? withExtras(index, extras) : null;
  for (const fn of subs) fn();
}

let spelling: Promise<Spell> | null = null;
/** 拼音表按需取（约 28KB，只取一次）；没取成下次再试 */
function loadSpell(): Promise<Spell> {
  spelling ??= import("./pinyinTable.ts").then((t) => makeSpell(t.PINYIN_SYLLABLES, t.PINYIN_CODES)).catch((e: unknown) => { spelling = null; throw e; });
  return spelling;
}

const isMatch = (m: unknown): m is SymbolMatch => {
  const x = m as Partial<SymbolMatch> | null;
  return !!x && typeof x.symbol === "string" && typeof x.name === "string" && (x.market === "CN" || x.market === "HK" || x.market === "US") && typeof x.kind === "string" && typeof x.board === "string";
};

const indexPath = (version: string) => `/view/symbol_index${version ? `?${new URLSearchParams({ v: version })}` : ""}`;

/**
 * 取本机名单：先用浏览器记住的那份（当场能用），再按间隔带着版本问服务端有没有变。
 * 可以随便调，到点才真的去问；同一时间只有一趟。取不到不抛，过一会儿再试。
 */
export function loadSymbolIndex(now = Date.now()): Promise<void> {
  if (loading) return loading;
  if (restored && now < nextCheck) return Promise.resolve();
  loading = (async () => {
    const spell = await loadSpell();
    if (!restored) {
      await hydrateLastSeen();
      restored = true;
      const saved = keptExtras().initial().initialData();
      if (Array.isArray(saved?.list)) extras = saved.list.filter(isMatch).slice(0, EXTRAS_MAX);
      const index = buildIndex(keptIndex().initial().initialData(), spell);
      if (index) adopt(index);
    }
    const got = await callBackend<Partial<Kept> & { unchanged?: boolean }>(indexPath(base?.version ?? ""));
    nextCheck = now + RECHECK_MS;
    if (got?.unchanged === true && got.version === base?.version) return;
    const index = buildIndex(got, spell);
    // 服务端名单还在准备（回的是空名单）：过一会儿再问，这期间照旧联网搜
    if (!index) { nextCheck = now + RETRY_MS; return; }
    adopt(index);
    keptIndex().save({ version: index.version, codes: got.codes!, names: got.names!, kinds: got.kinds! });
  })().catch(() => { nextCheck = now + RETRY_MS; }).finally(() => { loading = null; });
  return loading;
}

/** 联网搜到的里面，名单里没有的（港股、美股、还没进名单的新代码）记下来，下次当场出 */
function rememberExtras(found: readonly SymbolMatch[]): void {
  if (!base) return;
  const known = new Set(base.rows.map((r) => r.symbol));
  const fresh = found.filter((m) => m.symbol && m.name && !known.has(m.symbol));
  if (!fresh.length) return;
  const ids = new Set(fresh.map((m) => m.symbol));
  const next = [...fresh, ...extras.filter((m) => !ids.has(m.symbol))].slice(0, EXTRAS_MAX);
  if (next.length === extras.length && next.every((m, i) => m.symbol === extras[i]!.symbol)) return;
  extras = next;
  adopt();
  keptExtras().save({ list: extras });
}

/** `wanted` = 这里用得上了（搜索面板打开、点进了搜索框）才去取；已经取好的随时能用 */
export function useSymbolIndex(wanted = true): SymbolIndex | null {
  useEffect(() => { if (wanted) void loadSymbolIndex(); }, [wanted]);
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** 同一档里排前面的：自己的自选、最近看过的股票 */
function preferred(): Set<string> {
  const out = new Set(loadWatch());
  for (const r of loadRecents()) if (r.kind === "stock") out.add(r.id);
  return out;
}

const remoteCache = new Map<string, { at: number; matches: SymbolMatch[] }>();
const cached = (key: string): SymbolMatch[] | null => {
  const hit = remoteCache.get(key);
  return hit && Date.now() - hit.at < REMOTE_CACHE_MS ? hit.matches : null;
};

/** 联网搜一次：搜成的记十分钟，搜到的港股、美股记进本机名单 */
async function askRemote(q: string, key: string, signal?: AbortSignal): Promise<SearchReply> {
  const reply = parseSearch(await backend.runTool<unknown>("search", { query: q }, signal));
  if (!reply.ok) return reply;
  if (remoteCache.size >= REMOTE_CACHE_MAX) remoteCache.delete(remoteCache.keys().next().value!);
  remoteCache.set(key, { at: Date.now(), matches: reply.matches });
  rememberExtras(reply.matches);
  return reply;
}

export type { Suggest } from "./symbolIndex.ts";

/**
 * `warm`：还没敲字、但看得出要搜了（点进了搜索框）就先把名单取上；不给就是组件一出现就取（搜索面板打开才出现）。
 * 一直摆在页面上的搜索框给它：没点进去就不必取。
 */
export function useSymbolSuggest(text: string, opts: { markets?: readonly MarketCode[]; enabled?: boolean; warm?: boolean } = {}): Suggest {
  const { markets, enabled = true, warm = true } = opts;
  const q = text.trim();
  const key = searchKey(q);
  const on = enabled && !!q && [...q].length <= QUERY_MAX_LEN;
  const index = useSymbolIndex(warm || on);
  const marketKey = (markets ?? []).join(",");
  const [remote, setRemote] = useState<RemoteReply | null>(null);

  const local = useMemo(
    () => (on && index ? searchLocal(index, q, { markets, prefer: preferred() }) : null),
    // markets 用拼接后的字符串比较，页面每次渲染传新数组也不重算；q 与 key 一一对应（只差大小写和首尾空格）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [on, index, key, marketKey],
  );
  const ask = on && needsRemote(local, markets);

  useEffect(() => {
    if (!ask) return;
    const hit = cached(key);
    if (hit) { setRemote({ key, matches: hit, error: "" }); return; }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      askRemote(q, key, ctl.signal)
        .then((r) => { if (!ctl.signal.aborted) setRemote(r.ok ? { key, matches: r.matches, error: "" } : { key, matches: [], error: r.error }); })
        .catch(() => { if (!ctl.signal.aborted) setRemote({ key, matches: [], error: SEARCH_FAILED }); });
    }, REMOTE_DEBOUNCE_MS);
    return () => { ctl.abort(); clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, key]);

  return useMemo(
    () => (on ? composeSuggest(local, remote, key, ask, markets) : { matches: [], pending: false, error: "" }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [on, local, remote, key, ask, marketKey],
  );
}

/** 名单最多等这么久（一次性查找用）：过了就直接联网 */
const ONCE_WAIT_MS = 1_500;

/**
 * 不在组件里的一次性查找（提交时核对输入的是哪一只）：名单里对得准的当场回；没找够才联网。
 * 相近的（同音、漏字、错一个）不算数 —— 核对用，不替用户猜。
 */
export async function suggestOnce(text: string, opts: { markets?: readonly MarketCode[]; signal?: AbortSignal } = {}): Promise<SearchReply> {
  const q = text.trim();
  if (!current) await Promise.race([loadSymbolIndex(), new Promise<void>((r) => setTimeout(r, ONCE_WAIT_MS))]);
  if (opts.signal?.aborted) throw new DOMException("已取消", "AbortError");
  const found = current && q && [...q].length <= QUERY_MAX_LEN ? searchLocal(current, q, { markets: opts.markets, prefer: preferred() }) : null;
  const local: LocalResult = found && !found.loose ? found : { matches: [], loose: false, whole: false };
  if (found && !needsRemote(found, opts.markets)) return { ok: true, matches: local.matches };
  const key = searchKey(q);
  const hit = cached(key);
  if (hit) return { ok: true, matches: mergeMatches(local, hit, opts.markets) };
  let reply: SearchReply;
  try { reply = await askRemote(q, key, opts.signal); }
  catch (e) { if (opts.signal?.aborted || !local.matches.length) throw e; return { ok: true, matches: local.matches }; }
  if (!reply.ok) return local.matches.length ? { ok: true, matches: local.matches } : reply;
  return { ok: true, matches: mergeMatches(local, reply.matches, opts.markets) };
}

/** 测试用：回到刚打开页面的样子 */
export function resetSymbolSuggest(): void {
  base = null; current = null; extras = []; restored = false; nextCheck = 0; loading = null;
  remoteCache.clear();
}
