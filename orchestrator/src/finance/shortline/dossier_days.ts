/**
 * 个股短线档案用到的「全市场按天」读数(涨停池、龙虎榜)怎么记,让点开一只票不用等:
 *
 * - 过去的日子不会再变:取到一次就存进 `<数据根>/shortline/dossier-days/`,以后所有股票、重启以后都直接读。
 *   取不到的也记下,过一阵才再试,免得每次开档案都去源站白等几十秒:涨停池的老日子源站确实不给了(只留三周左右),
 *   PAST_MISS_MS 后再试;龙虎榜多半是一时没取到,MISS_RETRY_MS 后就再试。
 * - 今天的:先用手上最近的一份(内存里的;刚重启就读上次存盘的那份;再没有就要取数层里今天存过的快照),
 *   比 TODAY_FRESH_MS 旧就在后台补一份新的(补到的也存盘);只有今天还一份都没有时才现等。
 * - 同一份同时只取一次;所有股票共用。
 * - 页面在等的(inHand):上面说的「现取、现等」都不等 —— 手上有什么先给什么,缺的、旧的在后台补(同时最多补两份)。
 * - 当天存下的那份要在涨停池定稿(17:00)以后取的才能当成那天的定论;盘中存的,过了那天要重取。
 * - 每份读数连同它是什么时候存下的一起给出去(at):拿它核对「那天收盘到底怎样」的,自己看够不够晚。
 */
import fs from "node:fs";
import path from "node:path";
import { POOL_FINAL_HM, beijingMs } from "./settle_clock.ts";
import { backgroundLane, refreshInBackground } from "./stale_refresh.ts";
import { LABELS_VERSION } from "./dragon_review.ts";
import { poolsRedoneAt } from "./pool_marks.ts";

export const PAST_MISS_MS = 6 * 3_600_000;
export const MISS_RETRY_MS = 30 * 60_000;
export const TODAY_FRESH_MS = 60_000;
/** 今天第一次(比如刚重启)手上没有:取数层里今天存过的任何一份都先拿来用(快照按日子分开存,不会拿到昨天的),后台再补新的 */
export const TODAY_SERVE_MS = 24 * 3_600_000;
const KEEP_DAYS = 60;

export type DayKind = "ladder" | "dragon";
/** 今天的龙虎榜傍晚才陆续出,出全之前隔这么久再看 */
const DRAGON_FRESH_MS = 5 * 60_000;
const DRAGON_FINAL_HM = "18:30";
/** 定稿时刻前就开始取、之后才存下的那一份不算定稿后的:留两分钟 */
const FINAL_MARGIN_MS = 2 * 60_000;
/** 这一天的这份读数,什么时候以后存下的才是定论。涨停名单后来换过的日子,跟着重算好以后存下的才是 */
export const finalFrom = (root: string, kind: DayKind, day: string) => kind === "dragon" ? beijingMs(day, DRAGON_FINAL_HM)
  : Math.max(beijingMs(day, POOL_FINAL_HM) + FINAL_MARGIN_MS, poolsRedoneAt(root, day));
/** loose = 取数层里今天早些时候存过的快照,不知道具体是几点的(at 只是个大概,用来定什么时候再补) */
interface Rec { at: number; value: unknown; good: boolean; loose?: true }
const stampOf = (rec: Rec): number | null => (rec.loose ? null : rec.at);
const memo = new Map<string, Rec>();
const MEMO_MAX = 160;
function remember(key: string, rec: Rec): void {
  memo.delete(key);
  memo.set(key, rec);
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
}
const flights = new Map<string, Promise<unknown>>();

const dir = (root: string) => path.join(root, "shortline", "dossier-days");
/**
 * 文件名里带格式的版本,换了以后以前存下的不再读(旧文件过了 KEEP_DAYS 自己清掉):
 * 龙虎榜的席位分类跟着对照表走;涨停池从 2 起连「昨天的票今天去哪了」一起记,数题材线要用。
 */
const stemOf = (kind: DayKind) => (kind === "dragon" ? `dragon-seats${LABELS_VERSION}` : kind === "ladder" ? "ladder2" : kind);
const fileOf = (root: string, kind: DayKind, day: string) => path.join(dir(root), `${stemOf(kind)}-${day}.json`);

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

/** 一份按天读数和它存下的时刻(不知道 = null)。一起给:分两次问的话,中间后台换了新的,时刻就对不上读数了 */
export interface DayRead<T> { value: T; at: number | null }

/** 过去某天的读数:内存 → 磁盘 → 现取(取到的存下;good 为 false 的涨停池 PAST_MISS_MS、别的 MISS_RETRY_MS 后再试) */
export async function pastDayRead<T>(root: string, kind: DayKind, day: string, load: () => Promise<T>, good: (v: T) => boolean, nowMs = Date.now()): Promise<DayRead<T>> {
  const missMs = kind === "ladder" ? PAST_MISS_MS : MISS_RETRY_MS;
  const key = `${root}|${kind}|${day}`;
  const settled = (rec: Rec) => !rec.loose && rec.at >= finalFrom(root, kind, day);
  const hit = memo.get(key);
  if (hit && (hit.good ? settled(hit) : nowMs - hit.at < missMs)) return { value: hit.value as T, at: stampOf(hit) };
  const disk = readFile<T>(root, kind, day, nowMs, missMs);
  if (disk && (!disk.good || settled(disk))) { remember(key, disk); return { value: disk.value, at: disk.at }; }
  return once(key, async () => {
    const value = await load();
    const rec = { at: nowMs, value, good: good(value) };
    remember(key, rec);
    writeFile(root, kind, day, rec);
    return { value, at: rec.at };
  });
}

/** 只要读数、不管它是什么时候存下的 */
export async function pastDay<T>(root: string, kind: DayKind, day: string, load: () => Promise<T>, good: (v: T) => boolean, nowMs = Date.now()): Promise<T> {
  return (await pastDayRead(root, kind, day, load, good, nowMs)).value;
}

/**
 * 今天的读数:手上有今天的一份就马上给,旧了后台补;一份都没有才现等。
 * load(maxAgeMs) 由调用方给:取数层里不超过 maxAgeMs 的快照可以直接用。
 * 返回 fresh = 这份是不是 TODAY_FRESH_MS 以内的(不是的话页面过一会儿再要一次就是新的);
 * at = 这份是什么时候存下的(取数层里早些时候的快照不知道具体时刻 = null)。
 */
export async function todayInput<T>(root: string, kind: DayKind, day: string, load: (maxAgeMs: number) => Promise<T>, nowMs = Date.now()): Promise<DayRead<T> & { fresh: boolean }> {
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
    return { value: hit.value as T, fresh, at: stampOf(hit) };
  }
  const value = await once(key, () => load(TODAY_SERVE_MS));
  if (!memo.has(key)) remember(key, { at: nowMs - TODAY_FRESH_MS, value, good: true, loose: true });
  // 取数层给的可能是几分钟前的快照:后台补一份新的
  void refresh().catch(() => { /* 下次再补 */ });
  return { value, fresh: false, at: null };
}

const lane = backgroundLane(2);

/**
 * 页面在等的读法:不等上游。手上有就给(内存 → 磁盘,再没有就问 `spare`:复盘数据仓、已有的快照这类本机现成的),
 * 缺的、旧的在后台补。`pending` = 后台正在补,页面过几秒再要一次;value 没有 = 这会儿一份都没有。
 * `spare` 连同它真的是什么时候存下的一起给;`at` = 给出去的这份存下的时刻(不知道 = null)。
 */
export async function inHand<T>(root: string, kind: DayKind, day: string, today: string, src: {
  load: () => Promise<T>; good: (v: T) => boolean; spare?: () => Promise<{ value: T; at: number } | undefined>;
}, nowMs = Date.now()): Promise<{ value?: T; pending: boolean; at: number | null }> {
  const key = `${root}|${kind}|${day}`;
  const keep = (value: T, good: boolean, at: number) => { const rec = { at, value, good }; remember(key, rec); writeFile(root, kind, day, rec); };
  const fill = () => refreshInBackground(`day|${key}`, () => lane(() => once(key, async () => {
    const value = await src.load();
    const good = src.good(value);
    // 这次没取到、手上有取到过的:留着手上的
    if (good || !memo.get(key)?.good) keep(value, good, Date.now());
    return value;
  })));
  if (!memo.has(key)) {
    const disk = readFile<T>(root, kind, day, nowMs, Number.POSITIVE_INFINITY);
    if (disk) remember(key, disk);
  }
  /** 这份够不够用:那天的定论、或今天的还新、或刚试过没取到;不够就后台补 */
  const enough = (rec: Rec) => {
    const age = nowMs - rec.at;
    if (rec.good && !rec.loose && rec.at >= finalFrom(root, kind, day)) return true;
    if (day >= today) return age < (kind === "dragon" ? DRAGON_FRESH_MS : TODAY_FRESH_MS);
    return !rec.good && age < (kind === "ladder" ? PAST_MISS_MS : MISS_RETRY_MS);
  };
  const hit = memo.get(key);
  if (hit) return { value: hit.value as T, at: stampOf(hit), pending: !enough(hit) && fill() };
  const spare = await src.spare?.();
  if (spare !== undefined && src.good(spare.value)) {
    const rec: Rec = { at: spare.at, value: spare.value, good: true };
    // 那天定稿后存下的:这就是定论,存盘;今天早些时候的只先用着
    if (day < today && enough(rec)) keep(spare.value, true, spare.at); else remember(key, rec);
    return { value: spare.value, at: spare.at, pending: !enough(rec) && fill() };
  }
  return { at: null, pending: fill() };
}

/** 测试用 */
export function resetDossierDays(): void { memo.clear(); flights.clear(); }
