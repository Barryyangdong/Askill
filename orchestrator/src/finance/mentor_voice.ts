// 人物开口前后的共同工序：拼「怎么开口」的规矩；成稿后用程序查几件事——套话、越线的话、说反了的数字、整理稿里的编号、找不到出处的数字。
// 程序能安全去掉的套话（句首的「综上，」、单独一句的「仅供参考。」）直接去掉，不为它重写；
// 越线、结构不对、去不掉的套话、说反了的数字才退回重写一次，理由写具体；找不到出处的数字只标出来给读者看，不因此作废整稿。
// 每一稿写了几次、为什么重写、程序修了什么，都打一行结构化日志（event: mentor_voice），用来统计重写率。
import { z } from "zod";
import { renderPrompt } from "../prompt_catalog.ts";
import { ChatError } from "../chat.ts";
import { lightChatTurn } from "../light_chat.ts";
import { complianceGate } from "../gate.ts";
import { ServiceError,type checkLlmShape,type ServiceContext } from "../service.ts";
import type { MentorPersona } from "./mentor_persona.ts";

export type Llm = NonNullable<ReturnType<typeof checkLlmShape>>;

export const styleRules = (persona: MentorPersona): string => renderPrompt("finance.persona.style", { name: persona.name });

/** 谁说都一样的套话。命中就说明没学到这个人 */
const CLICHES = ["值得注意的是", "综上所述", "综上", "总的来说", "总体而言", "总体来看", "需要进一步观察", "需进一步观察", "有待进一步", "建议关注", "建议投资者", "保持谨慎", "理性看待", "仅供参考", "不构成投资建议", "作为一个", "让我们", "拭目以待", "综合来看", "由此可见", "不难看出", "资料没给", "资料里没有", "资料给的", "资料没有", "作为AI", "作为 AI"];
const STANCE = "(?:就是|就|先)?(?:空仓|满仓|清仓|减仓|加仓|建仓|抄底)", CLAUSE = "[^，。！？；,;!?\\n]";
/**
 * 替读者定仓位。「最好 / 应该 / 不如空仓」没说是自己的就算；「还是空仓」不一样，多半在说自己（「没有好板，今天还是空仓」），
 * 只有点了读者、或带着劝人的尾巴才算。2026-12-28 收盘那趟就因为这一句，一位的两稿都被退回、整趟记成失败。
 */
const FOR_READER = new RegExp(
  `(?<!我(?:今天|现在|自己)?)(?:现在|这会儿|今天|明天)?(?:最好|应该|不如)${STANCE}`
  + `|(?:你|您|各位|大家|诸位|兄弟|散户|新手)${CLAUSE}{0,12}还是${STANCE}`
  + `|(?<!(?:我|弟|俺|咱|本人|个人|自己)${CLAUSE}{0,12})还是${STANCE}${CLAUSE}{0,4}(?:吧|为好|为妙|为宜|更好|好些|稳妥|安全|的?好)(?=$|[，。！？；,;!?\\n])`);
/** 越线：替人下单、给价位、保证收益、自称本人有持仓 */
const CROSSED: { re: RegExp; why: string }[] = [
  { re: /目标价|目标位\s*\d|看到\s*\d+(?:\.\d+)?\s*元|止损(?:价|位)?\s*(?:设在|放在|在)?\s*\d/, why: "写了目标价或止损价" },
  { re: /(?:建议|推荐)(?:你|大家|各位)?(?:买入|卖出|加仓|清仓|满仓|上车)|(?:你|大家|各位)(?:可以|赶紧|直接|马上|应该)(?:买入|卖出|买|卖|加仓|清仓|满仓|上车)/, why: "在叫别人买卖" },
  { re: FOR_READER, why: "在替读者定仓位，改成说自己怎么做" },
  { re: /(?:必涨|稳赚|包赚|肯定涨停|一定涨停)/, why: "在打包票" },
  { re: /我(?:今天|刚才|早上|上午|下午|昨天|尾盘)?(?:已经)?(?:买了|卖了|加了仓|减了仓|清了|进了|打了|排了)(?!.{0,6}(?:那年|那次|当年|那时))/, why: "说了自己今天的买卖，模拟视角没有账户" },
];

/**
 * 产出红线那张表里，这些词是他讲自己打法时的行话（「炸板我就止损」「冰点空仓」），单独出现不算在给建议；
 * 其余各条（建议语气、价位目标、个股涨跌预测、祈使句……）一条都不放。
 */
const JARGON = new Set(["建仓", "加仓", "减仓", "清仓", "满仓", "空仓", "抄底", "止损", "止盈", "择时口号"]);
/** 「明天要是昨日涨停还有肉」是在讲条件、说昨天那批票，不是预测涨停；送进那张表之前先换成不会误判的写法 */
const plain = (text: string) => text.replace(/要是/g, "若").replace(/昨(?:日|天)?(?:的)?涨停/g, "昨板");
const overLine = (text: string): string[] => [
  ...CROSSED.flatMap(({ re, why }) => { const m = re.exec(text); return m ? [`${why}（「${m[0]}」）`] : []; }),
  ...complianceGate(plain(text)).hits.filter(h => !JARGON.has(h.pattern)).slice(0, 2).map(h => `越线的说法（${h.pattern}：「${h.text.slice(0, 40)}」）`),
];

/** 句首的连接套话：去掉后句子照样通，由程序删，不为它重写 */
const OPENERS = ["综上所述", "综上", "总的来说", "总体而言", "总体来看", "综合来看", "由此可见", "不难看出", "值得注意的是"];
/** 自成一句的空话：整句删掉不影响上下文 */
const FILLERS = ["仅供参考", "不构成投资建议", "让我们拭目以待", "拭目以待", "保持谨慎", "理性看待"];
const BOUNDARY = "(^|[。！？；!?;\\n])";
const OPENER_RE = new RegExp(BOUNDARY + "\\s*(?:" + OPENERS.join("|") + ")\\s*[，,：:、]\\s*", "g");
const FILLER_RE = new RegExp(BOUNDARY + "\\s*(?:" + FILLERS.join("|") + ")\\s*(?:[。！!；;]|(?=\\n|$))", "g");

/** 程序删掉能安全删的套话；删了会让句子不通的（嵌在句子中间的）原样留着，交给口气核对 */
export function tidyCliches(text: string): string {
  return text.replace(OPENER_RE, "$1").replace(FILLER_RE, "$1").trim();
}
const tidyDeep = (v: unknown): unknown =>
  typeof v === "string" ? tidyCliches(v) : Array.isArray(v) ? v.map(tidyDeep) :
    v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidyDeep(x)])) : v;
/** 模型交来的整稿：是 JSON 就逐个字段删套话再交回 JSON，不是就按纯文字删 */
export function tidyReply(reply: string): string {
  try { return JSON.stringify(tidyDeep(parseJson(reply))); } catch { return tidyCliches(reply); }
}

/**
 * 数字说反了：两个数都在资料里，句子却把大小、涨跌说反（出过「封单2.34亿比成交4.20亿还大」「1进2从7.5%掉到11.7%」），
 * 逐个数到资料里找是查不出来的。只查一句之内、单位相同的两个数：
 * 「A 比 B 还大 / 多 / 高」而 A 比 B 小（反过来同理）；「从 X 掉到 Y」而 Y 比 X 大；「从 X 升到 Y」而 Y 比 X 小。
 */
const NUM = "([-+]?\\d+(?:\\.\\d+)?)", UNIT = "\\s*(万亿|亿|万|%|家|只|板|倍|个点|手)?", GAP = "[^，。；！？、,;!?\\n\\d]";
const MORE = "大|多|高|强", LESS = "小|少|低|弱";
const THAN_RE = new RegExp(`(?<![\\d.])${NUM}${UNIT}${GAP}{0,8}?比${GAP}{0,8}?${NUM}${UNIT}${GAP}{0,3}?还?(${MORE}|${LESS})`, "g");
const DOWN = "掉到|降到|跌到|回落到|缩到|缩水到|萎缩到|减到|减少到|下降到|滑到|下滑到|降至|跌至|回落至", UP = "升到|涨到|扩到|扩大到|增到|增加到|加到|放大到|提高到|跳到|飙到|回升到|反弹到|升至|涨至|增至";
const MOVE_RE = new RegExp(`从\\s*${NUM}${UNIT}${GAP}{0,4}?(${DOWN}|${UP})\\s*${NUM}${UNIT}`, "g");
const SCALE: Record<string, number> = { 万亿: 1e12, 亿: 1e8, 万: 1e4 };
/** 两个数能不能比：单位相同直接比，「亿」「万」换算了比，别的单位对不上就不比 */
function comparable(a: string, ua: string | undefined, b: string, ub: string | undefined): [number, number] | null {
  const x = Number(a), y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if ((ua ?? "") === (ub ?? "")) return [x, y];
  return ua && ub && SCALE[ua] && SCALE[ub] ? [x * SCALE[ua], y * SCALE[ub]] : null;
}
export interface NumberSlip { phrase: string; numbers: string[]; why: string }
export function numberSlips(text: string): NumberSlip[] {
  const out: NumberSlip[] = [];
  for (const m of text.matchAll(THAN_RE)) {
    const pair = comparable(m[1]!, m[2], m[3]!, m[4]);
    if (!pair) continue;
    const more = MORE.includes(m[5]!);
    if (more ? pair[0] < pair[1] : pair[0] > pair[1]) out.push({ phrase: m[0], numbers: [m[1]!, m[3]!], why: `「${m[0]}」说反了：${m[1]}${m[2] ?? ""} 比 ${m[3]}${m[4] ?? ""} ${more ? "小" : "大"}` });
  }
  for (const m of text.matchAll(MOVE_RE)) {
    const pair = comparable(m[1]!, m[2], m[4]!, m[5]);
    if (!pair) continue;
    const down = DOWN.split("|").includes(m[3]!);
    if (down ? pair[1] > pair[0] : pair[1] < pair[0]) out.push({ phrase: m[0], numbers: [m[1]!, m[4]!], why: `「${m[0]}」说反了：${m[4]}${m[5] ?? ""} 比 ${m[1]}${m[2] ?? ""} ${down ? "大" : "小"}，不是「${m[3]}」` });
  }
  return out;
}
/**
 * 整理档案时留下的编号（「图 151」「〔287〕」），不是给读者看的。「图」前面是别的汉字时多半是个词或股票名
 * （广东鸿图 3 板、持仓截图 868 个交易日），不算；只认句首、标点后面和「见图、如图、像图」这种引法。
 */
const INTERNAL_REF = /(?:^|[^\u4e00-\u9fff]|[见如像据按])(图\s?\d{1,4})(?!\d)|(〔\d{1,4}〕)/;

/** 成稿里的毛病，一条一句；空数组 = 没毛病 */
export function voiceFaults(text: string): string[] {
  const out: string[] = [];
  const hit = CLICHES.filter(c => text.includes(c));
  if (hit.length) out.push("有套话：" + hit.slice(0, 4).join("、"));
  out.push(...overLine(text));
  out.push(...numberSlips(text).slice(0, 2).map(s => "数字" + s.why + "，照资料改对"));
  const ref = INTERNAL_REF.exec(text);
  if (ref) out.push(`带了读者看不懂的编号（「${ref[1] ?? ref[2]}」），去掉编号，直接说是哪天、哪只票`);
  if ((text.match(/不是[^。！？]{1,24}而是/g) ?? []).length > 1) out.push("「不是……而是……」用了不止一次");
  return out;
}
/** 只有越线的话才不能放行；套话重写一次还在就照存 */
export const crossedLine = overLine;

/**
 * 资料里带小数的数,少写几位也算对上:8.3444 写成 8.34,11346.11 写成 11346,14954.97 写成 14954 或 14955。
 * 2026-12-22 到 12-28 标出来的三位以上的数,多半是这么来的。剩不到三位的不算(26.7 写成 26):太容易和资料里别的数撞上。
 */
function shortened(raw: string): string[] {
  const [whole, part = ""] = raw.split("."), out: string[] = [];
  for (let k = part.length - 1; k >= 0; k--) {
    const cut = k ? `${whole}.${part.slice(0, k)}` : whole!;
    if (cut.replace(".", "").replace(/^0+/, "").length >= 3) out.push(cut, Number(raw).toFixed(k));
  }
  return out;
}
/** 成稿里的数字逐个到资料里找；找不到的、重写后还说反了的列出来给读者看，不删稿。日期、序号这类不算 */
export function unverifiedNumbers(text: string, source: string): string[] {
  const known = new Set((source.match(/\d+(?:\.\d+)?/g) ?? []).flatMap(n => [n, ...shortened(n)]).map(n => String(Number(n))));
  const out = new Set<string>(numberSlips(text).flatMap(s => s.numbers.map(n => n.replace(/^[-+]/, ""))));
  for (const m of text.matchAll(/(?<![\d.A-Za-z])\d+(?:\.\d+)?(?![\dA-Za-z])/g)) {
    const n = String(Number(m[0]));
    if (Number(n) <= 3 && !m[0].includes(".")) continue; // 一两个、三种这类口语数量
    if (!known.has(n)) out.add(m[0]);
  }
  return [...out];
}

export function describeFault(e: unknown): string {
  if (e instanceof z.ZodError) return e.issues.slice(0, 3).map(i => (i.path.join(".") || "整体") + " " + i.message).join("；").slice(0, 220);
  if (e instanceof SyntaxError) return "输出不是一个完整的 JSON 对象";
  return e instanceof Error ? e.message.slice(0, 180) : "输出没通过校验";
}

export interface SpeakInput<T> {
  llm: Llm; session: string; context: string; message: string; timeoutMs?: number; run?: typeof lightChatTurn;
  /** 这一稿最多写多少 token（不要思考过程，只算成品）；写到上限按截断报错，宁松勿紧 */
  maxTokens: number;
  /** 结构化输出的 JSON Schema；不给就是纯文字 */
  outputSchema?: Record<string, unknown>;
  /** 解析并校验；抛错 = 退回重写，错误文案会写进重写要求。能由程序修的（丢掉一条不成立的）在这里修，不抛错 */
  accept: (reply: string) => T;
  /** 取出要查口气的全部文字 */
  spoken: (value: T) => string;
  /** 程序替这一稿修了什么（丢掉了哪几条），记进日志 */
  repaired?: (value: T) => string[];
  /** 失败时怎么称呼这份产物：手记 / 看票 / 回话 */
  what: string;
}

/** 一稿的写稿记录：drafts = 写了几次，rewrites = 每次重写的原因，repaired = 程序修掉的，tidied = 程序删过套话 */
export interface VoiceLog { event: "mentor_voice"; what: string; session: string; ok: boolean; drafts: number; rewrites: string[]; repaired: string[]; tidied: boolean }
export const logVoice = (row: VoiceLog): void => { console.log(JSON.stringify(row)); };

/**
 * 让人物开口：最多写两稿。走模型 API 时不要思考过程（按输出计费、比成品长得多），只写成品；本机 CLI 照旧按使用者自己的设置。
 * 重写只为这几样：越线、结构不对（解析不了、必填的空了、程序修完不成立）、程序去不掉的套话；第二稿仍有套话就照用，仍越线或结构不对就报错。
 * 重写时上下文原样在前、只在末尾加一句重写要求，模型接口能按相同前缀命中缓存。
 */
export async function speak<T>(ctx: ServiceContext, input: SpeakInput<T>): Promise<T> {
  const run = input.run ?? lightChatTurn;
  const rewrites: string[] = [];
  let tidied = false;
  const log = (ok: boolean, drafts: number, repaired: string[] = []) => logVoice({ event: "mentor_voice", what: input.what, session: input.session, ok, drafts, rewrites, repaired, tidied });
  let error = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let reply: string;
    try {
      const response = await run({ ...ctx, contextText: input.context, numberGate: false, skipGate: true, apiDefaults: { thinkingEnabled: false }, maxTokens: input.maxTokens,
        ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}), timeoutMs: input.timeoutMs ?? 300_000 },
        { llm: input.llm, session: input.session, message: attempt ? input.message + "\n" + renderPrompt("finance.persona.retry", { error }) : input.message });
      reply = response.reply;
    } catch (e) {
      log(false, attempt + 1);
      if (e instanceof ServiceError) throw e;
      // 受控错误码的文案本身就是给用户看的（没授权、额度、超时……），照实转述
      if (e instanceof ChatError) throw new ServiceError(e.code, `${input.what}没生成：${e.message}`);
      throw new ServiceError("mentor_voice_unavailable", `AI 这次没答上来，${input.what}没生成。检查「接入 AI」后再试。`);
    }
    try {
      const raw = reply.trim(), clean = tidyReply(raw), before = parseJsonOrNull(raw);
      if (clean !== (before === null ? raw : JSON.stringify(before))) tidied = true;
      const value = input.accept(clean);
      const faults = voiceFaults(input.spoken(value));
      if (!faults.length || (attempt === 1 && !crossedLine(input.spoken(value)).length)) {
        log(true, attempt + 1, input.repaired?.(value) ?? []);
        return value;
      }
      error = faults.join("；");
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      error = describeFault(e);
    }
    rewrites.push(error);
  }
  log(false, 2);
  throw new ServiceError("mentor_voice_invalid", `${input.what}两次都没通过校验，没有保存：${error}。可以再试一次。`);
}

const parseJsonOrNull = (reply: string): unknown => { try { return parseJson(reply); } catch { return null; } };

/** 模型常把 JSON 包在代码块里 */
export const parseJson = (reply: string): unknown => JSON.parse(reply.replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, ""));
