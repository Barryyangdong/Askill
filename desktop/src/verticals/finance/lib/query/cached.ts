/**
 * 复盘类公开读数的查询定义：内存缓存、去重、取消都交给 TanStack Query，这里只补三样它没有的：
 *
 * 1. **按数据定新鲜期**：`ttl(value)` 看回来的内容决定多久内不重取（盘中 30/60 秒、收盘 5/30 分钟、归档 7 天）；
 *    返回 0 = 这份内容不算数（错日、缺块），下次进来照常重取。
 * 2. **按交易时段隔开**：非归档的读数把「北京时间的交易阶段」放进 queryKey——
 *    09:15 / 09:30 / 11:30 / 13:00 / 15:00 一过就是新 key，不拿上一阶段的数顶着。
 * 3. **本机快照**：可选地把投影后的公开读数存进 sessionStorage（同标签页刷新后直接用），
 *    确认过的收盘归档存进 localStorage（跨标签复用）。键名沿用旧版 `askill:market:v2:<namespace>:`，旧快照照常读。
 *
 * 只放公开行情读数；个人成交、持仓、金额一律不进这里（也不进本机快照）。
 */
import { hashKey, type QueryClient, type QueryFilters, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";

/** 交给 useQuery / fetchQuery 的选项（queryKey 一定有） */
export type CachedQueryOptions<T> = UseQueryOptions<T, Error, T, QueryKey> & { queryKey: QueryKey };
import type { Envelope, FetchReply, FetchResult } from "../backend.ts";
import { queryClient as defaultClient } from "./client.ts";
import { remembered } from "./lastSeen.ts";
import { pollEvery } from "./pollRules.ts";

const hour = 3_600_000;
const dayMs = 24 * hour;
const sessionStarts = [555, 570, 690, 780, 900];

/** 北京时间的「日 × 交易阶段」编号：同一天里每过一个阶段边界加一 */

/** 北京时间今天之前的日子：收盘读数不随交易阶段变，queryKey 不必按阶段隔开 */
export function pastDay(day: string | null | undefined): boolean {
  return !!day && day < new Date(Date.now() + 8 * hour).toISOString().slice(0, 10);
}
export function marketPeriod(now: number) {
  const local = now + 8 * hour;
  const minutes = Math.floor((local % dayMs) / 60_000);
  return Math.floor(local / dayMs) * 10 + sessionStarts.filter(start => minutes >= start).length;
}

/**
 * 本机服务的定稿标记（后端 review_archive.ts 的 ARCHIVE_FINAL）：这份是那天收盘定稿、齐了、进了复盘数据仓的结果，以后不会再变。
 * 带它的内容一律按定稿对待（FINAL_TTL、跨交易阶段），页面不再各自猜「齐不齐」——前后端口径一致。
 */
export function isFinal(value: unknown): boolean {
  return !!value && typeof value === "object" && (value as { archive_final?: unknown }).archive_final === true;
}
export const FINAL_TTL = 7 * dayMs;

/**
 * 本机服务的「先回旧、后台补」标记(后端 snapshot.ts servingStale):这份是过了有效期的上一份,先拿来顶上,
 * 本机服务正在后台补新的。页面照常摆出来(带着它当初的时刻),但不当新鲜内容:不进本机快照、不记住,
 * 几秒后再取一次(3 / 6 / 12 / 30 秒退避,补好了就停)。
 */
export function serverStale(value: unknown): boolean {
  return !!value && typeof value === "object" && (value as { stale?: unknown }).stale === true;
}
/** 取数回包标了「已过期、后台在补」时，把这个标记带到整理出来的内容上（整理时只取了信封里的几样，标记会丢，旧的就被当成新的） */
export function keepStale<T extends object>(reply: { stale?: boolean }, value: T): T {
  return reply.stale ? Object.assign(Array.isArray(value) ? [...value] : { ...value }, { stale: true }) as T : value;
}
/** 整理结果不能就是信封本身：那样再整理一遍时标记又丢了 */
type Shaped<T> = T extends Envelope | FetchResult ? never : T;
/** 读 backend.fetch 的回包：交给 shape 整理，「已过期」的标记自动带到结果上。取数接口的内容只有这一个（和下面按项的）入口 */
export function readReply<T>(reply: FetchReply, shape: (reply: FetchResult) => Shaped<T>): T {
  const value = shape(reply as FetchResult) as T;
  return value !== null && typeof value === "object" ? keepStale(reply, value) : value;
}
/** 同上，结果是「代码 → 一项」的表：标记带到每一项上，不往表里塞多余的键 */
export function readReplyEach<T extends object>(reply: FetchReply, shape: (reply: FetchResult) => Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(shape(reply as FetchResult)).map(([k, v]) => [k, keepStale(reply, v)]));
}
export const STALE_RETRY_MS = [3_000, 6_000, 12_000, 30_000] as const;
/** 个股的分时、日 K、档案：点开就等着看，先回的多半是几分钟前的，第一次问得早一点 */
export const STALE_QUICK_MS = [1_500, 3_000, 6_000, 12_000] as const;
/** 连着拿到几次「已过期」(按 queryHash):决定下一次隔多久再取 */
const staleStreak = new Map<string, number>();
/** 记下这次拿到的是不是「已过期」的那份(决定下一次隔多久)。不经 cachedQuery 的查询在自己的查询函数里调 */
export function noteStale(hash: string, value: unknown): boolean {
  const stale = serverStale(value);
  if (stale) staleStreak.set(hash, (staleStreak.get(hash) ?? 0) + 1); else staleStreak.delete(hash);
  if (staleStreak.size > 500) staleStreak.delete(staleStreak.keys().next().value!);
  return stale;
}
/** 这个查询要不要因为「已过期、后台在补」再取一次;返回间隔或 false。自己另设 refetchInterval 的查询拿它合进去 */
export function staleRefetch(query: { queryHash: string; state: { data: unknown } }, steps: readonly number[] = STALE_RETRY_MS): number | false {
  if (!serverStale(query.state.data)) return false;
  const n = staleStreak.get(query.queryHash) ?? 1;
  return steps[Math.min(n, steps.length) - 1]!;
}
/** 平常的间隔和「本机服务先回旧、后台在补」的再取合起来，取近的那个 */
export function staleOr(own: number | false, retry: number | false): number | false {
  return own === false ? retry : retry === false ? own : Math.min(own, retry);
}


/** 已收盘的历史日 30 分钟，当天或没收稳的 1 分钟 */
export function reviewTtl(date: string | null | undefined, settled = true) {
  const today = new Date(Date.now() + 8 * hour).toISOString().slice(0, 10);
  return settled && date && date < today ? 30 * 60_000 : 60_000;
}

// ---------------------------------------------------------------- 强制重取

/**
 * 「刷新」= 让后端也不用它的缓存（请求带 refresh=1）。哪些查询这一轮要强制，记在这里，
 * 查询函数开头用 `takeRefresh(queryKey)` 取走。取代以前一路往下传的 refreshNonce。
 */
const forced = new Set<string>();

export function takeRefresh(queryKey: QueryKey): boolean {
  return forced.delete(hashKey(queryKey));
}

function settleForced(hash: string, promise: Promise<unknown>) {
  // 查询函数没跑（复用了正在进行的那次请求）时，标记在这次结束后清掉，不留给以后
  void promise.then(() => forced.delete(hash), () => forced.delete(hash));
}

/**
 * 强制重取一个查询（带 refresh=1），返回新结果。已有内容时正在进行的那次请求作废重发；
 * 还没有任何内容（首取进行中）时并进那次请求——它本来就是刚从后端取的。
 */
export function forceFetch<T>(client: QueryClient, options: { queryKey: QueryKey }): Promise<T> {
  const defaulted = client.defaultQueryOptions(options as Parameters<QueryClient["defaultQueryOptions"]>[0]);
  if (defaulted.retry === undefined) defaulted.retry = false;
  const query = client.getQueryCache().build(client, defaulted);
  forced.add(query.queryHash);
  const promise = query.fetch(defaulted, { cancelRefetch: true }) as Promise<T>;
  settleForced(query.queryHash, promise);
  return promise;
}

/**
 * 页面右上角「刷新」：只重取当前页面上**正在显示**的、匹配的查询，且都带 refresh=1。
 * 正在进行的请求作废重发；不在屏上的缓存标成过期，下次打开时重取。
 */
export function refreshQueries(client: QueryClient, filters: QueryFilters = {}): Promise<void> {
  const active = client.getQueryCache().findAll({ ...filters, type: "active" });
  const promises = active.map(query => {
    forced.add(query.queryHash);
    const promise = query.fetch(undefined, { cancelRefetch: true });
    settleForced(query.queryHash, promise);
    return promise.catch(() => undefined);
  });
  void client.invalidateQueries({ ...filters, type: "inactive", refetchType: "none" });
  return Promise.all(promises).then(() => undefined);
}

// ---------------------------------------------------------------- 本机快照

export interface SnapshotOptions<T> {
  namespace: string;
  /** 同一命名空间最多留几份 */
  limit: number;
  /** true：确认过的收盘归档，存 localStorage、不分交易阶段；false：sessionStorage、按交易阶段隔开 */
  archive?: boolean;
  /** 存之前只留公开读模型（去掉原始信封、诊断、路径、请求参数） */
  project: (value: T) => T;
  /** 读回来时校验形状，不合格的丢掉 */
  valid: (value: T) => boolean;
}

export interface SnapshotStore<T> {
  peek(id: string): { value: T; expires: number } | undefined;
  save(id: string, value: T, expires: number): void;
  forget(id: string): void;
}

/** 本机快照：只在浏览器里有存储时生效；存储不可用、写满、残缺都不影响正常取数 */
export function snapshotStore<T>(options: SnapshotOptions<T>): SnapshotStore<T> {
  const prefix = `askill:market:v2:${options.namespace}:`;
  const scoped = (id: string, now: number) => options.archive ? id : marketPeriod(now) + ":" + id;
  const storage = () => options.archive ? window.localStorage : window.sessionStorage;
  return {
    peek(id) {
      if (typeof window === "undefined") return;
      try {
        const store = storage();
        const now = Date.now();
        const key = prefix + scoped(id, now);
        const raw = store.getItem(key);
        if (!raw) return;
        const { expires, value } = JSON.parse(raw);
        if (!Number.isFinite(expires) || expires <= now || !options.valid(value)) {
          store.removeItem(key);
          return;
        }
        return { value, expires };
      } catch { return; } // 存储被禁用、写满或上次写到一半
    },
    save(id, value, expires) {
      if (typeof window === "undefined") return;
      try {
        const store = storage();
        const key = prefix + scoped(id, Date.now());
        store.removeItem(key);
        const raw = JSON.stringify({ expires, value: options.project(value) });
        if (raw.length > 240_000) return; // 大的明细只留在内存
        const keys = Object.keys(store).filter(k => k.startsWith(prefix) && k !== key);
        let total = raw.length + (options.archive ? keys.reduce((size, k) => size + (store.getItem(k)?.length ?? 0), 0) : 0);
        while (keys.length && (keys.length >= options.limit || total > 640_000)) {
          const oldest = keys.shift()!;
          if (options.archive) total -= store.getItem(oldest)?.length ?? 0;
          store.removeItem(oldest);
        }
        store.setItem(key, raw);
      } catch { /* 快照存不进去不影响这次取到的结果 */ }
    },
    forget(id) {
      if (typeof window === "undefined") return;
      try { storage().removeItem(prefix + scoped(id, Date.now())); } catch { /* 只有内存 */ }
    },
  };
}

// ---------------------------------------------------------------- 查询定义

export interface CachedQuery<T, P> {
  /** 交给 useQuery 的选项（含 queryKey / queryFn / 按内容定的 staleTime / 本机快照作初值） */
  options(params: P): CachedQueryOptions<T>;
  /** 非组件代码取数：新鲜就用缓存；refresh = 强制重取并让后端也不用缓存 */
  read(params: P, refresh?: boolean): Promise<T>;
  /** 同步看一眼：只有还新鲜的内容才给 */
  peek(params: P): T | undefined;
  /**
   * 本机有没有现成的内容可以马上摆出来（内存缓存里有、本机快照里有、或浏览器记住了上一次），不管新不新鲜。
   * 信息流按它决定一块面板要不要等滚到附近才挂：有现成的直接画，没有的才按需去取。
   */
  has(params: P): boolean;
  key(params: P): QueryKey;
  /** 别处已经取到同样的内容：放进内存缓存，照常算新鲜期。只留在内存，不进本机快照、不记住 */
  put(params: P, value: T): void;
}

export interface CachedQueryDefinition<T, P> {
  /** queryKey 的前缀部分（不含交易阶段） */
  key: (params: P) => QueryKey;
  /** 本机快照里的条目名（沿用旧版字符串，旧快照照常读） */
  id: (params: P) => string;
  fetch: (params: P, ctx: { signal: AbortSignal; refresh: boolean }) => Promise<T>;
  /** 这份内容多久内算新鲜；0 = 不算数 */
  ttl: (value: T, params: P) => number;
  /** 本机快照；不给就只在内存里 */
  persist?: SnapshotOptions<T>;
  /** 本机快照没有时，再看一处（如确认过的收盘归档）；给出内容和到期时刻 */
  fallback?: (params: P) => { value: T; expires: number } | undefined;
  /** 跨交易阶段仍有效（历史日的收盘读数）；默认按交易阶段隔开。可以按参数定（如 pastDay：往日不隔开） */
  acrossPeriods?: boolean | ((params: P) => boolean);
  /**
   * 记住上一次（localStorage，见 lastSeen.ts）：没有新鲜内容时先把上次的摆出来、带着当初的时刻，同时去取新的；
   * 取失败也一直留着上次的。只能放公开读数——默认有本机快照（persist）的才记，个人数据的查询返回 false。
   */
  remember?: (params: P) => boolean;
  /** 哪些内容值得记（默认都记）：全是缺项、只有原因没有读数的不记，免得下次先摆出一屏「没取到」 */
  rememberValue?: (value: T) => boolean;
  client?: QueryClient;
}

/**
 * 定义一类复盘读数。取代旧的 shortline/reviewCache.ts：
 * 新鲜期、交易阶段隔离和本机快照语义不变，去重、取消、过期管理交给 TanStack Query。
 */
export function cachedQuery<T, P>(def: CachedQueryDefinition<T, P>): CachedQuery<T, P> {
  const client = def.client ?? defaultClient;
  const store = def.persist ? snapshotStore(def.persist) : undefined;
  const periodBound = (params: P) => !(typeof def.acrossPeriods === "function" ? def.acrossPeriods(params) : def.acrossPeriods ?? def.persist?.archive ?? false);
  /** 每份内容的到期时刻（按 queryHash）：staleTime 和 peek 都看它 */
  const expiries = new Map<string, number>();

  const key = (params: P): QueryKey => periodBound(params) ? [...def.key(params), { period: marketPeriod(Date.now()) }] : def.key(params);
  const memoryOf = (params: P) => (def.remember ? def.remember(params) : Boolean(def.persist))
    ? remembered<T>(["cached", ...def.key(params)], def.persist?.project ?? (v => v), def.persist?.valid ?? (() => true)) : null;

  const restore = (params: P) => {
    const hit = store?.peek(def.id(params)) ?? def.fallback?.(params);
    if (hit) expiries.set(hashKey(key(params)), hit.expires);
    return hit;
  };

  const options = (params: P) => {
    const queryKey = key(params);
    const hash = hashKey(queryKey);
    let restored: ReturnType<typeof restore> | null = null;
    const memory = memoryOf(params);
    /** 新鲜快照没有就摆上次记住的：它不进 expiries（staleTime 为 0），挂上就去取新的 */
    let lastTime: number | undefined;
    const snapshot = () => (restored ??= restore(params) ?? (() => {
      const init = memory?.initial();
      const value = init?.initialData();
      if (value === undefined) return undefined;
      lastTime = init!.initialDataUpdatedAt();
      // 本机服务标了定稿的（进了复盘数据仓、以后不会变）：按当初取到的时刻算新鲜期，期内直接用、不重取。
      // 其余的照旧先摆出来再去取新的 —— 「齐不齐、能不能跨标签复用」各查询自有更细的规矩（如涨停分档只认收盘后取得的），不能在这里绕过
      if (!isFinal(value)) return { value, expires: 0 };
      const ttl = lastTime === undefined ? 0 : def.ttl(value, params);
      const expires = ttl > 0 ? lastTime! + ttl : 0;
      if (expires > Date.now()) { expiries.set(hash, expires); return { value, expires: -expires }; }
      return { value, expires: 0 };
    })());
    const built: CachedQueryOptions<T> = {
      queryKey,
      queryFn: async ({ signal }) => {
        const refresh = takeRefresh(queryKey);
        const id = def.id(params);
        // 去网络取之前先作废本机快照：取失败时下次不会再读到旧的
        store?.forget(id);
        expiries.delete(hash);
        const value = await def.fetch(params, { signal, refresh });
        // 本机服务先拿过期的上一份顶上:不算新鲜、不进本机快照,refetchInterval 过几秒再取
        const stale = noteStale(hash, value);
        const ttl = stale ? 0 : def.ttl(value, params);
        if (ttl > 0) {
          const expires = Date.now() + ttl;
          expiries.set(hash, expires);
          store?.save(id, value, expires);
          if (!def.rememberValue || def.rememberValue(value)) memory?.save(value);
        }
        return value;
      },
      staleTime: query => {
        const expires = expiries.get(query.queryHash);
        return expires ? Math.max(0, expires - query.state.dataUpdatedAt) : 0;
      },
      refetchInterval: pollEvery<T>(query => staleRefetch(query)),
      ...(store || def.fallback || memory ? {
        initialData: () => snapshot()?.value,
        // 快照的「取到时刻」按剩余有效期倒推：到期时刻和存进去时一样；记住的那份用当初存的时刻
        initialDataUpdatedAt: () => {
          const hit = snapshot();
          if (!hit) return undefined;
          // 0 / 负数 = 记住的那份，用当初存的时刻；正数 = 本机快照，按剩余有效期倒推
          return hit.expires <= 0 ? lastTime : Math.min(Date.now(), hit.expires - 1);
        },
      } : {}),
    };
    return built;
  };

  const fresh = (queryKey: QueryKey) => {
    const hash = hashKey(queryKey);
    const expires = expiries.get(hash);
    const query = client.getQueryCache().get(hash);
    if (!query || query.state.data === undefined || query.state.isInvalidated) return undefined;
    // 取数开始时到期时刻已清掉：正在强制重取的内容不再给
    return expires && expires > Date.now() ? query.state.data as T : undefined;
  };

  return {
    key,
    options,
    peek(params) {
      const queryKey = key(params);
      const hit = fresh(queryKey);
      if (hit !== undefined) return hit;
      const snapshot = restore(params);
      if (!snapshot) return;
      client.setQueryData(queryKey, snapshot.value, { updatedAt: Math.min(Date.now(), snapshot.expires - 1) });
      return snapshot.value;
    },
    has(params) {
      if (client.getQueryCache().get(hashKey(key(params)))?.state.data !== undefined) return true;
      if (store?.peek(def.id(params)) ?? def.fallback?.(params)) return true;
      return memoryOf(params)?.initial().initialData() !== undefined;
    },
    put(params, value) {
      const queryKey = key(params), ttl = def.ttl(value, params);
      if (ttl > 0) expiries.set(hashKey(queryKey), Date.now() + ttl); else expiries.delete(hashKey(queryKey));
      client.setQueryData(queryKey, value);
    },
    read(params, refresh = false) {
      const opts = options(params);
      if (refresh) return forceFetch<T>(client, opts);
      if (fresh(opts.queryKey) === undefined) restoreInto(opts.queryKey, params);
      return client.fetchQuery(opts) as Promise<T>;
    },
  };

  function restoreInto(queryKey: QueryKey, params: P) {
    const query = client.getQueryCache().get(hashKey(queryKey));
    if (query?.state.data !== undefined) return;
    const snapshot = restore(params);
    if (snapshot) client.setQueryData(queryKey, snapshot.value, { updatedAt: Math.min(Date.now(), snapshot.expires - 1) });
  }
}
