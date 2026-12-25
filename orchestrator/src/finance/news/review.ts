/**
 * 收盘消息复盘:当天每个涨停题材配上它对应的快讯 —— 最早一条几点出、出来后多久题材首板。
 *
 * 🔴 配对全是程序做的:快讯打上了这个题材的标签,或者点名了这个题材里今天涨停的票,就算对应;
 *    首封之前、标题就写到它的优先,没有才退到正文里顺带提到的(见 `rankOf`)。
 *    配不上的题材写「未找到对应消息」,不编、不让模型补。只陈述先后,不说消息「导致」了涨停。
 * 窗口:上一个交易日 15:00 到当天 15:00(长假之后窗口跨整个假期)。
 * 后台常备定稿前核对输入(shortline/day_inputs.ts):窗口里的快讯、当天涨停池与题材归因、词表用的题材名单、全市场报价的名字都没变就不重算。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { cachedCalendar } from "../shortline/calendar_cache.ts";
import { dayValue, registerDayValue } from "../shortline/day_inputs.ts";
import { clockOf, fetchTodayCalendar } from "../shortline/intraday.ts";
import { decorate, dictOf, marketOf, readArchive, type DeskItem } from "./desk.ts";
import { similarity, type FlashItem } from "./tag.ts";
import type { NewsReview, ThemePairing } from "../contract/news.ts";

export type { NewsReview, ThemePairing } from "../contract/news.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export function prevWeekday(day: string): string {
  let d = shift(day, -1);
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = shift(d, -1);
  return d;
}

/**
 * 上一个交易日:长假、调休按交易日历数,按工作日数会把窗口从假期中间切开、漏掉收盘那晚的消息。
 * 日历只列近一个月;更早的日子不在里面,退回上一个工作日。known=false = 日历这次没取到,结果是估的。
 */
export async function prevTradingDay(ctx: ServiceContext, day: string, signal: AbortSignal, now = new Date()): Promise<{ prev: string; known: boolean }> {
  const { day: today, hm } = clockOf(now), root = ctx.dataRoot;
  if (!cachedCalendar(root, today, hm)) await fetchTodayCalendar(ctx, today, fetchEndpoint, signal);
  const dates = cachedCalendar(root, today, hm)?.tradingDates ?? [];
  return { prev: dates.filter((d) => d < day).at(-1) ?? prevWeekday(day), known: dates.length > 0 };
}

const tsOf = (t: string) => Date.parse(`${t.slice(0, 10)}T${t.slice(11, 19)}+08:00`);
/**
 * 最早一条消息比首封早几分钟。前一晚、周末的消息也算(tag.ts 的 minutesToSeal 把封板按消息那天算,只能比同一天的)。
 * 在首封之后、或首封时间没取到 = null。
 */
function leadMinutes(newsTime: string, day: string, seal: string | null): number | null {
  if (!seal || !/^\d{2}:\d{2}:\d{2}$/.test(seal)) return null;
  const gap = tsOf(`${day} ${seal}`) - tsOf(newsTime);
  return Number.isFinite(gap) && gap >= 0 ? Math.round(gap / 60_000) : null;
}

// 收评、早报、龙虎榜汇总和盘面播报:写的是已经发生的走势、一条里点名一串票,
// 拿来配题材只会把「事后总结」当成「事前消息」。配对时不算它们,点名超过 3 只票的也不按个股配。

/** 早报、收评、涨停汇总这类一条装很多件事的稿子 */
export const RECAP = /收评|午评|早评|午间(?:收盘|收评|新闻精选|涨停)|(?:早|晚|午)间新闻精选|复盘|早报|午报|晚报|早餐|整点回顾|要闻\d+条|要闻一览|你需要知道|投资日历|大事提醒|龙虎榜|一览|汇总|舆情热点|涨停分析|涨停原因|竞价看龙头|新闻联播|半日|盘前要闻|侃股|价格周报|需关注财经事件|重点关注财经事件|商品期货(?:夜盘)?(?:开盘|收盘)|期市夜盘|夜盘(?:部分)?(?:开盘|收盘)|夜盘期货|【?盘中宝/;
const TAPE = /(?:板块|概念|概念股|方向|题材|赛道|股).{0,14}(?:拉升|走强|走弱|走高|走低|活跃|回升|反弹|调整|下挫|跳水|异动|回落|大涨|大跌|领涨|领跌|爆发|集体)|(?:直线|触及|一字|双双|20cm|开盘)?(?:涨停|跌停)(?!原因|分析)|\d+连板/;
const A_INDEX = /(?:沪指|上证指数|深成指|创业板指|科创50|北证50|三大指数|A股|两市|沪深京?)/;
const MOVE = /涨|跌|高开|低开|开盘|收盘|收涨|收跌|放量|缩量|成交额|翻红|翻绿|拉升|跳水/;
const OVERSEAS_MARKET = /美股|纳指|纳斯达克|标普|道指|道琼斯|费城半导体|日经|KOSPI|恒生|恒指|港股|台股|加权指数|欧股|斯托克|DAX|富时|MSCI|中概股|盘前|盘后|股指期货|国债收益率|美债|非农|美元指数/;
const COMMODITY = /期货|主力合约|原油|布油|WTI|COMEX|LME|伦铜|沪铜|金价|银价|黄金|白银|铁矿|螺纹|焦煤|碳酸锂价|多晶硅期|美元\/桶|美元\/盎司|元\/吨/;
const POLICY_ACT = /印发|出台|发布.{0,24}(?:意见|方案|通知|办法|规划|规则|目录|指引|标准|措施|条例)|指导意见|行动方案|实施细则|征求意见稿|批复|获批|审议通过|部署|推出.{0,10}措施|支持.{0,12}(?:发展|建设)|调整.{0,10}(?:政策|税率|目录)|加强.{0,14}(?:监管|调节)/;
const COMPANY = /^(?:\*?ST)?[一-龥A-Za-z]{2,10}[：:]/;
const ETF_AD = /ETF[^，。]{0,14}(?:涨|跌|成交|易方达|华夏|鹏华|永赢|南方|富国|嘉实)|聚焦硬科技|相关ETF/;
/** 一眼看得出的盘面回顾和播报:上面那类汇总稿,A 股指数、板块的涨跌播报;说美股、港股这些外围的不在里面 */
const plainTape = (t: string): boolean => RECAP.test(t) || (!(OVERSEAS_MARKET.test(t) && !A_INDEX.test(t))
  && ((A_INDEX.test(t) && MOVE.test(t) && !POLICY_ACT.test(t)) || (TAPE.test(t) && !COMPANY.test(t) && !COMMODITY.test(t) && t.length <= 42) || (ETF_AD.test(t) && MOVE.test(t))));
/**
 * 上面没认出来的盘面播报和盘面回顾。它们写的是已经发生、正在发生的走势(常和封板同一分钟),不是事前消息;
 * 上面认得保守(长标题、没带涨跌字样的不算),这张表要的是「消息在前、封板在后」,所以再认一遍:
 * - 「XX 概念股盘初冲高」「半导体芯片股盘初拉升,甲、乙涨停…」:板块 / 概念 / 某某股 + 走势;「触及涨停」「直线涨停」;
 * - 「连板股分析:…」、主力资金和资金流向播报;
 * - 指数行情播报(「恒指收涨 1.63%」):哪个市场的都算;
 * - 源站自己标了「盘面直播」栏目的。
 * 不在里面的:「某产品出厂价涨超 10%」「某某科技:已与…达成合作」这类产业、公司消息;
 * 美股、港股的板块异动(「美股稀土板块走强」)——隔夜外盘映射是短线常说的消息面,留着;
 * 标题后面带「概念股梳理」的盘前稿——前半句是真消息。
 */
const WHEN = "(?:盘初|早盘|午后|尾盘|盘中|开盘|持续|再度|震荡|异动|集体|全线|快速|短线|继续|反复|局部|延续)";
const MOVED = "(?:冲高|走高|拉升|走强|走弱|走低|异动|跳水|下挫|活跃|回落|反弹|爆发|大涨|大跌|领涨|领跌|涨势|跌势|强势|弱势)";
const TAPE_MORE = new RegExp(`(?:板块|概念股?|方向|题材|赛道|[\\u4e00-\\u9fa5A-Za-z]{2,8}股)${WHEN}{0,3}${MOVED}|(?:触及|直线)(?:涨停|跌停)|(?:涨停|跌停)潮`);
const DIGEST = /^连板股分析|主力资金|资金净(?:流入|流出|买入|卖出)|净(?:流入|买入)居前/;
/** 只认开头:「大港股份」里也有「港股」两个字 */
const ABROAD = /^(?:隔夜|昨夜)?(?:美股|港股|中概股?|欧股|日股|韩股|台股)/;
const INDEX_CLOSE = /(?:指数?|恒指|纳指|道指|标普|日经)[^，。；]{0,8}?(?:收涨|收跌|收高|收低|高开|低开)/;
/**
 * 股价已经涨了才发的公司公告:「某某:连续 3 个交易日涨幅偏离值累超 20%」「2连板某某:公司无相关业务」。
 * 说的是已经发生的走势,多半是出来撇清关系,拿来当「事前消息」正好说反。
 */
const OWN_MOVE = /偏离值|累计偏离|(?:交易|股价)异常波动|交易风险|^[一二两三四五六七八九十\d]+(?:连板|天[一二两三四五六七八九十\d]+板)[^：:]{2,10}[：:]/;
/** 国内场内基金的宣传稿:「金融科技ETF易方达+4.72%」「纳指科技ETF(159509)涨超5%」。隔夜美股的行业 ETF 不带基金公司名和代码,留着 */
const FUND_AD = /ETF(?:易方达|华夏|鹏华|永赢|南方|富国|嘉实|广发|博时|华宝|国泰|华富|华泰柏瑞|招商|天弘|汇添富|工银|银华|华安|平安|景顺|大成|万家|国联安|建信|海富通|兴业|方正|中银|浦银|西部利得|东财|泰康|融通|[（(]\d{6})/;
/**
 * 公司出来撇清的:「某某:公司目前没有机器人产品」「某某:相关收入占比极低」。和题材同一个词、意思正好相反,不能当它的对应消息。
 * 只认「公司名:」开头、说的是没有这项业务或占比很小的;「天融信:公司已做好后量子密码业务布局」不在里面。
 */
const DENIAL = /^[^：:]{2,12}[：:].*?(?:(?:暂无|并无|尚无|均无|没有|暂未|尚未|未曾|不涉及|未涉及|无(?=相关|直接|任何|实质|业务))[^，。；]{0,20}(?:业务|产品|服务|合作|布局|订单|收入|计划|往来|关系)|(?:占比|比例|比重)[^，。；]{0,4}(?:极低|很低|较低|极小|很小|较小|不到|不足))/;
const isAfterFact = (it: Pick<FlashItem, "title" | "src_themes">) => plainTape(it.title)
  || it.src_themes.includes("盘面直播") || OWN_MOVE.test(it.title) || DENIAL.test(it.title) || FUND_AD.test(it.title) || (TAPE_MORE.test(it.title) && !ABROAD.test(it.title)) || DIGEST.test(it.title) || INDEX_CLOSE.test(it.title);
const recap = (it: DeskItem) => isAfterFact({ title: it.title, src_themes: it.themes.filter((t) => t.via === "源站").map((t) => t.name) });
/**
 * 按源站原样的那条再认一遍事后总结。打完标签的条目只留词表里的题材,源站自己的栏目记号(财联社的「盘面直播」)就丢了,
 * 「连板股分析:…走出 5 连板」这种前一天收盘后的盘面回顾会被当成第二天的事前消息、还算出「早十几个小时」。
 */
export const afterTheFact = (raw: FlashItem[]): Set<string> => new Set(raw.filter(isAfterFact).map((it) => it.id));

/** 页面那一栏在手机上大约只露出这么多字:这个词排在更后面的,等于看不到 */
const HEAD = 20;
const SENTENCE = /[。；;！？!?\n]|(?=[①②③④⑤⑥⑦⑧⑨⑩])/;
/** 只在逗号处起头:冒号、书名号前面常是公司名、栏目名(「某某科技:已与…达成合作」),从那里切会把是谁说的切掉 */
const CLAUSE = ["，", ","];
/** 一段话里提到这个词的那一句;词在这一句里也排得很后时,从它前面最近的逗号起 */
function near(text: string, word: string): string | undefined {
  const s = text.split(SENTENCE).map((x) => x.replace(/^[①②③④⑤⑥⑦⑧⑨⑩\s]+/, "").trim()).find((x) => x.includes(word));
  if (!s) return undefined;
  const at = s.indexOf(word);
  const from = at > HEAD ? Math.max(...CLAUSE.map((c) => s.lastIndexOf(c, at))) + 1 : 0;
  // 从句子中间起的前面加省略号:主语在前半句,别让人以为这就是整句
  const out = `${from > 0 ? "…" : ""}${s.slice(from).trim()}`;
  return out.length > 90 ? `${out.slice(0, 90)}…` : out;
}
/**
 * 页面上代替标题显示的那一句:标题开头没提到这个词时给(一条快讯讲几件事时,标题往往是另一件;
 * 长标题里排在后半句的,截断以后也看不到)。标题开头就有的不给。
 */
function quoteOf(it: DeskItem, word: string): string | undefined {
  if (!word) return undefined;
  const at = it.title.indexOf(word);
  if (at >= 0 && at <= HEAD) return undefined;
  const q = (at > HEAD ? near(it.title, word) : undefined) ?? near(it.content, word);
  return q && q !== it.title ? q : undefined;
}

/** 一个题材最多留几条消息 */
const PER_THEME = 5;
/** 标题像到这个程度的算同一条:同一条常发两三遍,只差标点、语序或一两个字(「启动筹建」「启动建设」) */
const SAME_TITLE = 0.7;
/** 标题开头说的是谁:「某某公司：…」取冒号前,没有冒号的取前四个字。开头不同的写法再像也是两件事(几家公司同一天发一样格式的公告) */
const headOf = (title: string) => /^([^：:]{2,12})[：:]/.exec(title)?.[1] ?? title.replace(/[\s\p{P}\p{S}]+/gu, "").slice(0, 4);
/** 从早到晚留几条,同一条只留最早的:一个题材就这几个位置,重复的会把别的消息挤掉 */
function earliestDistinct<T extends { it: DeskItem }>(rows: T[]): T[] {
  const kept: T[] = [];
  for (const row of rows) {
    if (kept.length >= PER_THEME) break;
    if (!kept.some((k) => headOf(k.it.title) === headOf(row.it.title) && similarity(k.it.title, row.it.title) >= SAME_TITLE)) kept.push(row);
  }
  return kept;
}

const LATIN = /[A-Za-z]/;
/** 标题里写没写到这个词。英文打头的词前面不能还连着字母:「OpenAI安全主管」说的不是「AI安全」;「聊天机器人」是软件,不是机器人这条线 */
function inTitle(full: string, word: string): boolean {
  const title = full.replaceAll("聊天机器人", "");
  for (let i = title.indexOf(word); i >= 0; i = title.indexOf(word, i + 1)) if (!LATIN.test(word[0]!) || !LATIN.test(title[i - 1] ?? "")) return true;
  return false;
}
/** 栏目导语:「【风口研报·公司】…这家公司…」「【公告全知道】甲+乙+丙!…」。不点名、一句话串好几个题材,有正经消息时不拿它打头 */
const COLUMN = /^【[^】]{2,16}】/;
/**
 * 一个题材用哪一档消息,只留最要紧的那一档(0 最要紧)。先分前后:发在首封之前的先于之后的(首封时间没取到的不分);再分三档:
 * 0 标题就写到它,或点名了它今天涨停的票;1 标题写到它的栏目导语;2 正文里顺带提一句。
 * 点名了票、但整条只提到别的题材的算顺带:2026-12-24 智微智能新设智算公司,这只票也在机器人这条线里,可这条讲的是算力。
 * 原来是谁早用谁:2026-12-21「网络安全」涨停 20 只,露出来的是「香港银行同业结算公司网站已恢复正常」(正文带了一句网络安全),
 * 隔夜「美国网络安全股上涨,派拓网络创历史新高」反而排在后面看不到。
 */
const rankOf = (level: 0 | 1 | 2, before: boolean): number => (before ? 0 : 3) + level;

export function pairThemes(items: DeskItem[], market: Awaited<ReturnType<typeof marketOf>>, day: string, minLimitUp = 1, aside: ReadonlySet<string> = new Set()): ThemePairing[] {
  return market.hot.filter((h) => h.limit_up >= minLimitUp).map((h) => {
    const t = market.themes.get(h.name);
    const codes = new Set(t?.codes ?? []);
    const firstSeal = t?.first_seal ?? null;
    const found = items
      .filter((it) => !aside.has(it.id) && !recap(it))
      .map((it) => {
        // 说的是这条线里的哪种写法就按那个词找原句(「机器人」这条线的消息,正文里写的可能是「人形机器人」)
        const words = it.themes.map((x) => x.name).filter((name) => name === h.name || market.lineOf?.(name) === h.name).sort((a, b) => Number(b === h.name) - Number(a === h.name));
        const names = it.stocks.length <= 3 ? it.stocks.filter((s) => codes.has(s.code)).map((s) => s.name) : [];
        const word = words.find((w) => inTitle(it.title, w)), name = names.find((n) => it.title.includes(n));
        const level = word ? (COLUMN.test(it.title) ? 1 : 0) : name && !COLUMN.test(it.title) && (words.length || !it.themes.length) ? 0 : 2;
        const rank = rankOf(level, !firstSeal || leadMinutes(it.time, day, firstSeal) !== null);
        if (word) return { it, via: "题材" as const, word, rank };
        if (name) return { it, via: "个股" as const, word: name, rank };
        return words.length ? { it, via: "题材" as const, word: words[0]!, rank } : names.length ? { it, via: "个股" as const, word: names[0]!, rank } : null;
      })
      .filter((x): x is { it: DeskItem; via: "题材" | "个股"; word: string; rank: number } => x !== null);
    const best = Math.min(...found.map((x) => x.rank));
    const news = found.filter((x) => x.rank === best).sort((a, b) => a.it.time.localeCompare(b.it.time));
    const earliest = news[0]?.it.time ?? null;
    return {
      name: h.name, limit_up: h.limit_up, first_seal: firstSeal,
      members: [...codes].slice(0, 5).map((code) => { const z = market.pool.get(code); return { code, name: z?.name ?? market.quotes.get(code)?.name ?? code, first_seal: z?.first_seal ?? null }; }),
      news: earliestDistinct(news).map(({ it, via, word }) => {
        const quote = quoteOf(it, word);
        return { id: it.id, time: it.time, title: it.title, source: it.source, url: it.url, via, ...(quote ? { quote } : {}) };
      }),
      earliest,
      lead_min: earliest ? leadMinutes(earliest, day, firstSeal) : null,
    };
  });
}

/** 一段时间里的快讯存档。存档一天一个文件,逐天读:周末、长假也有消息(消息解读也用这一个) */
export function archiveBetween(ctx: Pick<ServiceContext, "dataRoot">, from: string, to: string): FlashItem[] {
  const raw = [];
  for (let d = from.slice(0, 10); d <= to.slice(0, 10); d = shift(d, 1)) raw.push(...readArchive(ctx, d));
  return raw.filter((x) => x.time > from && x.time <= to);
}
const windowOf = (prev: string, day: string) => ({ from: `${prev} 15:00:00`, to: `${day} 15:00:00` });
/** 窗口里的快讯(存档里上一个交易日 15:00 到当天 15:00 的条目) */
function windowItems(ctx: Pick<ServiceContext, "dataRoot">, prev: string, day: string): FlashItem[] {
  const { from, to } = windowOf(prev, day);
  return archiveBetween(ctx, from, to);
}
registerDayValue("news_window", (ctx, a) => windowItems(ctx, String(a.prev), String(a.day)));
// 日历没取到时记一个每次都不同的值:这份不能当「输入没变」一直续着,下一轮重算、日历取到了窗口就对
registerDayValue("news_calendar_missing", () => performance.now());

export async function newsReview(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<NewsReview> {
  const today = clockOf(new Date()).day;
  const day = query.date ?? today;
  if (!DAY.test(day) || day > today) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD,且不能是未来的日子");
  const { prev, known } = await prevTradingDay(ctx, day, signal);
  if (!known) dayValue(ctx, "news_calendar_missing", {});
  const { from, to } = windowOf(prev, day);
  const inWindow = dayValue<FlashItem[]>(ctx, "news_window", { prev, day });
  const market = await marketOf(ctx, day, signal);
  const notes = [...market.notes];
  if (!known) notes.push("交易日历没取到，窗口起点按上一个工作日估的，长假前后可能偏晚");
  if (!inWindow.length) notes.push("这段时间的快讯没有存下（只存工作台开着时取到的），所以下面每个题材都配不上");
  const items = decorate(inWindow, dictOf(ctx, day, market), market);
  const themes = pairThemes(items, market, day, 1, afterTheFact(inWindow));
  const coverage = inWindow.reduce<string | null>((m, x) => (!m || x.time < m ? x.time : m), null);
  if (coverage && coverage > `${prev} 20:00:00`) notes.push(`存档从 ${coverage.slice(5, 16)} 起，更早的消息没存到`);
  return { day, window: { from, to }, coverage_from: coverage, themes, matched: themes.filter((t) => t.news.length).length, notes };
}

/**
 * 收盘消息复盘「齐了」(可以进数据仓):是给那一天的,而且没有任何缺口说明 ——
 * 涨停池、涨停原因都取到了,窗口里有快讯存档,存档从上一个交易日晚上 20:00 以前就开始了(整段窗口都存到了)。
 * 有缺口的(比如那晚电脑没开、快讯没存到)是尽力版:只有后台补数算出的才先存一阵,到期再看能不能补上。
 */
export function newsReviewComplete(result: unknown, query: Record<string, string>): boolean {
  const r = result as Partial<NewsReview> | null;
  return !!r && typeof r === "object" && r.day === query.date && Array.isArray(r.notes) && r.notes.length === 0 && Array.isArray(r.themes);
}
