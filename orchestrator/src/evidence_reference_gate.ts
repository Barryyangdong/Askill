/**
 * 正文里的证据编号核对。只看编号在不在本轮资料里,不判断引用的那条证据是否真能推出这句话。
 *
 * 模型交稿时在编号上出的错,实测就两种(拿真实场次的原消息重放出来的):
 * 1. 编号的前缀写串了、尾段是对的 —— 资料里是 `ev-9982075da060`,正文写成 `ev-sl-9982075da060`。
 *    尾段是每条证据自己的那一截,在本轮资料里只对应一条时,程序直接换回真编号(`repairReferences`),
 *    不为它让模型整段重写。
 * 2. 整段一个编号都没写。这个程序补不了,仍由调用方让模型重写一次。
 *
 * 重写过一次还留着的假编号,不再让整段正文作废:去掉它并在原处标「出处未核实」(`dropUnknownReferences`),
 * 这一句的出处没法核对,读的人看得见。假编号比真编号还多时,调用方才整段不用。
 */
const MENTION = /\bev-[A-Za-z0-9_-]+\b/g;

/** 去掉假编号后留在原处的标记(正文里看得见) */
export const UNVERIFIED_REFERENCE_MARK = "〔出处未核实〕";

const tailOf = (id: string): string => id.slice(id.lastIndexOf("-") + 1);

/** 尾段至少这么长才拿来认编号:短了容易和别的编号撞上 */
const MIN_TAIL = 8;

/**
 * 把「前缀写串、尾段对得上」的编号换回真编号。尾段在本轮资料里对应不止一条、或不够长的,原样留着交给后面的核对。
 * repaired 是改了几处(同一个编号出现两次算两处)。
 */
export function repairReferences(text: string, known: readonly string[]): { text: string; repaired: number } {
  const allowed = new Set(known);
  const byTail = new Map<string, string | null>();
  for (const id of allowed) {
    const tail = tailOf(id);
    if (tail.length >= MIN_TAIL) byTail.set(tail, byTail.has(tail) ? null : id);
  }
  let repaired = 0;
  const out = text.replace(MENTION, (m) => {
    if (allowed.has(m)) return m;
    const real = byTail.get(tailOf(m));
    if (!real) return m;
    repaired++;
    return real;
  });
  return { text: out, repaired };
}

/** 这段文字引用了哪些真编号(cited)、写了哪些本轮资料里没有的编号(unknown)。都去重,按出现先后 */
export function checkReferences(text: string, known: readonly string[]): { cited: string[]; unknown: string[] } {
  const allowed = new Set(known);
  const cited = new Set<string>();
  const unknown = new Set<string>();
  for (const m of text.matchAll(MENTION)) (allowed.has(m[0]) ? cited : unknown).add(m[0]);
  return { cited: [...cited], unknown: [...unknown] };
}

/**
 * 去掉本轮资料里没有的编号,原处留「出处未核实」。编号自带的那对括号一起换掉;连着几个假编号只留一个标记。
 * dropped 是去掉了几处。
 */
export function dropUnknownReferences(text: string, known: readonly string[]): { text: string; dropped: number } {
  const allowed = new Set(known);
  let dropped = 0;
  const out = text.replace(/[\[【〔(（]\s*(ev-[A-Za-z0-9_-]+)\s*[\]】〕)）]|\bev-[A-Za-z0-9_-]+\b/g, (m: string, inner?: string) => {
    if (allowed.has(inner ?? m)) return m;
    dropped++;
    return UNVERIFIED_REFERENCE_MARK;
  });
  const mark = UNVERIFIED_REFERENCE_MARK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { text: out.replace(new RegExp(`${mark}(?:[\\s、,，]*${mark})+`, "g"), UNVERIFIED_REFERENCE_MARK), dropped };
}

/**
 * 一段正文在引用上有没有问题,有就返回给模型看的那句说明。
 * `also` 是同一份交稿里另外带引用的部分(比如末尾的结构化结果):它引用了真编号,就不算「没有引用」。
 */
export function referenceIssue(text: string, known: readonly string[], also = ""): string | null {
  const { cited, unknown } = checkReferences(text, known);
  if (unknown.length) return `引用了本轮资料包不存在的证据编号（${unknown.slice(0, 6).join("、")}）`;
  if (known.length && text.length >= 200 && !cited.length && !checkReferences(also, known).cited.length) return "正式正文没有引用本轮任何可核对证据";
  return null;
}
