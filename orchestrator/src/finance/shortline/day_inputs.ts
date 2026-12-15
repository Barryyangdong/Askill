/**
 * 复盘多日块(情绪历史、涨停样本、结构变化、近 5 天、明日验证的全市场序列、涨跌停趋势、情绪节奏、打板指标)的逐日读数。
 * 这几块都是「窗口里每天一份读数 → 拼起来算」,往日那份早就定了,只有今天在变。
 *
 * 一、往日读存档:那天定稿的快照(过了定稿时刻取全的那份,以后不会再变)算出的那一行,存成小文件
 *    `review-archive/<那天>/rows/<种类>.json`,带着快照文件的修改时刻;快照没换过就直接读这一行,不再解析快照
 *    (涨停样本一天的快照约 400KB,60 天窗口每算一次要解析几十 MB)。快照换过(有人刷新了那天)就按新快照重算一行。
 *    读到的和照原来那样取快照再算出来的逐字段一样:从同一份快照算,快照没变就是同一个结果。
 *    算法改了不用记着改版本号:版本取自定义那一行算法的源文件内容,源文件一改旧行就不认。
 * 二、今天的常备一轮(review_today_warm.ts)里,同一份取数只取一次:八块里有十几处要今天的同一份读数(情绪六项、涨停样本、
 *    涨停结构……),原来每块各自现取一遍(收盘定稿前这些都不进快照,次次走源站)。
 * 三、定稿前今天的输入没变就不重算:每块算的时候记下用到了哪些输入(往日的记快照文件的修改时刻,今天的记内容摘要,
 *    时刻分支记分在哪一边),下一轮先核对 —— 往日的看文件动没动(不解析、不重新问源站),今天的照常取一次(一轮只取一次)比内容,
 *    都没变就不重算,常备区那份只续上时间。今天的输入一变、或往日哪天的快照有了变化,照常整块重算(拼窗口、分位、分环境都在这里,
 *    口径不变)。往日缺的那天,输入没变时不再重问源站;今天的输入一变重算时照旧去问,夜里补数也照旧补。
 *    不经取数的本机读数(快讯存档之类)按登记的读法记内容摘要(registerDayValue / dayValue)。
 *    只有读数全部经由这里的块才能这样核对(review_today_warm.ts 的 TRACED_VIEWS);别的块照旧每轮重算。
 *
 * 只放全市场的公开读数;不碰任何人的持仓、自选、验证条件。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { atomicWrite, readJsonIfExists } from "../../fsutil.ts";
import { fetchEndpoint, ServiceError, snapshotFileOf, type FetchResult, type ServiceContext } from "../../service.ts";
import { readSnapshot, settledSnapshot, snapshotFile, snapshotKey, type Snapshot } from "../../snapshot.ts";
import { klineBars } from "../abnormal.ts";
import { readRawDoc } from "../candidates.ts";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KIND_RE = /^[a-z][a-z0-9_-]{0,39}$/;

type FetchReq = Parameters<typeof fetchEndpoint>[1];

/** 下一轮核对用的输入记录(存在常备区那份旁边,只有公开读数的参数和摘要) */
export type Probe =
  /** 往日的文件(那天的快照、推算补数、补数状态):修改时刻没变就是没变;null = 当时没有这个文件 */
  | { k: "file"; file: string; stamp: string | null }
  /** 今天的快照直接读的那份:内容摘要(含取到的时刻,有的块按它判断是不是收盘后取的) */
  | { k: "snap"; endpoint: string; args: Record<string, unknown>; hash: string }
  /** 今天的取数(或不分日子的,如列交易日的日 K):再取一次比摘要;digest = 只比实际用到的那部分 */
  | { k: "fetch"; req: Omit<FetchReq, "signal">; digest?: Digest; hash: string }
  /** 按时刻分支的(某时刻以前今天的读数不取):分在哪一边 */
  | { k: "clock"; hm: string; before: boolean }
  /** 不经取数的本机读数(快讯存档窗口里的条目之类):登记过的读法再读一次比摘要 */
  | { k: "value"; name: string; args: Record<string, unknown>; hash: string };

/** 取数结果里实际用到的那部分:kline = 日 K 的逐根;raw = 第一份原始明细文件(涨停池这类明细不在信封里) */
export type Digest = "kline" | "raw";

interface Round { day: string; memo: Map<string, Promise<FetchResult>> }
interface Trace { files: Set<string>; probes: Map<string, Probe>; pending: Promise<unknown>[] }

const roundStore = new AsyncLocalStorage<Round>();
const traceStore = new AsyncLocalStorage<Trace>();

/** 今天的常备一轮:里面同一份取数只取一次 */
export function inTodayRound<T>(day: string, fn: () => Promise<T>): Promise<T> {
  return roundStore.run({ day, memo: new Map() }, fn);
}

// ---------------------------------------------------------------- 摘要

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);

function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  const o = rec(x);
  if (!o) return x;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, canonical(o[k])]));
}
const sha = (x: unknown) => crypto.createHash("sha1").update(JSON.stringify(canonical(x)) ?? "null").digest("hex");

/** 信封去掉每次取都会变、又不进读数的字段(取到的时刻、证据编号、原始文件名、运行环境) */
function envelopeBody(env: unknown): unknown {
  const e = rec(env);
  if (!e) return env ?? null;
  const { fetched_at: _f, ...rest } = e;
  const extra = rec(rest.extra);
  return {
    ...rest,
    ...(Array.isArray(rest.evidence) ? { evidence: rest.evidence.map((x) => { const v = rec(x); if (!v) return x; const { id: _i, fetched_at: _t, raw_ref: _r, ...keep } = v; return keep; }) } : {}),
    ...(extra ? { extra: Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "raw_files" && k !== "provenance")) } : {}),
  };
}

/** 第一条带原始文件的证据指向的那份明细(和涨停分档、消息复盘读明细的办法一样) */
export function firstRawDoc(ctx: Pick<ServiceContext, "dataRoot">, r: { envelope: unknown; out_dir: string }): unknown {
  const evs = (r.envelope as { evidence?: { raw_ref?: unknown }[] } | null)?.evidence;
  const ref = (Array.isArray(evs) ? evs : []).map((e) => (typeof e?.raw_ref === "string" ? e.raw_ref : "")).find(Boolean);
  return ref ? readRawDoc(ctx, r.out_dir, ref) : null;
}

function digestOf(ctx: ServiceContext, r: FetchResult, digest?: Digest): string {
  if (digest === "kline") return sha(klineBars(ctx, r.envelope, r.out_dir));
  if (digest === "raw") return sha({ status: (r.envelope as { status?: unknown }).status, doc: firstRawDoc(ctx, r) });
  return sha({ status: (r.envelope as { status?: unknown }).status, exit: r.exit_code, body: envelopeBody(r.envelope) });
}
const errorHash = (e: unknown) => sha({ error: e instanceof ServiceError ? e.code : "", message: e instanceof Error ? e.message : String(e) });
const snapHash = (snap: Snapshot | null) => sha(snap ? { fetched_at: snap.fetched_at, body: envelopeBody((snap.payload as { envelope?: unknown } | null)?.envelope) } : null);

/** 文件的「版本」:修改时刻 + 大小 + inode(整份换掉的写法 inode 也会变);没有文件是 null */
export function stampOf(file: string): string | null {
  try { const st = fs.statSync(file); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return null; }
}

// ---------------------------------------------------------------- 取数

const dateArg = (args: Record<string, unknown> | undefined): string | null => {
  const d = args?.date ?? args?.day ?? args?.trade_date;
  if (typeof d !== "string") return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(d.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const memoKey = (req: FetchReq) => JSON.stringify(canonical([req.endpoint, req.symbol ?? "", req.args ?? {}, req.consistency ?? null, req.refresh ?? false, req.timeout_ms ?? null]));

/**
 * 取数(多日块的逐日读数都走这里)。不在今天的常备一轮里就是普通的 fetchEndpoint;
 * 在一轮里:同一份请求只真取一次;在记输入的块里:往日的记那天快照文件(块算完时的修改时刻),今天的记内容摘要。
 */
export function dayFetch(ctx: ServiceContext, req: FetchReq, digest?: Digest): Promise<FetchResult> {
  const round = roundStore.getStore();
  if (!round) return fetchEndpoint(ctx, req);
  const key = memoKey(req);
  let p = round.memo.get(key);
  if (!p) { p = fetchEndpoint(ctx, req); round.memo.set(key, p); p.catch(() => undefined); }
  const trace = traceStore.getStore();
  if (trace) {
    const d = dateArg(req.args);
    if (d && d < round.day) {
      try { trace.files.add(snapshotFileOf(ctx, req).file); } catch { /* 参数不对:取数自己会报错 */ }
    } else {
      const { signal: _s, ...plain } = req;
      trace.pending.push(p.then((r) => digestOf(ctx, r, digest), errorHash).then((hash) => {
        trace.probes.set(`fetch:${key}`, { k: "fetch", req: plain, ...(digest ? { digest } : {}), hash });
      }));
    }
  }
  return p;
}

/** 直接读某天的快照(不取数):在记输入的块里,往日的记文件,今天的记内容摘要 */
export function daySnapshot<T = unknown>(ctx: Pick<ServiceContext, "dataRoot">, endpoint: string, args: Record<string, unknown>): Snapshot<T> | null {
  const root = ctx.dataRoot, key = snapshotKey(endpoint, "", args);
  const snap = readSnapshot<T>(root, key);
  const round = roundStore.getStore(), trace = traceStore.getStore();
  if (round && trace) {
    const d = dateArg(args);
    if (d && d < round.day) trace.files.add(snapshotFile(root, key));
    else trace.probes.set(`snap:${key}`, { k: "snap", endpoint, args, hash: snapHash(snap as Snapshot | null) });
  }
  return snap;
}

type ValueRead = (ctx: ServiceContext, args: Record<string, unknown>) => unknown;
const valueReads = new Map<string, ValueRead>();
/** 登记一种不经取数的本机读数(只读盘、不联网、同样的盘面读出同样的结果),下一轮核对时照这个读法再读一次 */
export function registerDayValue(name: string, read: ValueRead): void {
  valueReads.set(name, read);
}
/** 读一份登记过的本机读数;在记输入的块里记下它的摘要 */
export function dayValue<T>(ctx: ServiceContext, name: string, args: Record<string, unknown>): T {
  const read = valueReads.get(name);
  if (!read) throw new Error(`没登记的本机读数:${name}`);
  const value = read(ctx, args) as T;
  if (roundStore.getStore()) traceStore.getStore()?.probes.set(`value:${name}:${JSON.stringify(canonical(args))}`, { k: "value", name, args, hash: sha(value) });
  return value;
}

/** 只记不用:块里别处已经读过这份本机读数,在记输入的块里按登记的读法读一次记下摘要(不在记的时候什么都不做) */
export function noteValue(ctx: ServiceContext, name: string, args: Record<string, unknown>): void {
  if (roundStore.getStore() && traceStore.getStore()) dayValue(ctx, name, args);
}

/** 记一个往日的状态文件(补数状态之类):在记输入的块里才记 */
export function noteFile(file: string): void {
  traceStore.getStore()?.files.add(file);
}

/** 记一个时刻分支:hm 以前和以后算法不同(如收盘后几分钟以前今天的读数不取) */
export function noteClock(hm: string, before: boolean): void {
  traceStore.getStore()?.probes.set(`clock:${hm}`, { k: "clock", hm, before });
}

// ---------------------------------------------------------------- 往日读存档

const versions = new Map<string, string>();
/** 定义那一行算法的源文件内容摘要:源文件改了,旧的逐日行就不认 */
function versionOf(source: string): string {
  let v = versions.get(source);
  if (!v) {
    try { v = crypto.createHash("sha1").update(fs.readFileSync(fileURLToPath(source))).digest("hex").slice(0, 16); } catch { v = "unknown"; }
    versions.set(source, v);
  }
  return v;
}

interface RowFile { v: string; stamp: string; value: unknown }
export const rowsFile = (root: string, day: string, kind: string) => path.join(root, "review-archive", day, "rows", `${kind}.json`);

/**
 * 那天定稿的快照算出的一行(往日读存档)。没有定稿的快照(还没定稿、没取到、没取全)给 undefined,调用方照原来那样取。
 * @param kind 这一行的种类(同一端点可以算出不同的行,如结构变化和近 5 天都读涨停结构)
 * @param derive 从取数结果算出这一行 —— 和调用方原来对 fetchPastDay 的结果做的一模一样
 * @param source 定义 derive 的源文件(import.meta.url),它的内容就是版本
 * @param args 取那天的参数(默认 { date: 那天 };按别的参数名取日子的端点传进来)
 * derive 给 null = 这份定稿快照不能直接用(调用方照原来那样取,比如要按新标签重取):存下来、下次照样给 null
 */
export function settledRow<T>(ctx: ServiceContext, endpoint: string, day: string, kind: string, derive: (r: FetchResult) => T, source: string,
  args: Record<string, unknown> = { date: day }): T | undefined {
  if (!DAY_RE.test(day) || !KIND_RE.test(kind)) return undefined;
  let where: ReturnType<typeof snapshotFileOf>;
  try { where = snapshotFileOf(ctx, { endpoint, args }); } catch { return undefined; }
  const stamp = stampOf(where.file);
  if (!stamp) return undefined;
  const root = ctx.dataRoot;
  const store = rowsFile(root, day, kind);
  const v = versionOf(source);
  const kept = readJsonIfExists<RowFile>(store);
  if (kept && kept.v === v && kept.stamp === stamp && kept.value !== undefined) { noteFile(where.file); return kept.value as T; }
  // 读一次就丢,不留在快照的内存层里(一天的样本快照几百 KB,窗口里几十天)
  const snap = readSnapshot<FetchResult>(where.root, where.key, { remember: false });
  if (!snap || !settledSnapshot(snap, day, where.settlesAt) || stampOf(where.file) !== stamp) return undefined;
  // 和取数层对定稿快照的回法一字不差(service.ts 的 fetchEndpointCore)
  const value = derive({ ...snap.payload, cached: true, fetched_at: snap.fetched_at });
  try { fs.mkdirSync(path.dirname(store), { recursive: true }); atomicWrite(store, JSON.stringify({ v, stamp, value } satisfies RowFile)); } catch { /* 存不下:下次照样从快照算 */ }
  noteFile(where.file);
  return value;
}

// ---------------------------------------------------------------- 记输入、下一轮核对

/** 算一块,记下它用到的输入 */
export async function traceBlock<T>(fn: () => Promise<T>): Promise<{ value: T; probes: Probe[] }> {
  const trace: Trace = { files: new Set(), probes: new Map(), pending: [] };
  const value = await traceStore.run(trace, fn);
  await Promise.allSettled(trace.pending);
  const files: Probe[] = [...trace.files].sort().map((file) => ({ k: "file", file, stamp: stampOf(file) }));
  return { value, probes: [...files, ...trace.probes.values()] };
}

const isProbe = (p: unknown): p is Probe => {
  const o = rec(p);
  return !!o && (o.k === "file" ? typeof o.file === "string" && (o.stamp === null || typeof o.stamp === "string")
    : o.k === "snap" ? typeof o.endpoint === "string" && !!rec(o.args) && typeof o.hash === "string"
      : o.k === "fetch" ? !!rec(o.req) && typeof (o.req as { endpoint?: unknown }).endpoint === "string" && typeof o.hash === "string"
        : o.k === "clock" ? typeof o.hm === "string" && typeof o.before === "boolean"
          : o.k === "value" ? typeof o.name === "string" && valueReads.has(o.name) && !!rec(o.args) && typeof o.hash === "string" : false);
};

/**
 * 上一轮记下的输入现在还是不是那样(在今天的常备一轮里调:今天的取数和接下来要算的块共用同一次)。
 * 先看不花钱的(文件、时刻、快照),再取今天的。没记过、记录认不出都算变了。
 */
export async function probesHold(ctx: ServiceContext, probes: unknown, hm: string, signal: AbortSignal): Promise<boolean> {
  if (!Array.isArray(probes) || !probes.length || !probes.every(isProbe)) return false;
  const root = ctx.dataRoot;
  for (const p of probes) {
    if (p.k === "file" && stampOf(p.file) !== p.stamp) return false;
    if (p.k === "clock" && (hm < p.hm) !== p.before) return false;
    if (p.k === "snap" && snapHash(readSnapshot(root, snapshotKey(p.endpoint, "", p.args))) !== p.hash) return false;
    if (p.k === "value") {
      let hash: string;
      try { hash = sha(valueReads.get(p.name)!(ctx, p.args)); } catch { return false; }
      if (hash !== p.hash) return false;
    }
  }
  for (const p of probes) {
    if (p.k !== "fetch") continue;
    // 上一轮按快照内容临时硬刷新过(旧标签重取之类):一次性的补救,核对时不照着再刷,直接重算(重算时按那时的快照决定要不要再刷)
    if (p.req.refresh === true) return false;
    if (signal.aborted) return false;
    const hash = await dayFetch(ctx, { ...p.req, signal }, p.digest).then((r) => digestOf(ctx, r, p.digest), errorHash);
    if (hash !== p.hash) return false;
  }
  return true;
}
