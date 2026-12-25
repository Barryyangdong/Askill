// 仓位以前写成「几成」（3 成 = 总资产的 30%），2026-12-25 起程序写的句子一律写百分比。
// 已经存下的文字不会自己变：旧版本模式的规则说明、旧回测报告里的规则、当时留存的次日计划，还是「几成」。
// 这些从接口读出来时在这里换成百分比，页面上不再出现两种说法。
// 只换程序写的句子所在的字段（规则文字、开仓原因、风控说明），不碰名称这类用户自己起的字。

/** 「3 成」「4.5 成以内」：数字、空格、成，后面是句子的停顿或结尾（不会碰到「3 成交」这类词） */
const SHARE = /(\d+(?:\.\d+)?) 成(以内)?(?=[；，。、）（()\s→]|$)/g;

/** 一句程序写的话里的「几成」换成百分比；没有就原样返回 */
export function shareAsPercent(text: string): string {
  if (!text.includes("成")) return text;
  return text.replaceAll("今天买成的成数", "今天买进的仓位")
    .replace(SHARE, (_all, n: string, within?: string) => `${Number((Number(n) * 10).toFixed(6))}%${within ? " 以内" : ""}`);
}

/** 程序写的句子放在这几个字段里：规则的一行、几行规则文字、开仓原因、没买成和对照里的原因 */
const SENTENCE_KEYS = new Set(["text", "open_reason", "reason", "rules_text", "strict_rules_text"]);

/**
 * 把一份接口返回里程序写的句子换成现在的说法（就地改，返回同一个对象）。
 * 新写出来的句子本来就是百分比，过一遍不会变。
 */
export function currentWording<T>(payload: T): T {
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (typeof value === "string") { if (SENTENCE_KEYS.has(key)) record[key] = shareAsPercent(value); }
      else if (Array.isArray(value) && SENTENCE_KEYS.has(key) && value.every((v) => typeof v === "string")) record[key] = (value as string[]).map(shareAsPercent);
      else if (value && typeof value === "object") walk(value);
    }
  };
  walk(payload);
  return payload;
}
