/**
 * AI 复盘、周报在全站产出红线之外自己多守的两条句式,和它们用的一处放行。
 *
 * 只管这两种稿:全站共用的那张表(../gate_rules.ts)别的功能也在用,它们的行话各有各的讲究,这里不动那张表。
 * 写稿那一轮不走底座的删行(skipGate),由这里按行过:验证建议写在一行 json 里,按行删会把整组建议一起删掉,也看不出哪一段被删过。
 */
import { applyGate } from "../../chat.ts";
import { complianceGate } from "../../gate.ts";

/** 后面跟着这些的是在讲现象(「打板资金亏钱」「低吸情绪回暖」),不是叫人去做 */
const NOT_A_NOUN = String.raw`(?![的者客率盘]|资金|情绪|策略|模式|成功|收益|溢价|赚|指标|效应|战法|意愿|信号|样本|回测|条件|风险|成本|空间|行为|方向|难度)`;
/** 中间隔着这些动词的是在说「看 / 关注 / 判断」,不是叫人去做;隔着括号、顿号或「不」的也不算(「可以标打法(打板、低吸)」「下周不打板」) */
const NOT_A_VERB = String.raw`(?!关注|留意|跟踪|观察|注意|了解|核实|查看|确认|核对|参考|对比|比较|复核|阅读|结合|警惕|重视|是|说|看|称|理解|解释|归因|认定|视为|推断|判断|证明|印证|反映|发现|算|不)[^,，。;；!！?？、()（）\n]`;
const ACTION = "(?:试错|打板|低吸|上车)";
/**
 * 「适合轻仓试错」「明天可以打板」是短线圈最常见的建议说法,全站词表里没有。
 * 只认带建议口吻(适合 / 建议 / 可以 …)或将来时点(明天 / 下个交易日 …)的;单说「今天打板资金亏钱」是在讲现象。
 */
export const REVIEW_ADVICE: readonly { name: string; re: RegExp }[] = [
  { name: "短线动作建议", re: new RegExp(`(?<!不)(?:适合|建议|可以|可考虑|不妨|值得|应该|最好)(?:${NOT_A_VERB}){0,8}?${ACTION}${NOT_A_NOUN}`) },
  { name: "次日短线动作", re: new RegExp(`(?:明天|明日|后天|下个交易日|下周[一二三四五]?)(?:${NOT_A_VERB}){0,6}?${ACTION}${NOT_A_NOUN}`) },
];

/**
 * 讲抛压的名词:「止损盘涌出」「抄底盘不足」说的是已经发生的成交,不是叫人止损、抄底。
 * 全站词表按裸词匹配,例外写不进规则:过红线前先换成同样长的中性词,过完再按行对回原文。
 * 「设好止损盘」「建议抄底盘」这类前面带动作的照常拦。
 */
const MARKET_NOUN = /(?<!设|设好|设置|挂|挂好|建议|做好|带好|准备|安排)(?:止损|止盈|抄底|割肉)(?=盘)/g;
export const maskMarketNouns = (text: string): string => text.replace(MARKET_NOUN, "了结");

const adviceHit = (line: string): string | null => REVIEW_ADVICE.find(({ re }) => re.test(line))?.name ?? null;

/** 一句话(验证建议的理由)过不过:全站红线和这里的两条都不碰才算过 */
export const reviewLineOk = (text: string): boolean => complianceGate(maskMarketNouns(text)).ok && !adviceHit(text);

const REDACTED_LINE = "〔该行触发产出红线,已移除〕";
/** 一段稿子按行过红线:全站那张表删掉的行照它的样子留着;这里两条命中的行同样换成一句说明。redacted = 一共删了几行 */
export function gateText(text: string): { text: string; redacted: number } {
  const src = text.split(/\r?\n/);
  const masked = src.map(maskMarketNouns);
  const g = applyGate(masked.join("\n"));
  const mine: string[] = [];
  const lines = g.reply.split("\n").map((l, i) => {
    if (l !== masked[i]) return l;   // 全站红线已经处理过的行(或整段换成了一句说明)
    const hit = adviceHit(src[i]!);
    if (!hit) return src[i]!;
    mine.push(`L${i + 1}=${hit}`);   // 和底座一样:命中的原话只进服务端日志,不回显
    return REDACTED_LINE;
  });
  if (mine.length) console.error(`[review] 复盘自己的红线移除 ${mine.length} 行:${mine.join(", ")}`);
  return { text: lines.join("\n"), redacted: g.redacted + mine.length };
}
