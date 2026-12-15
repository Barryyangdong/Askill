// 游资板块「实际怎么做」：从本机加工好的三张表（发言 / 持仓 / 成交）里按月取出他的逐笔成交、持仓和当天发言。
// 本机有加工好的原料（.local/mentor-data/<人物id>/）就读本机的；没有就读随仓库公开的精简表
// （knowledge/mentors/deeds/<人物id>/：成交、持仓、成交日前后的发言摘录和原帖链接，不带图片）。
// 两种都不交给模型。这里只读，不改表。
// 成交分级：A 图内各项齐全且核对通过；B 缺一项（无金额列或日期按发帖日推定）；C 存疑或由持仓相减推算。
import fs from "node:fs";
import path from "node:path";
import { safePath, ServiceError, type ServiceContext } from "../service.ts";
import { readMentorPersona } from "./mentor_persona.ts";

export type TradeLevel = "A" | "B" | "C";
export type TradeSource = "deal" | "inferred";
export interface DeedTrade {
  date: string; time: string | null; code: string | null; name: string; side: "buy" | "sell" | null;
  price: number | null; qty: number | null; amount: number | null; level: TradeLevel; source: TradeSource;
  business: string; image: string | null; note: string | null;
}
export interface DeedHolding { code: string | null; name: string; qty: number | null; image: string | null }
export interface DeedPost { time: string; title: string; text: string; url: string | null; summaryOnly: boolean }
export interface DeedDay {
  date: string; holdout: boolean; trades: DeedTrade[];
  /** null：这天没有持仓截图；[]：有截图、收盘空仓 */
  holdings: DeedHolding[] | null; posts: DeedPost[];
}
export interface DeedMonth { month: string; deal: number; inferred: number; doubtful: number; snapshots: number; posts: number }

const DATA_DIR = "mentor-data";
/** 随仓库公开的精简表，相对仓库根目录 */
const PUBLIC_DIR = ["knowledge", "mentors", "deeds"];
/** 原图在原料包里的相对位置，按这几个根依次找（都在 .local 下） */
const IMAGE_ROOTS = ["mentor-raw/all/collection", "mentor-raw/tgb-1116585/codex/collection", ""];
const POSTS_PER_DAY = 3;
const POST_CHARS = 160;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" };

interface Source { dir: string; rawImages: boolean }
interface Loaded { stamp: string; trades: DeedTrade[]; holdings: Map<string, DeedHolding[]>; posts: Map<string, DeedPost[]>; images: Map<string, string> }
const cache = new Map<string, Loaded>();

function dirOf(ctx: ServiceContext, mentorId: string): Source | undefined {
  if (!/^[a-z0-9-]+$/.test(mentorId)) return undefined;
  const local = safePath(ctx, DATA_DIR, mentorId);
  if (fs.existsSync(path.join(local, "trades.jsonl"))) return { dir: local, rawImages: true };
  const shared = path.join(ctx.repoRoot, ...PUBLIC_DIR, mentorId);
  return fs.existsSync(path.join(shared, "trades.jsonl")) ? { dir: shared, rawImages: false } : undefined;
}

function* lines(file: string): Generator<Record<string, unknown>> {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { yield JSON.parse(line) as Record<string, unknown>; } catch { /* 坏行跳过，不让整页失败 */ }
  }
}
const str = (v: unknown) => typeof v === "string" && v ? v : null;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 成交时间只认交易时段内的；有的券商导出写 00:00:00 占位，当作没有 */
const clock = (v: string | null) => v && v >= "09:15" && v <= "15:30:59" ? v : null;

/** 帖子正文：去掉引用别人的段落和图片占位，压成一段 */
export function postExcerpt(text: string, limit = POST_CHARS): string {
  const plain = text.replace(/\[quote\][\s\S]*?\[\/quote\]/gi, "").replace(/［图片］|\[图片\]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > limit ? plain.slice(0, limit) + "…" : plain;
}

function load(dir: string): Loaded {
  const files = ["trades.jsonl", "positions.jsonl", "posts.jsonl", "images.jsonl"].map(f => path.join(dir, f));
  const stamp = files.map(f => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0).join("|");
  const hit = cache.get(dir);
  if (hit && hit.stamp === stamp) return hit;

  const seen = new Set<string>();
  const trades: DeedTrade[] = [];
  let row = 0;
  for (const r of lines(files[0]!)) {
    row++;
    const date = str(r.date);
    if (!date || !DAY.test(date)) continue;
    const checks = (r.checks ?? {}) as Record<string, unknown>;
    const t: DeedTrade = {
      date, time: clock(str(r.time)), code: str(r.code), name: str(r.name_that_day) ?? str(r.name_on_image) ?? "",
      side: r.side === "buy" || r.side === "sell" ? r.side : null, price: num(r.price), qty: num(r.qty), amount: num(r.amount),
      level: r.verify === "A" || r.verify === "B" ? r.verify : "C", source: r.source === "deal-image" ? "deal" : "inferred",
      business: str(r.business) ?? "unknown", image: str(r.image_sha),
      note: r.source === "deal-image" ? (Array.isArray(checks.notes) && checks.notes.length ? String(checks.notes[0]) : null) : str(checks.note),
    };
    // 同一笔交割在几张图里重复出现时只留一条；没有成交时间的行带上图片编号，避免把同价同量的两笔并掉。
    // 公开表不带图片编号（导出时已按同样规则去过重），没有时间的行就各算各的
    const key = [t.date, t.time, t.code, t.side, t.price, t.qty, t.source, t.time ? "" : t.image ?? "#" + row].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    trades.push(t);
  }
  trades.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));

  // 持仓：同一天可能有多张截图，按代码（没有就按名称）去重，留数量最大的那条
  const holdings = new Map<string, DeedHolding[]>();
  for (const r of lines(files[1]!)) {
    const date = str(r.date);
    if (!date || !DAY.test(date)) continue;
    const qty = num(r.qty);
    if (!holdings.has(date)) holdings.set(date, []); // 截图里清空的票也说明当天有截图
    if (qty === 0) continue;
    const h: DeedHolding = { code: str(r.code), name: str(r.name_that_day) ?? str(r.name_on_image) ?? "", qty, image: str(r.image_sha) };
    const day = holdings.get(date) ?? [];
    const same = day.findIndex(x => (x.code && x.code === h.code) || (!x.code && !h.code && x.name === h.name));
    if (same < 0) day.push(h);
    else if ((h.qty ?? 0) > (day[same]!.qty ?? 0)) day[same] = h;
    holdings.set(date, day);
  }

  const posts = new Map<string, DeedPost[]>();
  for (const r of lines(files[2]!)) {
    const at = str(r.published_at);
    if (!at || !DAY.test(at.slice(0, 10))) continue;
    const text = postExcerpt(str(r.text) ?? "");
    if (!text) continue;
    const day = posts.get(at.slice(0, 10)) ?? [];
    day.push({ time: at.slice(11, 16), title: str(r.topic_title) ?? "", text, url: str(r.source_url), summaryOnly: r.body_status === "index_summary_only" });
    posts.set(at.slice(0, 10), day);
  }

  const images = new Map<string, string>();
  for (const r of lines(files[3]!)) {
    const sha = str(r.sha), file = str(r.file);
    if (sha && file && /^[0-9a-f]{64}$/.test(sha)) images.set(sha, file);
  }
  const loaded = { stamp, trades, holdings, posts, images };
  cache.set(dir, loaded);
  return loaded;
}

/** 当天发言挑几条：先挑配图对上当天成交的，再按长短 */
function pickPosts(all: DeedPost[] | undefined): DeedPost[] {
  if (!all?.length) return [];
  return [...all].sort((a, b) => Number(a.summaryOnly) - Number(b.summaryOnly) || b.text.length - a.text.length).slice(0, POSTS_PER_DAY)
    .sort((a, b) => a.time.localeCompare(b.time));
}

function personaBounds(ctx: ServiceContext, mentorId: string) {
  try {
    const p = readMentorPersona(ctx.repoRoot, mentorId);
    return p ? { trainTo: p.basis.to, holdoutFrom: p.basis.holdoutFrom ?? null } : { trainTo: null, holdoutFrom: null };
  } catch { return { trainTo: null, holdoutFrom: null }; }
}

/** 总览：覆盖范围、各级成交数、按月的密度 */
export function mentorDeeds(ctx: ServiceContext, mentorId: string) {
  const source = dirOf(ctx, mentorId);
  if (!source) return { available: false as const };
  const { trades, holdings, posts } = load(source.dir);
  const months = new Map<string, DeedMonth>();
  const month = (d: string) => {
    const key = d.slice(0, 7);
    let m = months.get(key);
    if (!m) months.set(key, m = { month: key, deal: 0, inferred: 0, doubtful: 0, snapshots: 0, posts: 0 });
    return m;
  };
  const sourceLevels={deal:{A:0,B:0,C:0},inferred:{A:0,B:0,C:0}};
  const byLevel = { A: 0, B: 0, C: 0 };
  let deal = 0, inferred = 0;
  for (const t of trades) {
    byLevel[t.level]++;
    sourceLevels[t.source][t.level]++;
    if (t.source === "deal") deal++; else inferred++;
    const m = month(t.date);
    if (t.source === "inferred") m.inferred++;
    else if (t.level === "C") m.doubtful++;
    else m.deal++;
  }
  for (const d of holdings.keys()) month(d).snapshots++;
  for (const [d, list] of posts) month(d).posts += list.length;
  const list = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  const tradeDays = new Set(trades.filter(t => t.source === "deal" && t.level !== "C").map(t => t.date));
  return {
    available: true as const,
    /** false：读的是公开精简表，原图只在资料包里 */
    rawImages: source.rawImages,
    ...personaBounds(ctx, mentorId),
    sourceLevels,
    totals: { trades: trades.length, deal, inferred, byLevel, dealDays: tradeDays.size, snapshotDays: holdings.size, postDays: posts.size },
    span: list.length ? { from: list[0]!.month, to: list.at(-1)!.month } : null,
    months: list,
    // 页面默认打开核对过的成交最多的那个月（同样多取较晚的）；都没有就取最晚一个月
    focus: list.reduce<DeedMonth | undefined>((best, m) => m.deal > 0 && (!best || m.deal >= best.deal) ? m : best, undefined)?.month ?? list.at(-1)?.month ?? null,
  };
}

/** 某个月：逐日的成交、收盘持仓和当天发言。只列有东西的日子 */
export function mentorDeedsMonth(ctx: ServiceContext, mentorId: string, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ServiceError("bad_request", "月份格式应为 YYYY-MM。");
  const source = dirOf(ctx, mentorId);
  if (!source) return { available: false as const };
  const { trades, holdings, posts } = load(source.dir);
  const { holdoutFrom } = personaBounds(ctx, mentorId);
  const dates = new Set<string>();
  for (const t of trades) if (t.date.startsWith(month)) dates.add(t.date);
  for (const d of holdings.keys()) if (d.startsWith(month)) dates.add(d);
  for (const d of posts.keys()) if (d.startsWith(month)) dates.add(d);
  const days: DeedDay[] = [...dates].sort().map(date => ({
    date, holdout: !!holdoutFrom && date >= holdoutFrom,
    trades: trades.filter(t => t.date === date),
    holdings: holdings.get(date) ?? null,
    posts: pickPosts(posts.get(date)),
  }));
  return { available: true as const, month, days };
}

/** 原图：只给表里登记过的图，按 sha 找，路径限制在 .local 内 */
export function mentorDeedImage(ctx: ServiceContext, mentorId: string, sha: string) {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new ServiceError("bad_request", "图片编号不正确。");
  const source = dirOf(ctx, mentorId);
  if (!source) throw new ServiceError("not_found", "这位人物还没有加工好的资料。");
  if (!source.rawImages) throw new ServiceError("not_found", "原图只在资料包里，公开版本不带图片。");
  const rel = load(source.dir).images.get(sha);
  if (!rel) throw new ServiceError("not_found", "资料里没有这张图。");
  const mime = MIME[path.extname(rel).toLowerCase()];
  if (!mime) throw new ServiceError("not_found", "这张图的格式无法显示。");
  for (const root of IMAGE_ROOTS) {
    let file: string;
    try { file = safePath(ctx, ...(root ? root.split("/") : []), ...rel.split("/")); } catch { continue; }
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    if (stat.size > MAX_IMAGE_BYTES) throw new ServiceError("bad_request", "图片太大，无法显示。");
    return { mime, data: fs.readFileSync(file).toString("base64") };
  }
  throw new ServiceError("not_found", "原图文件不在这台电脑上。");
}
