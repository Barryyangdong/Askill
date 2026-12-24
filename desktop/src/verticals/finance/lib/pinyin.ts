/**
 * 汉字 → 拼音（本机算，不联网），给本机搜索用：首字母（gzmt）、全拼（guizhoumaotai）、混着输（gzmaotai）都靠它。
 *
 * 逐字读音来自 lib/pinyinTable.ts；多音字在 READINGS 里把几种读音都列上（第一个是名称里最常见的），
 * 搜的时候哪种读法都能对上：银行 = yh / yx，重庆 = cq / zq，厦门 = xm / sm。
 *
 * 🔴 READINGS 前十个字是拿腾讯联想给沪深 5222 只股票标的首字母核出来的（逐字表和它对不上的只有这十个字）；
 *    后面的是地名、姓氏、行业用词里常见的多音字，给以后的新名称备着。加字只加「两种读法在名称里都可能出现」的。
 */

/** 多音字：字 → 读音（第一个当主读音，覆盖逐字表里的那个） */
const READINGS: Record<string, string> = {
  长: "chang zhang", 行: "hang xing", 厦: "xia sha", 重: "zhong chong", 藏: "zang cang",
  晟: "sheng cheng", 调: "tiao diao", 泊: "bo po", 鹄: "hu gu", 埔: "pu bu",
  乐: "le yue", 朝: "chao zhao", 会: "hui kuai", 壳: "ke qiao", 参: "can shen", 弹: "dan tan", 堡: "bao pu",
  莞: "guan wan", 蔚: "wei yu", 番: "fan pan", 巷: "xiang hang", 轧: "zha ya", 涌: "yong chong", 阿: "a e",
  畜: "chu xu", 传: "chuan zhuan", 曾: "zeng ceng", 单: "dan shan", 解: "jie xie", 查: "cha zha", 盛: "sheng cheng",
  宿: "su xiu", 区: "qu ou", 沈: "shen chen", 铅: "qian yan", 栖: "qi xi", 茜: "qian xi", 卡: "ka qia",
  率: "lv shuai", 都: "du dou", 柏: "bai bo", 六: "liu lu", 陆: "lu liu", 薄: "bo bao", 脉: "mai mo", 露: "lu lou",
  血: "xue xie", 色: "se shai", 塞: "sai se", 角: "jiao jue", 钥: "yao yue", 模: "mo mu", 颈: "jing geng",
  乘: "cheng sheng", 种: "zhong chong", 粘: "zhan nian", 枸: "gou ju", 伽: "jia qie", 荥: "xing ying", 歙: "she xi",
  泷: "long shuang", 栎: "li yue", 莘: "shen xin", 枞: "zong cong", 圩: "wei xu", 浚: "jun xun", 涡: "wo guo",
  洞: "dong tong", 泌: "mi bi", 秘: "mi bi", 谷: "gu yu", 车: "che ju", 虹: "hong jiang", 澄: "cheng deng",
  曝: "bao pu", 瀑: "pu bao", 稽: "ji qi", 浒: "hu xu", 尉: "wei yu", 翟: "zhai di", 贾: "jia gu", 仇: "chou qiu",
  褚: "chu zhu", 强: "qiang jiang", 奇: "qi ji", 省: "sheng xing", 校: "xiao jiao", 降: "jiang xiang", 和: "he huo",
  还: "huan hai", 大: "da dai", 约: "yue yao", 觉: "jue jiao", 数: "shu shuo", 属: "shu zhu", 称: "cheng chen",
  系: "xi ji", 给: "gei ji", 熟: "shu shou", 落: "luo la", 削: "xue xiao", 剥: "bo bao", 择: "ze zhai", 炮: "pao bao",
  似: "si shi", 咽: "yan ye", 爪: "zhao zhua", 琢: "zhuo zuo", 仔: "zi zai", 佛: "fo fu", 折: "zhe she",
  说: "shuo shui", 员: "yuan yun", 恶: "e wu", 没: "mei mo", 着: "zhe zhuo zhao", 得: "de dei", 地: "di de",
  的: "de di", 了: "le liao", 蚌: "bang beng",
};

/**
 * 词里的读音：多音字在这些词里读第二种（重庆的「重」、大厦的「厦」），名称里出现这个词就把这种读法排到最前。
 * 没列到的词不会搜不到（READINGS 里的读法都认），只是排在读法对得上的后面一点。
 */
const WORDS: Record<string, string> = {
  重庆: "chong qing", 重阳: "chong yang", 重组: "chong zu",
  大厦: "da sha", 广厦: "guang sha", 亚厦: "ya sha", 华厦: "hua sha", 夏厦: "xia sha",
  成长: "cheng zhang", 增长: "zeng zhang", 生长: "sheng zhang",
  行动: "xing dong", 旅行: "lv xing", 运行: "yun xing", 发行: "fa xing", 通行: "tong xing", 飞行: "fei xing", 出行: "chu xing", 行星: "xing xing",
  收藏: "shou cang", 调研: "diao yan", 调查: "diao cha", 调度: "diao du", 湖泊: "hu po",
  音乐: "yin yue", 乐器: "yue qi", 会计: "kuai ji", 会稽: "kuai ji", 人参: "ren shen", 海参: "hai shen",
  地壳: "di qiao", 朝晖: "zhao hui", 朝气: "zhao qi", 东阿: "dong e", 阿胶: "e jiao", 番禺: "pan yu",
  巷道: "hang dao", 畜牧: "xu mu", 传记: "zhuan ji", 六安: "lu an", 蚌埠: "beng bu",
};
const WORD_LIST = Object.entries(WORDS).map(([word, py]) => ({ word, py: py.split(" ") }));

const FIRST = 0x4e00, LAST = 0x9fff;
const NONE: readonly string[] = [];

/** 一个字的全部读音（主读音在前；ü 的音节同时给 v 和 u 两种写法：lv / lu）。不是汉字或没有读音数据返回空 */
export type Spell = (ch: string) => readonly string[];

/** 用逐字表造出查读音的函数（表是按需加载的那一块，由调用方交进来） */
export function makeSpell(syllables: string, codes: string): Spell {
  const names = syllables.split(" ");
  const cache = new Map<string, readonly string[]>();
  const withU = (list: string[]) => {
    const out: string[] = [];
    for (const s of list) {
      if (!out.includes(s)) out.push(s);
      if (s.includes("v")) { const u = s.replace("v", "u"); if (!out.includes(u)) out.push(u); }
    }
    return out;
  };
  return (ch) => {
    const hit = cache.get(ch);
    if (hit) return hit;
    const cp = ch.codePointAt(0) ?? 0;
    let out: readonly string[] = NONE;
    if (cp >= FIRST && cp <= LAST) {
      const known = READINGS[ch];
      if (known) out = withU(known.split(" "));
      else {
        const at = (cp - FIRST) * 2;
        const name = names[Number.parseInt(codes.slice(at, at + 2), 32)];
        if (name) out = withU([name]);
      }
    }
    cache.set(ch, out);
    return out;
  };
}

/** 名称里的一个字：原字（比对用的写法）和它能怎么拼（字母、数字就是它自己） */
export interface Unit { ch: string; alts: readonly string[] }

/** 比对用的写法：全角转半角、去空格和 *、小写 */
export const foldText = (s: string) => s.normalize("NFKC").replace(/[\s*]/g, "").toLowerCase();

/** 把一段文字拆成一个个字；标点这类拼不出来的跳过。多音字按 WORDS 里的词把读法排好 */
export function unitsOf(text: string, spell: Spell): Unit[] {
  const folded = foldText(text);
  // 这段文字里出现的词：第几个字（按码位数）该读什么
  let fixed: Map<number, string> | null = null;
  for (const { word, py } of WORD_LIST) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1)) {
      fixed ??= new Map();
      const base = [...folded.slice(0, at)].length;
      py.forEach((p, i) => fixed!.set(base + i, p));
    }
  }
  const out: Unit[] = [];
  let i = 0;
  for (const ch of folded) {
    if (/^[a-z0-9]$/.test(ch)) out.push({ ch, alts: [ch] });
    else {
      let alts = spell(ch);
      const first = fixed?.get(i);
      if (first && alts[0] !== first && alts.includes(first)) alts = [first, ...alts.filter((a) => a !== first)];
      if (alts.length) out.push({ ch, alts });
    }
    i += 1;
  }
  return out;
}

/** 首字母串（按主读音），如 GZMT；给界面和测试看的 */
export const initialsOf = (units: readonly Unit[]) => units.map((u) => u.alts[0]![0]!).join("").toUpperCase();

export interface PinyinHit {
  /** 从名称的第几个字开始对上的 */
  start: number;
  /** 对到第几个字为止（不含） */
  end: number;
  /** 有没有用到主读音以外的读法 */
  alt: boolean;
}

/**
 * 从第 `ui` 个字起能不能把 `q[qi..]` 用完。每个字可以：拼全（gui）、只给首字母（g）、
 * 给 zh / ch / sh 这样的两个字母的声母、或者（查询的最后）只拼出前几个字母。
 * 查询里夹着汉字时：`loose` = false 要求就是这个字，true 时同音的字也算（贵洲 → 贵州）。
 * 返回用到第几个字（不含）并在 `flag` 里记下是否用了非主读音；对不上返回 -1。
 */
function eat(units: readonly Unit[], ui: number, q: string, qi: number, loose: Spell | null, flag: { alt: boolean }): number {
  if (qi >= q.length) return ui;
  if (ui >= units.length) return -1;
  const unit = units[ui]!;
  const c = q[qi]!;
  if (c > "\u007f") {
    // 查询里的汉字：同一个字，或者（loose）读音相同
    if (unit.ch === c) return eat(units, ui + 1, q, qi + 1, loose, flag);
    if (!loose) return -1;
    const mine = loose(c);
    if (!mine.length || !unit.alts.some((a) => mine.includes(a))) return -1;
    return eat(units, ui + 1, q, qi + 1, loose, flag);
  }
  const rest = q.length - qi;
  for (let i = 0; i < unit.alts.length; i++) {
    const alt = unit.alts[i]!;
    if (alt[0] !== c) continue;
    const mark = flag.alt;
    if (i > 0) flag.alt = true;
    // 拼全
    if (alt.length > 1 && q.startsWith(alt, qi)) { const r = eat(units, ui + 1, q, qi + alt.length, loose, flag); if (r >= 0) return r; }
    // 查询到头了：只拼出这个字的前几个字母
    if (rest < alt.length && alt.startsWith(q.slice(qi))) return ui + 1;
    // zh / ch / sh 当声母
    if (alt[1] === "h" && alt.length > 2 && q[qi + 1] === "h") { const r = eat(units, ui + 1, q, qi + 2, loose, flag); if (r >= 0) return r; }
    // 只给首字母
    const r = eat(units, ui + 1, q, qi + 1, loose, flag);
    if (r >= 0) return r;
    flag.alt = mark;
  }
  return -1;
}

/** 字母 1、数字 2、其余（汉字）0 */
const runKind = (ch: string) => (ch >= "a" && ch <= "z" ? 1 : ch >= "0" && ch <= "9" ? 2 : 0);

/**
 * 按拼音在名称里找 `q`（已经 foldText 过）：先试从头对，再试从中间对。
 * 对不上返回 null。`loose` 给了读音函数时，查询里的汉字按同音也算对上。
 */
export function matchPinyin(units: readonly Unit[], q: string, loose: Spell | null = null): PinyinHit | null {
  for (let start = 0; start < units.length; start++) {
    // 不从一串字母（或一串数字）的中间开始：「*ST美芝」不该被 tme 对上 —— T 只是 ST 的后半截
    if (start > 0) { const kind = runKind(units[start]!.ch); if (kind && kind === runKind(units[start - 1]!.ch)) continue; }
    const flag = { alt: false };
    const end = eat(units, start, q, 0, loose, flag);
    if (end >= 0) return { start, end, alt: flag.alt };
  }
  return null;
}
