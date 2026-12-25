/**
 * 快讯打标:给每条快讯配上题材和点名个股。全是确定性匹配,不经过模型。
 *
 * 题材词表 = 当天涨停的题材(和题材页同一份题材线,连同并进去的各种写法) + 题材名单(腾讯 / 东财板块,已滤掉属性类概念)。
 * 匹配规则(写在条目上,用户看得到命中的是哪个词):
 *   - 源站给的主题(财联社 subjects)和题材词表**同名**才收,via=源站
 *   - 标题或正文里出现题材全称,via=正文;排除表里的泛词不收
 *   - 个股:源站点名的代码(财联社 / 东财)via=源站;标题或正文出现股票**全称**(至少 3 个字)via=正文
 *   - 公司名和来源名撞上的(东方财富)只认源站点名,不按正文匹配
 * 不做的:不按成分股反推题材(一只票属于几十个概念,反推会把一条消息贴满标签)。
 */

import type { FlashItem, StockTag, ThemeTag } from "../contract/news.ts";
export type { FlashItem, StockTag, ThemeTag };
export interface TagDict {
  /** 题材名(去重);越长越先匹配,命中长词后不再收被它包含的短词(「固态电池」不再另收「电池」) */
  themes: string[];
  /** 股票全称 → 六位代码 */
  names: Map<string, string>;
  /** 六位代码 → 显示用的名字(留着 ST:有没有风险警示本身就要紧) */
  codes: Map<string, string>;
}

/** 泛词:出现在快讯里几乎不说明题材 */
export const THEME_STOP = new Set([
  "融资融券", "转融券标的", "沪股通", "深股通", "标普道琼斯", "富时罗素", "MSCI中国", "QFII重仓", "基金重仓", "社保重仓", "证金持股",
  "预盈预增", "预亏预减", "业绩预增", "破净股", "低价股", "高送转", "次新股", "ST股", "国企改革", "央企改革", "专精特新", "创业板综",
  "昨日涨停", "昨日连板", "昨日触板", "大盘", "中盘", "小盘", "A股", "港股", "美股", "其他", "公告", "互动平台", "回购", "增持", "减持",
]);
/** 和来源、常用词同名的公司:只认源站点名 */
const NAME_STOP = new Set(["东方财富", "同花顺", "华尔街见闻", "财联社", "中国中免"]);

const SHORT_THEME_MIN = 2;
const NAME_MIN = 3;

export function normName(s: string): string {
  return showName(s).replace(/^\*?ST(?=[一-龥])/, "");
}
/** 去掉空格和当天的临时标记(新股 N / C、除权除息 XD / XR / DR),ST 留着 */
const showName = (s: string) => s.replace(/\s+/g, "").replace(/^(N|C|XD|XR|DR)(?=\*?(?:ST)?[一-龥])/, "");

export function buildDict(input: { themes: Iterable<string>; stocks: Iterable<[code: string, name: string]> }): TagDict {
  const themes = [...new Set([...input.themes].map((t) => t.trim()).filter((t) => t.length >= SHORT_THEME_MIN && !THEME_STOP.has(t)))]
    .sort((a, b) => b.length - a.length || a.localeCompare(b, "zh-CN"));
  const names = new Map<string, string>();
  const codes = new Map<string, string>();
  for (const [raw, nm] of input.stocks) {
    const code = String(raw).slice(-6);
    if (!/^\d{6}$/.test(code) || !nm) continue;
    const name = normName(nm);
    codes.set(code, showName(nm));
    if (name.length >= NAME_MIN && !NAME_STOP.has(name) && !names.has(name)) names.set(name, code);
  }
  return { themes, names, codes };
}

/** 在文本里找词:长词优先,被已命中长词覆盖的位置不再算短词 */
function findTerms(text: string, terms: Iterable<string>): string[] {
  const taken: [number, number][] = [];
  const hit: string[] = [];
  for (const t of terms) {
    let from = 0;
    while (true) {
      const i = text.indexOf(t, from);
      if (i < 0) break;
      const j = i + t.length;
      if (!taken.some(([a, b]) => i < b && j > a)) {
        taken.push([i, j]);
        if (!hit.includes(t)) hit.push(t);
      }
      from = i + 1;
    }
  }
  return hit;
}

/**
 * 回购、增持公告里出具贷款承诺函的银行只是出钱的一方,不是这条消息点名的个股:
 * 「北方稀土:控股股东拟增持…中国银行包头分行已出具贷款承诺函」原来把中国银行也标上,持有它的人会在「和我有关」里看到别家的增持。
 * 只在标题不是以它开头、每次提到它后面(同一行里)都紧跟着分行 / 贷款 / 承诺函时才不算。
 */
const LOAN = /贷款承诺函|专项贷款|(?:回购|增持)[^。;；]{0,16}贷款/;
const LENDS = /^[^。;；]{0,24}?(?:分行|支行|贷款|授信|承诺函)/;
export function lender(title: string, text: string, name: string): boolean {
  if (!name.endsWith("银行") || title.startsWith(name) || !LOAN.test(text)) return false;
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) if (!LENDS.test(text.slice(i + name.length, i + name.length + 30).split("\n")[0]!)) return false;
  return true;
}

type Tags = { themes: ThemeTag[]; stocks: StockTag[] };

/**
 * 同一份词典的派生物和打标结果。消息台后台每分钟把当天最多 400 条快讯整份重打一遍,
 * 词典(desk.ts 的 dictOf)一段时间内是同一个对象:按词典记住「题材集合、按长度排好的股票名」,
 * 再按快讯内容记住结果,内容没变的条目不再逐个股票名在正文里找(原来每条都要把几千个股票名重排一遍再逐个查找,
 * 网站版 2026-12-16 盘中占后台进程 CPU 的两成)。词典换了对象就整份重来,不会拿旧词典的结果。
 */
interface Derived { themeSet: Set<string>; byLen: string[]; memo: Map<string, Tags> }
const derivedOf = new WeakMap<TagDict, Derived>();
const MEMO_MAX = 4000;

function derived(dict: TagDict): Derived {
  let d = derivedOf.get(dict);
  if (!d) {
    // 股票名按长度从长到短找,避免「中国中铁」里再命中「中国铁」之类
    d = { themeSet: new Set(dict.themes), byLen: [...dict.names.keys()].sort((a, b) => b.length - a.length), memo: new Map() };
    derivedOf.set(dict, d);
  }
  return d;
}

const copyTags = (t: Tags): Tags => ({ themes: t.themes.map((x) => ({ ...x })), stocks: t.stocks.map((x) => ({ ...x })) });

export function tagItem(it: FlashItem, dict: TagDict): Tags {
  const d = derived(dict);
  const key = JSON.stringify([it.title, it.content, it.src_themes, it.src_stocks]);
  const hit = d.memo.get(key);
  if (hit) return copyTags(hit);

  const text = `${it.title}\n${it.content}`;
  const themes: ThemeTag[] = [];
  for (const s of it.src_themes) if (d.themeSet.has(s) && !themes.some((t) => t.name === s)) themes.push({ name: s, via: "源站" });
  for (const t of findTerms(text, dict.themes)) if (!themes.some((x) => x.name === t)) themes.push({ name: t, via: "正文" });

  const stocks: StockTag[] = [];
  for (const c of it.src_stocks) {
    const code = c.slice(-6);
    if (/^\d{6}$/.test(code) && !stocks.some((s) => s.code === code)) stocks.push({ code, name: dict.codes.get(code) ?? code, via: "源站" });
  }
  for (const n of findTerms(text, d.byLen)) {
    if (lender(it.title, text, n)) continue;
    const code = dict.names.get(n)!;
    if (!stocks.some((s) => s.code === code)) stocks.push({ code, name: dict.codes.get(code) ?? n, via: "正文" });
  }
  const out: Tags = { themes: themes.slice(0, 6), stocks: stocks.slice(0, 8) };
  if (d.memo.size >= MEMO_MAX) d.memo.delete(d.memo.keys().next().value!);
  d.memo.set(key, out);
  return copyTags(out);
}

// ---------------------------------------------------------------- 存档合并(跨轮去重)

const PREFIX = /^(财联社|格隆汇|智通财经|华尔街见闻)?\d{1,2}月\d{1,2}日(电|讯)?[,，:：]?/;
function bigrams(s: string): Set<string> {
  const t = s.replace(PREFIX, "").replace(/[\s\p{P}\p{S}]+/gu, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}
export function similarity(a: string, b: string): number {
  const x = bigrams(a), y = bigrams(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter++;
  return inter / (x.size + y.size - inter);
}
export const DEDUP_MINUTES = 30;
export const DEDUP_SIMILARITY = 0.5;
const tsOf = (t: string) => Date.parse(`${t.slice(0, 10)}T${t.slice(11, 19)}+08:00`);

/** 标题去掉标点空格后一模一样就算同一条;短于这个字数的不算(「快讯」「公告」这类栏目名会撞上) */
const TITLE_MIN = 8;
const plain = (t: string): string => t.normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");
/** 带小数或百分号的读数 */
const figures = (t: string): Set<number> => new Set([...t.matchAll(/\d+\.\d+|\d+(?=%)/g)].map((m) => Number(m[0])));
/** 两家的两条是不是同一篇稿子(时间差由调用方看):和取数层 news_flash.same_report 同一条规则 */
export function sameReport(a: Pick<FlashItem, "title" | "content">, b: Pick<FlashItem, "title" | "content">): boolean {
  const title = plain(a.title);
  if (title.length >= TITLE_MIN && title === plain(b.title)) return true;
  const x = a.title + a.content.slice(0, 80), y = b.title + b.content.slice(0, 80);
  if (similarity(x, y) < DEDUP_SIMILARITY) return false;
  const p = figures(x), q = figures(y);
  return p.size < 2 || q.size < 2 || [...p].some((n) => q.has(n));
}

/**
 * 把新取到的一批并进存档:同 id 的更新;不同来源、30 分钟内、`sameReport` 的算同一事件,并进早的那条。
 * 取数层 news_flash.merge 管同一轮里的,并掉的编号记在 related;这里管「上一轮已经存了、这一轮另一源才发」和
 * 「先发的那条滑出取数窗口,并掉的那条又单独回来」两种情形。
 */
const version=({title,time,source,content,url,captured_at,revised_at}:FlashItem)=>({title,time,source,content,url,captured_at:revised_at??captured_at});
/** 还有哪几家在报:不含它自己 */
const others=(own:string,...lists:string[][])=>[...new Set(lists.flat())].filter((s)=>s!==own);
/** 两边记下的并掉的编号合在一起,同一条只留一份 */
const joinRelated=(a:Pick<FlashItem,"related">,b:Pick<FlashItem,"related">)=>[...new Map([...a.related??[],...b.related??[]].map((x)=>[x.id,x] as const)).values()];
const substantive=(x:FlashItem)=>(x.title+x.content).normalize("NFKC").replace(/[\s，,。；;！!、]/gu,"");
export function mergeInto(archive: FlashItem[], incoming: FlashItem[], fetched?:string): FlashItem[] {
  const byId = new Map(archive.map((x) => [x.id, { ...x, also: [...x.also] }]));
  const list = [...byId.values()];
  for (const it of [...incoming].sort((a, b) => a.time.localeCompare(b.time))) {
    const same = byId.get(it.id);
    if (same) {
      // 正文换成了另一家写的(并进来的那家更长,或它滑出了取数窗口):不是改稿,只看标题变没变,正文留长的那份
      const swapped=(same.content_from??same.source)!==(it.content_from??it.source);
      const changed=swapped?plain(same.title)!==plain(it.title):substantive(same)!==substantive(it);
      if(changed){
        same.previous=version(same);
        same.original??=same.previous;
        same.original_time??=same.time;
        same.revised_at=fetched;
        same.revision_count=(same.revision_count??0)+1;
      }
      const time=changed?it.time:[it.time,same.time].sort()[0]!;
      const related=joinRelated(same,it),body=swapped&&same.content.length>it.content.length?same:it;
      Object.assign(same, { ...it,time,content:body.content,content_from:body.content_from,also:others(it.source,same.also,it.also),...(related.length?{related}:{}) });
      continue;
    }
    // A report already merged in a previous polling round must not become a second event.
    if(list.some(row=>row.related?.some(v=>v.id===it.id)))continue;
    const t = tsOf(it.time);
    const twin = list.find((k) => it.related?.some((v) => v.id === k.id)) ?? list.find((k) => k.source !== it.source && !k.also.includes(it.source) && Math.abs(tsOf(k.time) - t) <= DEDUP_MINUTES * 60_000 && sameReport(k, it));
    if (twin) {
      twin.related=joinRelated(twin,{related:[{id:it.id,source:it.source,url:it.url,time:it.time},...it.related??[]]}).filter((v)=>v.id!==twin.id);
      twin.also = others(twin.source, twin.also, [it.source], it.also);
      twin.important ||= it.important;
      twin.src_themes = [...new Set([...twin.src_themes, ...it.src_themes])];
      twin.src_stocks = [...new Set([...twin.src_stocks, ...it.src_stocks])];
      if (it.time < (twin.original_time??twin.time)) {twin.original=version(it);twin.original_time=it.time;}
      if (it.time < twin.time && !twin.revision_count) twin.time = it.time;
      continue;
    }
    const fresh = { ...it, also: [...it.also], ...(fetched?{captured_at:fetched}:{}) };
    byId.set(it.id, fresh);
    list.push(fresh);
  }
  return list.sort((a, b) => b.time.localeCompare(a.time));
}

/** 消息发出到封板隔了几分钟;封板在消息之前或不在同一天返回 null */
export function minutesToSeal(newsTime: string, sealHms: string | null | undefined): number | null {
  if (!sealHms || !/^\d{2}:?\d{2}:?\d{2}$/.test(sealHms)) return null;
  const s = sealHms.replace(/:/g, "");
  const seal = Date.parse(`${newsTime.slice(0, 10)}T${s.slice(0, 2)}:${s.slice(2, 4)}:${s.slice(4, 6)}+08:00`);
  const t = tsOf(newsTime);
  if (!Number.isFinite(seal) || !Number.isFinite(t) || seal < t) return null;
  return Math.round((seal - t) / 60_000);
}
