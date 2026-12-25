/**
 * 只读本机数据目录里的战法面板（backtest/tactics/panel.py）。不按个股联网补取，也不往面板目录写入。
 * 跨请求只缓存整天的公共行情，自己的股票、入场日组合、匹配结果均留在单次请求里。
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { promisify } from "node:util";
import { deflateRaw, gunzip, inflateRaw } from "node:zlib";
import { serialized } from "../../serial.ts";
import { safePath, type ServiceContext } from "../../service.ts";
import { ByteLru, Inflight } from "../shortline/byte_lru.ts";
import { realDay } from "./num.ts";

type DayInfo = { sha256?: string; gap?: boolean; prev?: boolean };
type Market = Record<string, unknown>;
type DayMeta = { date: string; previous: string | null; index: number; market: Market };
type PanelDay = DayMeta & {
  code: Uint32Array; pc: Uint32Array; o: Uint32Array; up: Uint32Array; c: Uint32Array;
  zt: Int8Array; zb: Int8Array; lb: Int16Array;
};
export type EntryDays = { day: PanelDay; past: PanelDay[] };
export interface EntryPanel {
  /** 面板现在能读的第一天、最后一天(重算中的那一截不算) */
  first: string; last: string;
  /** @param depth 连同入场日一共读几天(默认 6:入场日加前五个交易日) */
  at(date: string, depth?: number): Promise<EntryDays | null>;
}

const unzip = promisify(gunzip), compress = promisify(deflateRaw), expand = promisify(inflateRaw);
// 每个代码 5 项 32 位数值、1 项 16 位数值和两个标志。缓存压缩后的公共列，不在 API 堆上保留数百万个对象。
const WIDTH = 24;
const cache = new ByteLru<{ meta: DayMeta; bytes: Buffer }>(20 * 1024 * 1024, 380);
const loading = new Inflight<PanelDay | null>();
// 通达信盘后包价格精确到万分之一元，0 留给缺数，板位和标志缺数用 -1。
const ticks = (v: unknown) => typeof v === "number" && v > 0 && v < 400000 ? Math.round(v * 10000) : 0;

function columns(meta: DayMeta, bytes: Uint8Array): PanelDay {
  const { buffer, byteOffset } = bytes, n = bytes.byteLength / WIDTH;
  const numbers = (offset: number) => new Uint32Array(buffer, byteOffset + offset * n, n);
  return {
    ...meta, code: numbers(0), pc: numbers(4), o: numbers(8), up: numbers(12), c: numbers(16),
    lb: new Int16Array(buffer, byteOffset + 20 * n, n),
    zt: new Int8Array(buffer, byteOffset + 22 * n, n), zb: new Int8Array(buffer, byteOffset + 23 * n, n),
  };
}

function extract(text: string, date: string) {
  const raw = JSON.parse(text);
  if (raw?.date !== date || raw.derived !== true || !Array.isArray(raw.cols) || !Array.isArray(raw.rows)) return null;
  const n = raw.rows.length;
  if (!n || n > 30000 || !Number.isSafeInteger(raw.chain_index) || raw.chain_index < 0) return null;
  const col = (k: string): number => raw.cols.indexOf(k);
  const [code, halt, pc, open, close, up, nolimit, lb, zt, zb, ld, approx] =
    ["code", "halt", "pc", "o", "c", "up", "nolimit", "lb", "zt", "zb", "ld", "ld_approx"].map(col);
  if (code < 0 || halt < 0 || pc < 0) return null;
  const previous = raw.prev_date;
  const meta: DayMeta = {
    date, index: raw.chain_index, market: raw.market ?? {},
    previous: !raw.gap_before && typeof previous === "string" && realDay(previous) && previous < date ? previous : null,
  };
  const bytes = new Uint8Array(n * WIDTH);
  const day = columns(meta, bytes);
  day.zt.fill(-1);
  day.zb.fill(-1);
  day.lb.fill(-1);
  for (let i = 0; i < n; i++) {
    const r = raw.rows[i];
    if (!Array.isArray(r) || typeof r[code] !== "string" || !/^\d{6}$/.test(r[code])) return null;
    day.code[i] = Number(r[code]);
    if (r[halt] !== false) continue;
    day.pc[i] = ticks(r[pc]);
    day.o[i] = ticks(r[open]);
    day.c[i] = ticks(r[close]);
    // 不设涨跌幅、上市天数不确定的新股、价格相互矛盾时不猜涨停价。
    const limit = ticks(r[up]);
    if (r[nolimit] !== false || (r[approx] && r[ld] <= 5) || !day.pc[i] || limit <= day.pc[i] || day.o[i] > limit) continue;
    day.up[i] = limit;
    // 下面三列仅供下一交易日及以后回看。入场日的开盘、参考价、涨停价均不依赖收盘结果。
    if (!day.c[i] || day.c[i] > limit || typeof r[zt] !== "boolean" || r[zt] !== (day.c[i] === limit) || (r[zt] && r[zb])) continue;
    const boards = r[lb];
    if (boards != null && (!Number.isSafeInteger(boards) || boards < 0 || boards >= 32768 || (boards > 0) !== r[zt])) continue;
    day.zt[i] = Number(r[zt]);
    if (typeof r[zb] === "boolean") day.zb[i] = Number(r[zb]);
    if (boards != null) day.lb[i] = boards;
  }
  return { meta, day, bytes };
}

/** 同一份日文件并发只读一次，不同日期依次解压，以免同时把多份全市场 JSON 放进 API 进程。 */
async function readDay(ctx: ServiceContext, date: string, info: DayInfo): Promise<PanelDay | null> {
  try {
    const file = safePath(ctx, "tactics", "panel", date.slice(0, 4), date + ".json.gz");
    const { mtimeMs, size } = await fs.stat(file);
    if (size > 8 * 1024 * 1024) return null;
    const key = file + "\0" + (info.sha256 ?? "");
    return await loading.run(key + "\0" + mtimeMs, () => serialized("journal:public-panel", async () => {
      const hit = cache.get(key, mtimeMs);
      if (hit) return columns(hit.meta, await expand(hit.bytes));
      const bytes = await fs.readFile(file);
      // 面板可能正在换版，只认与本次读取的元数据相符的日文件。
      if (info.sha256 && createHash("sha256").update(bytes).digest("hex") !== info.sha256) return null;
      const data = extract((await unzip(bytes, { maxOutputLength: 16 * 1024 * 1024 })).toString("utf8"), date);
      if (!data) return null;
      const packed = await compress(data.bytes, { level: 1 });
      cache.set(key, mtimeMs, { meta: data.meta, bytes: packed }, packed.byteLength + 4096);
      return data.day;
    }));
  } catch { return null; }
}

/** 从入场日沿真实交易日链回溯。缺档、重算中、链断、停牌均不跳日填补。 */
export async function entryPanel(ctx: ServiceContext, signal: AbortSignal): Promise<EntryPanel | null> {
  let meta: { day_info?: Record<string, DayInfo>; deriving?: { since?: string } };
  try { meta = JSON.parse(await fs.readFile(safePath(ctx, "tactics", "panel", "meta.json"), "utf8")); }
  catch { return null; }
  const info = meta?.day_info;
  if (!info || typeof info !== "object") return null;
  const days = Object.keys(info).filter(d => realDay(d) && d < (meta.deriving?.since ?? "9999-12-31")).sort();
  if (!days.length) return null;
  const before = new Map(days.map((d, i) => [d, days[i - 1]]));
  let window = new Map<string, PanelDay | null>();
  const at = async (date: string, depth = 6): Promise<EntryDays | null> => {
    const next = new Map<string, PanelDay | null>();
    const chain: PanelDay[] = [];
    let cursor: string | null = date;
    while (cursor && chain.length < depth && before.has(cursor) && info[cursor]) {
      signal.throwIfAborted();
      const day: PanelDay | null = window.has(cursor) ? window.get(cursor)! : await readDay(ctx, cursor, info[cursor]);
      next.set(cursor, day);
      if (!day || (chain.length && day.index !== chain.at(-1)!.index - 1)) break;
      chain.push(day);
      if (info[cursor].gap || info[cursor].prev === false || before.get(cursor) !== day.previous) break;
      cursor = day.previous;
    }
    signal.throwIfAborted();
    window = next;
    return chain.length ? { day: chain[0], past: chain.slice(1) } : null;
  };
  return { first: days[0]!, last: days.at(-1)!, at };
}

/** 按代码取一行。面板里一律是现在的代码，成交读进来也是（holdings.ts 的 tradeOf） */
export function quote(day: PanelDay, symbol: string) {
  const code = Number(symbol), i = day.code.indexOf(code);
  if (i < 0 || day.code.indexOf(code, i + 1) !== -1) return null;
  const price = (v: number) => v > 0 ? v / 10000 : null;
  const flag = (v: number) => v === -1 ? null : !!v;
  return {
    o: price(day.o[i]), pc: price(day.pc[i]), up: price(day.up[i]), c: price(day.c[i]),
    zt: flag(day.zt[i]), zb: flag(day.zb[i]), lb: day.lb[i] < 0 ? null : day.lb[i],
  };
}
