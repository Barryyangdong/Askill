/**
 * 海外产业线索：按产业链从境外媒体的行业源里筛出有关的消息，标出和哪个环节有关。
 * 取数还是 api.radarIndustry（后端 rss_news，一次一个行业）；筛选按 data/sectorNews.ts 的词表，全是字面匹配，不经过模型。
 */
import type { RadarIndustry, RadarItem } from "./api.ts";
import { SECTOR_NEWS, type NewsTerm } from "../data/sectorNews.ts";
import type { SectorChainBody } from "./sectorChain.ts";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { hasChinese } from "./headlineTranslation.ts";

export interface NewsTag { tag: string; segment: boolean }
export interface OverseasItem extends RadarItem { tags: NewsTag[] }

const DASH = "[\\s\\u2010-\\u2015-]+";
const patterns = new Map<string, RegExp>();
/** 词里的一段：全小写的不分大小写（英文标题常把每个词首字母大写），带大写的（AI、HBM、Coherent）按原样 */
const part = (s: string) => {
  const safe = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return s === s.toLowerCase() ? safe.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`) : safe;
};
/** 一个词的匹配式（写法见 data/sectorNews.ts）。不用后行断言：老一点的 Safari 不认，会让整页打不开 */
export function wordPattern(word: string): RegExp {
  const hit = patterns.get(word);
  if (hit) return hit;
  const prefix = word.endsWith("*"), raw = prefix ? word.slice(0, -1) : word;
  const p = new RegExp(`(?:^|[^\\p{L}\\p{N}])${raw.split(/[\s-]+/).map(part).join(DASH)}${prefix ? "" : "s?(?![\\p{L}\\p{N}])"}`, "u");
  patterns.set(word, p);
  return p;
}
const hits = (text: string, term: NewsTerm) => term.words.some((w) => wordPattern(w).test(text));

/**
 * 一条消息和这条链的哪些环节 / 话题有关；空数组 = 无关。
 * 标题里提到才算有关：只在摘要里顺带提一句的，拿 2026-12-25 的真实条目试过，约四十条里九成是别的事（人物上榜、论文周报）。
 * 标题已经有关的，再从摘要里补上它落在哪个环节。
 */
export function tagsOf(sectorKey: string, item: Pick<RadarItem, "title" | "summary">): NewsTag[] {
  const terms = SECTOR_NEWS[sectorKey]?.terms ?? [];
  const title = terms.filter((t) => hits(item.title, t));
  if (!title.length) return [];
  const more = item.summary ? terms.filter((t) => t.segment && !title.includes(t) && hits(item.summary!, t)) : [];
  return [...title.filter((t) => t.segment), ...more, ...title.filter((t) => !t.segment)].map(({ tag, segment }) => ({ tag, segment }));
}

/** 年终盘点、榜单、节日专题、评测、教程这类稿子：不是新发生的事，按链看时不列（「按行业全看」照列）。写法照 2026-12-25 各行业源的真实标题定 */
const FILLER = new RegExp([
  "^(?:the )?top \\d+\\b.*\\b(?:stories|articles|posts|libraries|tools|books|gifts|of 20\\d\\d)\\b",
  "\\b(?:happy holidays|merry christmas|happy new year|holiday (?:break|gift|season))\\b",
  "\\byear in review\\b|\\breview:|\\bwrapped:|\\bfavou?rites\\b|\\bguest blog|\\bpodcast|\\bwebinar",
  "(?:^|: )how to\\b",
  ": (?:january|february|march|april|may|june|july|august|september|october|november|december) 20\\d\\d$",
].join("|"), "i");
export const isFiller = (title: string): boolean => FILLER.test(title.trim());

/** 这条链看哪几个行业源；没有词表的板块返回空 */
export const feedsOf = (sectorKey: string): string[] => SECTOR_NEWS[sectorKey]?.feeds ?? [];

/** 一个行业源取完之后的样子：取到了给 data，没取到给 error */
export interface FeedResult { key: string; data?: RadarIndustry; error?: string }

export interface OverseasRead {
  /** 时间新的在前；同一条（地址或标题一样）只留一条 */
  items: OverseasItem[];
  /** 能切的全部行业（取数层给的名单） */
  list: { key: string; name: string }[];
  /** 看了几条（筛选之前；按链筛时不含中文稿） */
  seen: number;
  /** 标题提到这条链、但属于年终盘点和教程这类而没列的有几条 */
  fillers: number;
  sources_ok: number; sources_failed: number;
  /** 整个行业没取到的 */
  missing: { name: string; why: string }[];
  /** 要的行业一个都没取到时的原因：这时 items 为空不代表「没有消息」 */
  failed: string | null;
  /** 几份里最早的取到时刻 */
  generated_at: string | null;
  recent_days: number;
}

/** 博客系统自动加在摘要末尾的「The post 标题 appeared first on …」去掉（截到 300 字时后半句常常不全，按标题认） */
const summaryOf = (it: RadarItem): string | undefined => {
  const at = it.summary?.indexOf(`The post ${it.title.slice(0, 16)}`) ?? -1;
  return (at >= 0 ? it.summary!.slice(0, at).trim() : it.summary) || undefined;
};
const byTime = (a: RadarItem, b: RadarItem) => (b.time || "").localeCompare(a.time || "");

/**
 * 几个行业的结果合成一份。`sectorKey` 给了就按这条链筛（中文稿也去掉：国内媒体写的不算海外消息）；不给就原样全列。
 * 还没取完的行业不要传进来。
 */
export function mergeOverseas(got: readonly FeedResult[], sectorKey?: string): OverseasRead {
  const ok = got.flatMap((g) => (g.data ? [g.data] : []));
  const list = ok.map((g) => g.list).sort((a, b) => b.length - a.length)[0] ?? [];
  const nameOf = (key: string) => list.find((x) => x.key === key)?.name ?? key;
  const missing = got.flatMap((g) => {
    const why = g.data ? g.data.industry.error : g.error ?? "没给原因";
    return why ? [{ name: nameOf(g.key), why }] : [];
  });
  const known = new Set<string>(), items: OverseasItem[] = [];
  let seen = 0, fillers = 0;
  for (const g of ok) for (const it of g.industry.items) {
    // 订阅源里的地址是外来文本：只认 http(s)
    if (!/^https?:\/\//i.test(it.url)) continue;
    const title = it.title.trim().toLowerCase();
    if (known.has(it.url) || known.has(title)) continue;
    known.add(it.url).add(title);
    if (sectorKey && hasChinese(it.title)) continue;
    seen += 1;
    const tags = sectorKey ? tagsOf(sectorKey, it) : [];
    if (sectorKey && !tags.length) continue;
    if (sectorKey && isFiller(it.title)) { fillers += 1; continue; }
    items.push({ ...it, summary: summaryOf(it), tags });
  }
  const times = ok.map((g) => g.generated_at).filter((x): x is string => Boolean(x)).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    items: items.sort(byTime), list, seen, fillers, missing,
    failed: got.length > 0 && missing.length === got.length ? missing[0]!.why : null,
    sources_ok: ok.reduce((n, g) => n + g.sources_ok, 0), sources_failed: ok.reduce((n, g) => n + (g.industry.failedSources ?? 0), 0),
    generated_at: times[0] ?? null, recent_days: ok[0]?.recent_days ?? 3,
  };
}

/**
 * 最近一次收盘是什么时候（北京时间 YYYY-MM-DD HH:MM）：盘前看、盘中看都是上个交易日收盘，收盘后看是当天。
 * 盘面读数还没到时返回 null（不分段）。
 */
export function lastCloseOf(body: Pick<SectorChainBody, "available" | "date" | "live" | "as_of" | "days"> | undefined): string | null {
  if (!body?.available || !body.date) return null;
  const closed = !body.live || beijingText(body.as_of, "time") >= "15:00";
  const day = closed ? body.date : body.days.at(-2);
  return day ? `${day} 15:00` : null;
}

/** 按最近一次收盘分成两段：收盘以后新出的在前。没有分界时刻就是一段、没有标题 */
export function groupByClose(items: OverseasItem[], since: string | null): { title: string | null; items: OverseasItem[] }[] {
  if (!since) return [{ title: null, items }];
  return [
    { title: `${since.slice(5, 10)} 收盘以后出来的`, items: items.filter((i) => i.time > since) },
    { title: "更早的", items: items.filter((i) => i.time <= since) },
  ].filter((g) => g.items.length > 0);
}
