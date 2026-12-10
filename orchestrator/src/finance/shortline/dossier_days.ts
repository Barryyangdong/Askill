/**
 * 个股短线档案用到的「全市场按天」读数(涨停池、题材树、龙虎榜)怎么记,让点开一只票不用等:
 *
 * - 过去的日子不会再变:取到一次就存进 `<数据根>/shortline/dossier-days/`,以后所有股票、重启以后都直接读。
 *   取不到的也记下,过一阵才再试,免得每次开档案都去源站白等几十秒:涨停池的老日子源站确实不给了(只留三周左右),
 *   PAST_MISS_MS 后再试;龙虎榜、题材树多半是一时没取到,MISS_RETRY_MS 后就再试。
 * - 今天的:先用手上最近的一份(内存里的;刚重启就读上次存盘的那份;再没有就要取数层里今天存过的快照),
 *   比 TODAY_FRESH_MS 旧就在后台补一份新的(补到的也存盘);只有今天还一份都没有时才现等。
 * - 同一份同时只取一次;所有股票共用。
 */
import fs from "node:fs";
import path from "node:path";

export const PAST_MISS_MS = 6 * 3_600_000;
export const MISS_RETRY_MS = 30 * 60_000;
export const TODAY_FRESH_MS = 60_000;
/** 今天第一次(比如刚重启)手上没有:取数层里今天存过的任何一份都先拿来用(快照按日子分开存,不会拿到昨天的),后台再补新的 */
export const TODAY_SERVE_MS = 24 * 3_600_000;
const KEEP_DAYS = 60;

export type DayKind = "ladder" | "themes" | "dragon";
const memo = new Map<string, { at: number; value: unknown; good: boolean }>();
const MEMO_MAX = 160;
function remember(key: string, rec: { at: number; value: unknown; good: boolean }): void {
  memo.delete(key);
  memo.set(key, rec);
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
}
const flights = new Map<string, Promise<unknown>>();

const dir = (root: string) => path.join(root, "shortline", "dossier-days");
const fileOf = (root: string, kind: DayKind, day: string) => path.join(dir(root), `${kind}-${day}.json`);

function readFile<T>(root: string, kind: DayKind, day: string, nowMs: number, missMs: number): { at: number; value: T; good: boolean } | null {
  try {
    const f = JSON.parse(fs.readFileSync(fileOf(root, kind, day), "utf8")) as { at?: unknown; good?: unknown; value?: T };
    if (typeof f.at !== "number" || f.value === undefined) return null;
    if (f.good !== true && nowMs - f.at >= missMs) return null;
    return { at: f.at, value: f.value, good: f.good === true };
  } catch { return null; }
}

function writeFile(root: string, kind: DayKind, day: string, rec: { at: number; value: unknown; good: boolean }): void {
  try {
    fs.mkdirSync(dir(root), { recursive: true });
    const file = fileOf(root, kind, day);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(rec));
    fs.renameSync(`${file}.tmp`, file);
    // 只留最近 KEEP_DAYS 天的(按文件名里的日子)
    const cut = new Date(rec.at - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const name of fs.readdirSync(dir(root))) {
      const d = /-(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1];
      if (d && d < cut) fs.rmSync(path.join(dir(root), name), { force: true });
    }
  } catch { /* 存不下也照样给这次的结果 */ }
}

async function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const flying = flights.get(key);
  if (flying) return flying as Promise<T>;
  const p = run();
  flights.set(key, p);
  try { return await p; } finally { if (flights.get(key) === p) flights.delete(key); }
}

/** 过去某天的读数:内存 → 磁盘 → 现取(取到的存下;good 为 false 的涨停池 PAST_MISS_MS、别的 MISS_RETRY_MS 后再试) */
export async function pastDay<T>(root: string, kind: DayKind, day: string, load: () => Promise<T>, good: (v: T) => boolean, nowMs = Date.now()): Promise<T> {
  const missMs = kind === "ladder" ? PAST_MISS_MS : MISS_RETRY_MS;
  const key = `${root}|${kind}|${day}`;
  const hit = memo.get(key);
  if (hit && (hit.good || nowMs - hit.at < missMs)) return hit.value as T;
  const disk = readFile<T>(root, kind, day, nowMs, missMs);
  if (disk) { remember(key, disk); return disk.value; }
  return once(key, async () => {
    const value = await load();
    const rec = { at: nowMs, value, good: good(value) };
    remember(key, rec);
    writeFile(root, kind, day, rec);
    return value;
  });
}

/**
 * 今天的读数:手上有今天的一份就马上给,旧了后台补;一份都没有才现等。
 * load(maxAgeMs) 由调用方给:取数层里不超过 maxAgeMs 的快照可以直接用。
 * 返回 fresh = 这份是不是 TODAY_FRESH_MS 以内的(不是的话页面过一会儿再要一次就是新的)。
 */
export async function todayInput<T>(root: string, kind: DayKind, day: string, load: (maxAgeMs: number) => Promise<T>, nowMs = Date.now()): Promise<{ value: T; fresh: boolean }> {
  const key = `${root}|${kind}|${day}`;
  const refresh = () => once(`${key}|fresh`, async () => {
    const value = await load(TODAY_FRESH_MS);
    const rec = { at: Date.now(), value, good: true };
    remember(key, rec);
    writeFile(root, kind, day, rec);
    return value;
  });
  // 刚重启:内存里没有就读上次存盘的(今天的),先给它、后台补新的
  if (!memo.has(key)) {
    const disk = readFile<T>(root, kind, day, nowMs, Number.POSITIVE_INFINITY);
    if (disk) remember(key, disk);
  }
  const hit = memo.get(key);
  if (hit) {
    const fresh = nowMs - hit.at < TODAY_FRESH_MS;
    if (!fresh) void refresh().catch(() => { /* 下次再补 */ });
    return { value: hit.value as T, fresh };
  }
  const value = await once(key, () => load(TODAY_SERVE_MS));
  if (!memo.has(key)) remember(key, { at: nowMs - TODAY_FRESH_MS, value, good: true });
  // 取数层给的可能是几分钟前的快照:后台补一份新的
  void refresh().catch(() => { /* 下次再补 */ });
  return { value, fresh: false };
}

/** 测试用 */
export function resetDossierDays(): void { memo.clear(); flights.clear(); }
