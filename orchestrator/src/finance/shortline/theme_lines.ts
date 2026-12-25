/**
 * 题材线（纯函数，有单测）：把同一条线的涨停原因标签并起来，一只票在一条线里只数一次。
 *
 * 为什么要并：涨停原因是源站编辑写的原文，同一条线有十几种写法。2026-12-24 这一天：人形机器人 19 只、机器人零部件 4 只、
 * 机器人概念 2 只，还有机器人轴承、机器人减速器、宇树机器人……各 1 只。逐个标签排名，主线被拆碎、同一条线的分支被当成次线，
 * 当天 3 板的最高标（原因写的是「机器人关节模组壳体」）不在主线里。并起来是机器人 36 只，占当天涨停的 58%。
 *
 * 规则先看名字，再看票：
 * 1. 一个标签是另一个标签的开头或结尾（「回购」和「股份回购」、「机器人」和「人形机器人」），算同一条线，线名取短的那个；
 *    和资讯里认题材用同一条规则（kinTheme，「消费」「科技」这类泛词只认一模一样）。
 * 2. 没有哪个标签单独叫这个词，但有标签拿它开头、另有标签拿它结尾（「机器人零部件」和「人形机器人」），也算同一条线，线名取这个词；
 *    至少三个字，不认「零部件」「新能源」这类两头都能接的类别词，并起来不到两只票的不算。
 *    四个以上汉字（或字母数字）相同的开头或结尾，两个标签就算（「后量子密码」和「抗量子密码」是一回事的两种写法，并成「量子密码」）。
 * 3. 两条线的名字带同一个词（至少两个字，不认泛词），票也重合（至少 2 只，占小的那条四分之一以上），并成一条
 *    （2026-12-21 的「数据安全」「网络安全」「信息安全」是同一批票的几种写法）。只重名、不重票的不并。
 * 4. 名字对不上、说的是同一件事的写在 SAME_AS 里，只收拿真实名单核过的。
 * 5. 一条线的标签全在另一条线里（「人形机器人」「人形机器人丝杠」都在「机器人」里），不单列。
 *
 * 另记一层关系 inside：一条线当天的票全部同时在另一条更大的线里（「减速器」7 只的原因里都带机器人）。
 * 这样的线照样能点开看，但不占排行的位置、不参与主线排名 —— 不然同一批票会在排行里出现好几次。
 *
 * 页面（复盘首屏、题材页、看板、公开复盘页）和 AI 复盘的资料都从这里数，说的主线是同一条。这个文件只带 kin.ts 一个依赖，页面直接引用。
 */
import { kinTheme } from "../news/kin.ts";

/** 连板天梯（cn_shortline_board_ladder）里数题材线用到的几项 */
export interface LadderStockView { code: string; name: string; boards: number; label?: string; first_seal?: string | null; broken_times?: number | null; tags?: readonly string[] }
export interface LadderView {
  available: boolean; total_limit_up?: number; prev_available?: boolean;
  /** false = 涨停原因没取到；reason_missing = 没有涨停原因的沪深涨停股 */
  reason_available?: boolean; reason_missing?: readonly string[];
  levels?: readonly {
    boards: number; stocks: readonly LadderStockView[];
    /** 昨天的票今天没接上的，和今天去哪了 */
    fell?: readonly { code: string; name: string; outcome: string; ret: number | null }[];
  }[];
}

export interface LineStock { code: string; name: string; boards: number; first: string | null; tags: string[] }
/** 一个交易日的涨停股和各自的涨停原因标签。available=false：这天的涨停池或原因没取到；unknown：没有涨停原因的沪深涨停股只数 */
export interface LineDay { date: string; available: boolean; unknown: number; total: number; stocks: LineStock[] }

export interface ThemeLine {
  name: string;
  /** 并进来的涨停原因标签（窗口内出现过的），单个标签的线就是它自己 */
  tags: string[];
  /** kin = 线名本身是一个标签，其余拿它开头或结尾；word = 线名是这些标签共有的词；shared = 名字带同一个词、票也重合的几条合起来；single = 单个标签 */
  how: "kin" | "word" | "shared" | "single";
}

/** 一条线（或一个标签）在某一天的事实 */
export interface LineFacts {
  count: number; codes: string[];
  firstBoards: number; consecBoards: number; highest: number;
  /** 板数最高的几只，同板数首封早的在前 */
  leaders: LineStock[];
  /** 最早首封 */
  first: string | null;
  /** 并进来的各个标签这天各有几只（降序，只列有涨停的） */
  parts: { tag: string; count: number }[];
}

/** 排行里的一行 */
export interface LineRow {
  /** 线名 */
  tag: string;
  /** 每天的涨停只数、名次、最高板，和窗口的日子一一对应；null = 那天没取到或说不准（不是 0）。公司自己的事没有名次 */
  series: (number | null)[]; ranks: (number | null)[]; highest: (number | null)[];
  today: number; total: number; active_days: number; top3_days: number;
  streak: number; streak_partial: boolean; status: string; first_day: string | null;
  /** 今天板数最高的几只（名字） */
  members: string[];
  how: ThemeLine["how"];
  parts: { tag: string; count: number }[];
  /** 这条线当天的票全部同时在哪条更大的线里 */
  inside?: string;
  /** 占当天全部涨停的比例；当天总数没取到为空 */
  share: number | null;
  /** 公司事件、属性类的原因（收购、定增、回购、业绩……）：是个股各自的事，不算一个方向 */
  event: boolean;
  /** 当天板数最高的几只（同板数首封早的在前） */
  leaders: { code: string; name: string; boards: number; first: string | null }[];
  /** 前一个交易日几只；没有前一天、或那天没取到为空 */
  prev: number | null;
  /** 今天、昨天都不到 2 只：零星一只，排行里默认收起 */
  minor: boolean;
}

const size = (s: string) => [...s].length;
/** 排序用的中文比较。一次打开要比几万次，比较器只建一个（每次 localeCompare 都重新查一遍，手机上看得出来） */
const zh = new Intl.Collator("zh-CN").compare;
/** 两头都能接的类别词：「机器人零部件」和「汽车零部件」不是一条线 */
const GENERIC = ["零部件", "结构件", "供应链", "产业链", "新材料", "新能源", "一体化", "国产化", "解决方案"];
const generic = new Set(GENERIC);
/** 名字都带这个词，也说明不了是一个方向（「量子科技」和「金融科技」） */
const LOOSE = new Set(["AI", "概念", "科技", "技术", "智能", "电子", "材料", "设备", "服务", "系统", "产品", "业务", "制造", "工程", "应用", "数据", "消费", "国产", "中国", "高端", "新型"]);
/** 几条线算同一个方向：至少这么多只票重合，而且占小的那条这么多（2026-12-11 至 12-24 逐日核过：1 只会把「AI医疗」「两岸医疗」并到一起，2 只没有误并） */
const SHARED_MIN = 2, SHARED_RATIO = 0.25;
/** 合起来以后固定用的叫法，免得窗口往后挪一天名字就换一个；不在里面的用票最多的那条 */
const PREFERRED = new Set(["网络安全", "量子科技", "机器人"]);
/** 说的是一件事、字面上看不出来的叫法 → 归到哪条线。只收圈里通行、不会有争议的 */
const SAME_AS: readonly [string, string][] = [["具身智能", "机器人"]];
const sameAs = (name: string) => SAME_AS.find(([word]) => name.startsWith(word) || name.endsWith(word))?.[1];
/** 公司自己的事和属性，不是方向（「重组蛋白」是药，不是重组） */
const EVENT = /收购|出售|并购|重组(?!蛋白|人|胶原|疫苗|凝血)|定增|回购|增持|减持|摘帽|风险警示|业绩|预增|扭亏|净利|季报|年报|中标|订单|补助|转让|控制权|实控人|股东|股权|分红|送转|解禁|投产|扩产|融资|注资|持股|参股|过会|协议|合作|央企|国企|国资/;
export const isEventLine = (name: string) => EVENT.test(name);

export const LINE_RULE =
  "涨停原因来自同花顺涨停揭秘，按「+」拆成标签。名字开头或结尾是同一个词的标签并成一条线（「人形机器人」「机器人零部件」「机器人概念」并成「机器人」），一只票在一条线里只数一次；「消费」「科技」这类泛词不并。名字带同一个词、又有 2 只以上是同一批票的，也并成一条（「网络安全」「数据安全」「AI安全」）；「具身智能」归到「机器人」。一条线的票如果全部同时在另一条更大的线里，不单独排名。收购、定增、回购、业绩、央企这类公司自己的事和属性不算方向，不排主线。";

/** 主线的门槛：够 MAIN_MIN 只，或者够 MAIN_FEW 只且占当天涨停 MAIN_SHARE 以上。复盘、题材两页都用这一条 */
export const MAIN_MIN = 5, MAIN_FEW = 3, MAIN_SHARE = 0.1;
export const isMain = (count: number, share: number | null | undefined) => count >= MAIN_MIN || (count >= MAIN_FEW && share != null && share >= MAIN_SHARE - 1e-9);

/** 这天的名单没有 */
export const missingDay = (date: string): LineDay => ({ date, available: false, unknown: 0, total: 0, stocks: [] });

/** 连板天梯 → 这一天的涨停股和标签 */
export function lineDayOf(date: string, ladder: LadderView | null | undefined): LineDay {
  if (!ladder?.available || ladder.reason_available === false) return { date, available: false, unknown: 0, total: ladder?.total_limit_up ?? 0, stocks: [] };
  const stocks = (ladder.levels ?? []).flatMap(level => level.stocks.map(s => ({
    code: s.code, name: s.name, boards: s.boards || level.boards || 1, first: s.first_seal || null, tags: [...s.tags ?? []],
  })));
  return { date, available: true, unknown: ladder.reason_missing?.length ?? 0, total: ladder.total_limit_up ?? stocks.length, stocks };
}

function add<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
  const set = map.get(key);
  if (set) set.add(value); else map.set(key, new Set([value]));
}

/** 两个名字共有的开头或结尾（取长的），至少两个字；没有、或只是泛词为空 */
function sharedWord(a: string, b: string): string {
  const x = [...a], y = [...b], most = Math.min(x.length, y.length);
  let head = 0, tail = 0;
  while (head < most && x[head] === y[head]) head++;
  while (tail < most && x.at(-1 - tail) === y.at(-1 - tail)) tail++;
  const word = head >= tail ? x.slice(0, head).join("") : x.slice(x.length - tail).join("");
  return size(word) >= 2 && !LOOSE.has(word) && !generic.has(word) ? word : "";
}

/** 名字带同一个词、票也真的重合的几条线，是同一个方向的几种叫法，合成一条 */
function joinShared(lines: ThemeLine[], vocab: ReadonlyMap<string, ReadonlySet<string>>): ThemeLine[] {
  const big = lines.flatMap(line => {
    if (isEventLine(line.name)) return [];
    const stocks = new Set<string>();
    for (const t of line.tags) for (const code of vocab.get(t) ?? []) stocks.add(code);
    return stocks.size >= SHARED_MIN || sameAs(line.name) ? [{ line, stocks }] : [];
  }).sort((a, b) => b.stocks.size - a.stocks.size || zh(a.line.name, b.line.name));
  const host = big.map((_, i) => i);
  const top = (i: number): number => host[i] === i ? i : top(host[i]!);
  // 按票数排过，序号小的票多：名字随它
  const join = (i: number, j: number) => { const x = top(i), y = top(j); host[Math.max(x, y)] = Math.min(x, y); };
  // 有共有词的，开头或结尾两个字一定相同：按这两个字分好堆，只在堆里比
  const piles = new Map<string, number[]>();
  big.forEach(({ line }, j) => {
    const cs = [...line.name], b = big[j]!;
    for (const key of [`${cs.slice(0, 2).join("")}…`, `…${cs.slice(-2).join("")}`]) {
      const pile = piles.get(key);
      for (const i of pile ?? []) {
        const a = big[i]!;
        if (!sharedWord(a.line.name, line.name)) continue;
        let both = 0;
        for (const code of b.stocks) if (a.stocks.has(code)) both++;
        if (both >= SHARED_MIN && both >= b.stocks.size * SHARED_RATIO) join(i, j);
      }
      if (pile) pile.push(j); else piles.set(key, [j]);
    }
    const same = sameAs(line.name), into = same ? big.findIndex(x => x.line.name === same) : -1;
    if (into >= 0) join(into, j);
  });
  const joined = new Map<ThemeLine, ThemeLine[]>();
  big.forEach((b, i) => { const into = big[top(i)]!.line; joined.set(into, [...(joined.get(into) ?? []), b.line]); });
  const gone = new Set([...joined].flatMap(([into, all]) => all.filter(l => l !== into)));
  const weight = (t: string) => vocab.get(t)?.size ?? 0;
  return lines.filter(l => !gone.has(l)).map(l => {
    const all = joined.get(l);
    if (!all || all.length < 2) return l;
    const tags = [...new Set(all.flatMap(x => x.tags))].sort((a, b) => weight(b) - weight(a) || zh(a, b));
    return { name: all.find(x => PREFERRED.has(x.name))?.name ?? l.name, tags, how: "shared" as const };
  });
}

/** 窗口内出现过的标签 → 线。vocab：标签 → 窗口内带这个标签的股票 */
export function groupTags(vocab: ReadonlyMap<string, ReadonlySet<string>>): ThemeLine[] {
  const chars = new Map([...vocab.keys()].map(t => [t, [...t]] as const));
  const tags = [...vocab.keys()].sort((a, b) => chars.get(a)!.length - chars.get(b)!.length || zh(a, b));
  // 规则 1：短的是长的开头或结尾。direct[s] = 直接拿 s 开头或结尾的更长（或一样长、只差末字）的标签。
  // 不两两比较（十天的窗口有上千个标签，手机上会卡一下）：从长的这头切出每个开头、结尾去查有没有这个标签；算不算仍由 kinTheme 说了算
  const direct = new Map<string, string[]>();
  const link = (s: string, l: string) => {
    if (s === l || generic.has(s) || !kinTheme(s, l)) return;
    const list = direct.get(s);
    if (!list) direct.set(s, [l]); else if (!list.includes(l)) list.push(l);
  };
  const stems = new Map<string, string[]>();
  for (const l of tags) {
    const cs = chars.get(l)!;
    for (let n = 2; n < cs.length; n++) for (const s of [cs.slice(0, n).join(""), cs.slice(-n).join("")]) if (vocab.has(s)) link(s, l);
    const stem = `${cs.length}:${cs.slice(0, -1).join("")}`, peers = stems.get(stem);
    if (!peers) stems.set(stem, [l]); else { for (const p of peers) { link(p, l); link(l, p); } peers.push(l); }
  }
  // 往下带：「机器人」带上「人形机器人」，也就带上「人形机器人丝杠」
  const closure = (roots: Iterable<string>) => {
    const seen = new Set<string>(), queue = [...roots];
    while (queue.length) {
      const t = queue.pop()!;
      if (seen.has(t)) continue;
      seen.add(t);
      queue.push(...(direct.get(t) ?? []));
    }
    return seen;
  };
  const families: { name: string; tags: Set<string>; how: "kin" | "word" }[] = [];
  for (const s of direct.keys()) families.push({ name: s, tags: closure([s]), how: "kin" });
  // 规则 2：有标签拿它开头、另有标签拿它结尾的词
  const heads = new Map<string, string[]>(), tails = new Map<string, string[]>();
  const put = (map: Map<string, string[]>, word: string, t: string) => { const list = map.get(word); if (list) list.push(t); else map.set(word, [t]); };
  for (const t of tags) {
    const cs = chars.get(t)!;
    for (let n = 3; n < cs.length; n++) { put(heads, cs.slice(0, n).join(""), t); put(tails, cs.slice(-n).join(""), t); }
  }
  for (const word of new Set([...heads.keys(), ...tails.keys()])) {
    const starts = heads.get(word) ?? [], ends = tails.get(word) ?? [];
    if (starts.length + ends.length < 2) continue; // 绝大多数开头、结尾只有一个标签用
    // 四个以上汉字（「量子密码」）或四个以上字母数字（「DeepSeek」）；「AI智能」这种拼起来的泛词不算
    const same = /^(?:[\u4e00-\u9fff]{4,}|[A-Za-z0-9]{4,})$/.test(word) && Math.max(starts.length, ends.length) >= 2
      && !isEventLine(word) && !GENERIC.some(g => word.includes(g));
    if (!(starts.length && ends.length) && !same) continue;
    if (vocab.has(word) || generic.has(word)) continue;
    const members = closure([...starts, ...ends]);
    const stocks = new Set<string>();
    for (const t of members) for (const code of vocab.get(t) ?? []) stocks.add(code);
    if (stocks.size >= 2) families.push({ name: word, tags: members, how: "word" });
  }
  // 标签一样的只留一个（票多的那个名字；都不是标签时取长的：「DeepSeek」不取「Deep」）；标签全在另一条里的不单列
  const weight = (name: string) => vocab.get(name)?.size ?? 0;
  families.sort((a, b) => b.tags.size - a.tags.size || weight(b.name) - weight(a.name) || size(b.name) - size(a.name) || zh(a.name, b.name));
  const kept: typeof families = [];
  for (const f of families) {
    const own = [...f.tags];
    if (!kept.some(k => own.every(t => k.tags.has(t)))) kept.push(f);
  }
  const grouped = new Set(kept.flatMap(f => [...f.tags]));
  const order = (list: Iterable<string>) => [...list].sort((a, b) => weight(b) - weight(a) || zh(a, b));
  return joinShared([
    ...kept.map(f => ({ name: f.name, tags: order(f.tags), how: f.how })),
    ...tags.filter(t => !grouped.has(t)).map(t => ({ name: t, tags: [t], how: "single" as const })),
  ], vocab);
}

/** 时间、代码都是数字串，按字符比就行 */
const plain = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bySeal = (a: LineStock, b: LineStock) => b.boards - a.boards || plain(a.first ?? "99", b.first ?? "99") || plain(a.code, b.code);

/** 一天的股票按「板数高的在前、同板首封早的在前」排好，再按标签记住各有哪几只（同一天只算一次） */
interface DayIndex { stocks: LineStock[]; byTag: Map<string, number[]>; at: Map<string, number> }
const indexes = new WeakMap<LineDay, DayIndex>();
function indexOf(day: LineDay): DayIndex {
  let index = indexes.get(day);
  if (!index) {
    const stocks = [...day.stocks].sort(bySeal), byTag = new Map<string, number[]>();
    stocks.forEach((s, i) => { for (const t of new Set(s.tags)) { const list = byTag.get(t); if (list) list.push(i); else byTag.set(t, [i]); } });
    index = { stocks, byTag, at: new Map(stocks.map((s, i) => [s.code, i])) };
    indexes.set(day, index);
  }
  return index;
}

const NOBODY: LineFacts = { count: 0, codes: [], firstBoards: 0, consecBoards: 0, highest: 0, leaders: [], first: null, parts: [] };

/** 一组标签（不重复）在一天里的事实 */
export function factsOf(tags: readonly string[], day: LineDay | undefined): LineFacts | null {
  if (!day?.available) return null;
  const { stocks: all, byTag } = indexOf(day);
  const hits = new Set<number>(), parts: { tag: string; count: number }[] = [];
  for (const tag of tags) {
    const list = byTag.get(tag);
    if (!list) continue;
    parts.push({ tag, count: list.length });
    for (const i of list) hits.add(i);
  }
  if (!parts.length) return NOBODY; // 多数标签只在一天出现过
  return summarize([...hits].sort((a, b) => a - b).map(i => all[i]!), parts.sort((a, b) => b.count - a.count || zh(a.tag, b.tag)));
}

/** 一份代码名单（自管题材、行业成分）在一天里的事实 */
export function factsOfCodes(codes: ReadonlySet<string>, day: LineDay | undefined): LineFacts | null {
  return day?.available ? summarize(indexOf(day).stocks.filter(s => codes.has(s.code)), []) : null;
}

/** stocks 已按「板数高的在前、同板首封早的在前」排好 */
function summarize(stocks: LineStock[], parts: LineFacts["parts"]): LineFacts {
  const highest = stocks[0]?.boards ?? 0;
  const firsts = stocks.map(s => s.first).filter((t): t is string => Boolean(t)).sort();
  return {
    count: stocks.length, codes: stocks.map(s => s.code),
    firstBoards: stocks.filter(s => s.boards <= 1).length, consecBoards: stocks.filter(s => s.boards > 1).length, highest,
    leaders: stocks.filter(s => s.boards === highest).slice(0, 3), first: firsts[0] ?? null, parts,
  };
}

/** 前一个交易日的票今天怎样了：看一条线是接着走还是在退，比「今天几只」更直接 */
export interface LineFollow {
  /** 前一个交易日是哪天、那天几只 */
  date: string; total: number;
  /** 今天接着涨停的只数 */
  up: number;
  broken: { code: string; name: string }[]; down: { code: string; name: string }[];
  /** 没涨停、停牌 */
  rest: number;
  /** 去向没取到 */
  unknown: number;
  /** 没接上的那些今天平均涨跌幅（%） */
  ret: number | null;
}

/** codes = 前一个交易日这条线的涨停股；ladder = 今天的连板天梯（它把昨天每一只涨停股今天的去向都写了） */
export function followOf(codes: readonly string[], date: string, ladder: LadderView | null | undefined): LineFollow | null {
  if (!ladder?.available || ladder.prev_available === false) return null;
  const levels = ladder.levels ?? [];
  const up = new Set(levels.flatMap(l => l.stocks.map(s => s.code)));
  const fell = new Map(levels.flatMap(l => (l.fell ?? []).map(s => [s.code, s] as const)));
  const out: LineFollow = { date, total: codes.length, up: 0, broken: [], down: [], rest: 0, unknown: 0, ret: null };
  const rets: number[] = [];
  for (const code of codes) {
    if (up.has(code)) { out.up++; continue; }
    const f = fell.get(code);
    if (!f || f.outcome === "没取到") { out.unknown++; continue; }
    if (f.outcome === "炸板") out.broken.push({ code, name: f.name }); else if (f.outcome === "跌停") out.down.push({ code, name: f.name }); else out.rest++;
    if (typeof f.ret === "number" && Number.isFinite(f.ret) && f.outcome !== "停牌") rets.push(f.ret);
  }
  if (rets.length) out.ret = rets.reduce((a, b) => a + b, 0) / rets.length;
  return out;
}

/** 和后端 _status 同一套说法（series 按日期升序，null = 那天不可用或说不准） */
export function lineStatus(series: readonly (number | null)[]): { status: string; streak: number; partial: boolean } {
  const today = series.at(-1);
  if (today == null) return { status: "当天题材串没取到", streak: 0, partial: false };
  if (today === 0) return { status: "今天没有涨停", streak: 0, partial: false };
  let streak = 0, partial = false, broke = false;
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i];
    if (v == null) { partial = true; broke = true; break; }
    if (v === 0) { broke = true; break; }
    streak++;
  }
  if (!broke) partial = true; // 整个窗口天天有：窗口之前可能也有，天数是下限
  if (streak >= 2) return { status: `连续 ${streak} 天${partial ? "以上" : ""}`, streak, partial };
  const earlier = series.slice(0, -1);
  if (partial) return { status: "昨天缺数，新旧不确定", streak: 1, partial: true };
  let last = -1;
  earlier.forEach((v, i) => { if (v) last = i; });
  if (last >= 0) {
    const between = earlier.slice(last + 1);
    if (between.some(v => v == null)) return { status: "回流（中间有缺数，隔几天说不准）", streak: 1, partial: false };
    return { status: `隔 ${between.length} 天回流`, streak: 1, partial: false };
  }
  if (earlier.some(v => v == null)) return { status: "窗口内前几天有缺数，不确定是不是新出现", streak: 1, partial: true };
  return { status: "窗口内首次出现", streak: 1, partial: false };
}

/** 退下来的线：昨天成片，今天没了或只剩 1 只（少了 2 只以上）；今天的数说不准时不下结论 */
export function isFading(r: Pick<LineRow, "series" | "prev">): boolean {
  const now = r.series.at(-1);
  return now != null && now <= 1 && (r.prev ?? 0) - now >= 2;
}

/** 搜到的一条。hit = 靠哪只股票找到的（不是当天的带日期）；of = 并在哪条线里（或当天的票全在哪条线里） */
export interface LineHit { row: LineRow; hit?: string; of?: string }

export interface LineBook {
  dates: string[];
  days: LineDay[];
  lines: ThemeLine[];
  /** 窗口最后一天的排行：不在别的线里的线，当天有涨停的在前（只数、窗口累计、最高板），后面是退下来的（按前一天只数） */
  rows: LineRow[];
  /** 窗口内全部的线和单个标签（含被并进别的线的、票全在别的线里的），按当天只数、窗口累计排 */
  all: LineRow[];
  /** 名字 → 标签。线名给整条线的标签，被并掉的标签名给它自己；窗口里没出现过的名字为空 */
  tagsOf(name: string): string[] | null;
  /** 这个标签并进了哪条线（线名）；它自己就是线、或没并进任何线为空 */
  parentOf(tag: string): string | null;
  /** 名字在窗口里没有、但叫法相近的线（从别处带着另一种叫法跳过来时用） */
  near(name: string): string[];
  /** 搜题材名，或搜股票名 / 代码（找到它在窗口里属于哪些线） */
  search(text: string, limit?: number): LineHit[];
  facts(name: string, date: string): LineFacts | null;
  /** 某天的分支：并进来的各种写法，和票全在这条线里的别的线，按只数排 */
  branches(name: string, date: string): { tag: string; count: number }[];
  /** 某天这条线的票全在哪条更大的线里（那天不单列）；没有为空 */
  insideOn(name: string, date: string): string | null;
  /** 看到 date 那天为止的状态（说法和排行里同一套）；窗口第一天说不出新旧，为空 */
  statusAt(name: string, date: string): string;
}

/**
 * 把窗口里每一天的涨停股和标签整理成题材线的排行。days 按日期升序，最后一天是复盘日。
 */
export function buildLineBook(days: readonly LineDay[]): LineBook {
  const vocab = new Map<string, Set<string>>();
  for (const day of days) if (day.available) for (const s of day.stocks) for (const t of s.tags) add(vocab, t, s.code);
  const lines = groupTags(vocab);
  const lineByName = new Map(lines.map(l => [l.name, l]));
  const parent = new Map<string, string>();
  for (const l of lines) if (l.how !== "single") for (const t of l.tags) if (t !== l.name && !parent.has(t)) parent.set(t, l.name);
  // 被并掉的标签也能单独点开：给它一行（不进排行）
  const units: ThemeLine[] = [...lines, ...[...parent.keys()].filter(t => !lineByName.has(t)).map(t => ({ name: t, tags: [t], how: "single" as const }))];
  const unitByName = new Map(units.map(u => [u.name, u]));
  const facts = units.map(u => days.map(day => factsOf(u.tags, day)));
  const lineCount = lines.length;
  /** 公司自己的事（收购、回购……）：不算方向 */
  const own = units.map(u => isEventLine(u.name));

  // 每天：哪些线的票全在另一条更大的线里。题材不往公司自己的事里归：「聚丙烯」那只碰巧也写着「央企」，归进去它就从排行里没了
  const insideByDay = days.map((day, d) => {
    const inside = new Map<string, string>();
    if (!day.available) return inside;
    const { stocks, at } = indexOf(day);
    // 这条线的标签平均写在原因的第几个：一样多的两条线，写在前面的是主因
    const primary = (i: number) => {
      const set = new Set(units[i]!.tags), codes = facts[i]![d]!.codes;
      return codes.reduce((sum, code) => sum + stocks[at.get(code)!]!.tags.findIndex(t => set.has(t)), 0) / codes.length;
    };
    const present = Array.from({ length: lineCount }, (_, i) => i).filter(i => (facts[i]![d]?.count ?? 0) > 0)
      .map(i => ({ i, f: facts[i]![d]!, tags: units[i]!.tags.length, primary: primary(i) }))
      .sort((a, b) => b.f.count - a.f.count || b.tags - a.tags || a.primary - b.primary || zh(units[a.i]!.name, units[b.i]!.name));
    const free: { name: string; own: boolean; codes: Set<string> }[] = [];
    for (const x of present) {
      const host = free.find(h => (own[x.i] || !h.own) && h.codes.size >= x.f.count && x.f.codes.every(code => h.codes.has(code)));
      if (host) inside.set(units[x.i]!.name, host.name);
      else free.push({ name: units[x.i]!.name, own: own[x.i]!, codes: new Set(x.f.codes) });
    }
    return inside;
  });

  // 每天不在别的线里的线各有几只（降序）：排名次用。公司自己的事不算方向，不占名次，自己也没有名次 ——
  // 原来占着：2026-12-21「回购」9 只，页面上排第 4 的写着第 5
  const freeCounts = days.map((_, d) => Array.from({ length: lineCount }, (_, i) => i)
    .filter(i => !own[i] && (facts[i]![d]?.count ?? 0) > 0 && !insideByDay[d]!.has(units[i]!.name))
    .map(i => facts[i]![d]!.count).sort((a, b) => b - a));
  const last = days.length - 1;
  const row = (i: number): LineRow => {
    const unit = units[i]!, seen = facts[i]!;
    const series = days.map((day, d) => !day.available ? null : seen[d]!.count || (day.unknown ? null : 0));
    const highest = days.map((day, d) => !day.available ? null : seen[d]!.count ? seen[d]!.highest : day.unknown ? null : 0);
    const ranks = days.map((day, d) => {
      const count = seen[d]?.count ?? 0;
      if (!day.available || !count || own[i]) return null;
      const counts = freeCounts[d]!;
      let above = 0;
      while (above < counts.length && counts[above]! > count) above++;
      return above + 1;
    });
    const { status, streak, partial } = days.length > 1 ? lineStatus(series) : { status: "", streak: series[0] ? 1 : 0, partial: true };
    const known = series.filter((v): v is number => v != null);
    const today = seen[last];
    const total = days[last]?.total ?? 0;
    const prev = days.length > 1 ? series.at(-2) ?? null : null;
    return {
      tag: unit.name, series, ranks, highest, today: series.at(-1) ?? 0, total: known.reduce((a, b) => a + b, 0),
      active_days: known.filter(Boolean).length, top3_days: ranks.filter(r => r != null && r <= 3).length,
      streak, streak_partial: partial, status, first_day: days.find((_, d) => series[d])?.date ?? null,
      members: (today?.leaders ?? []).map(s => s.name), how: unit.how, parts: today?.parts ?? [],
      inside: insideByDay[last]?.get(unit.name), share: today && total ? today.count / total : null, event: own[i]!,
      leaders: (today?.leaders ?? []).map(({ code, name, boards, first }) => ({ code, name, boards, first })),
      prev, minor: (series.at(-1) ?? 0) < 2 && (prev ?? 0) < 2,
    };
  };
  const all = units.map((_, i) => row(i)), peak = new Map(all.map(r => [r, Math.max(0, ...r.highest.map(h => h ?? 0))]));
  all.sort((a, b) => b.today - a.today || b.total - a.total || peak.get(b)! - peak.get(a)! || zh(a.tag, b.tag));
  const rowByName = new Map(all.map(r => [r.tag, r]));
  const isLine = (r: LineRow) => lineByName.has(r.tag);
  const active = all.filter(r => isLine(r) && r.today > 0 && !r.inside);
  // 当天确定是 0、前一天有的：按前一天只数排在后面（前一天也在别的线里的不列）。
  // 从一片掉到只剩 1 只、这 1 只又在别的线里的也列：20 只剩 1 只是当天最大的退潮，不能因为归到别处就看不见
  const before = last - 1;
  const faded = before < 0 ? [] : all.filter(r => isLine(r) && !insideByDay[before]!.has(r.tag)
    && (r.series.at(-1) === 0 ? (r.series[before] ?? 0) > 0 : Boolean(r.inside) && isFading(r)))
    .sort((a, b) => (b.series[before] ?? 0) - (a.series[before] ?? 0) || zh(a.tag, b.tag));

  return {
    dates: days.map(d => d.date), days: [...days], lines, rows: [...active, ...faded], all,
    tagsOf: name => unitByName.get(name)?.tags ?? null,
    parentOf: tag => parent.get(tag) ?? null,
    near: name => unitByName.has(name) ? [] : all.filter(r => (isLine(r) || parent.has(r.tag)) && kinTheme(name, r.tag)).slice(0, 5).map(r => r.tag),
    search: (text, limit = 40) => {
      const q = text.trim().toLocaleLowerCase();
      if (!q) return [];
      const named = all.filter(r => r.tag.toLocaleLowerCase().includes(q))
        .sort((a, b) => Number(b.tag.toLocaleLowerCase() === q) - Number(a.tag.toLocaleLowerCase() === q) || b.today - a.today || b.total - a.total);
      const seen = new Set(named.map(r => r.tag)), byStock: { row: LineRow; hit: string }[] = [];
      const home = (r: LineRow) => { const of = parent.get(r.tag) ?? r.inside; return of ? { of } : {}; };
      // 从最近一天往前找，一条线只写最近的那一次
      for (let d = last; d >= 0; d--) for (const s of days[d]!.available ? indexOf(days[d]!).stocks : []) {
        if (!s.name.toLocaleLowerCase().includes(q) && !s.code.includes(q)) continue;
        for (const t of s.tags) for (const name of [parent.get(t), t]) {
          const r = name && !seen.has(name) ? rowByName.get(name) : undefined;
          if (r) { seen.add(r.tag); byStock.push({ row: r, hit: d === last ? s.name : `${s.name} ${days[d]!.date.slice(5)}` }); }
        }
      }
      return [...named.map(row => ({ row, ...home(row) })), ...byStock.map(x => ({ ...x, ...home(x.row) }))].slice(0, limit);
    },
    facts: (name, date) => {
      const unit = unitByName.get(name), d = days.findIndex(day => day.date === date);
      return unit && d >= 0 ? factsOf(unit.tags, days[d]) : null;
    },
    branches: (name, date) => {
      const unit = lineByName.get(name), d = days.findIndex(day => day.date === date), own = unit && d >= 0 ? factsOf(unit.tags, days[d]) : null;
      if (!own) return [];
      const nested = [...insideByDay[d]!].filter(([, host]) => host === name).map(([tag]) => ({ tag, count: factsOf(unitByName.get(tag)!.tags, days[d])!.count }));
      return [...own.parts.filter(p => p.tag !== name), ...nested].sort((a, b) => b.count - a.count || zh(a.tag, b.tag));
    },
    insideOn: (name, date) => insideByDay[days.findIndex(day => day.date === date)]?.get(name) ?? null,
    statusAt: (name, date) => {
      const d = days.findIndex(day => day.date === date), r = rowByName.get(name);
      return r && d > 0 ? lineStatus(r.series.slice(0, d + 1)).status : "";
    },
  };
}
