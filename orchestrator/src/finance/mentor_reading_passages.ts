import type { MentorPack } from "./mentors.ts";
import { anchorsQuote, isHoldingsSnapshot } from "./mentor_pack_evidence.ts";

// Use the same market concepts to find what the author actually watched. An
// archive can contain thousands of short greetings, position updates and OCRs.
const concepts = [
  /涨停|炸板|封板|打板|开板|回封|二封|连板|接力/,
  /昨(?:日|天).*?(?:涨停|强势)|次日|隔日|溢价|持续性|延续|超预期/,
  /题材|板块|主线|主流|同组|龙头|领涨|跟随|联动/,
  /分歧|一致|承接|抛压|换手|放量|缩量|成交量|成交额/,
  /亏钱效应|赚钱效应|跌停|大面|回撤|情绪|普涨|普跌|家数|指数/,
  /防守|仓位|空仓|追高|低吸|风险|止损/,
];
const reasoning = /因为|所以|导致|反而|如果|假如|否则|除非|才会|才能|应该|不该|等到|宁可|更喜欢|关键是|比较难|力度不够/;
const mistake = /犯(?:了|过)?[^。！？\n]{0,10}错|失误|我[^。！？\n]{0,16}(?:吃亏|被套|追高|做错)|(?:思路|操作)[^。！？\n]{0,6}错/;

type Quote = MentorPack["quotes"][number];
export function marketReadingPassages(pack: MentorPack, query: string, before: (date: string) => boolean, limit = 2) {
  const topics = concepts.filter(topic => topic.test(query));
  const methodDates = new Map<string,MentorPack["methods"]>();
  for (const method of pack.methods) {
    methodDates.set(method.quoteDate,[...(methodDates.get(method.quoteDate) ?? []),method]);
  }
  const rows: { quote: Quote; text: string; title: string; score: number; error: boolean }[] = [];
  for (const quote of pack.quotes) {
    if (quote.origin === "secondary" || !before(quote.date) || isHoldingsSnapshot(quote.text)) continue;
    // Quoted thread replies can contain another user's words. Only consider a
    // contiguous excerpt of the author's own response ahead of such a block.
    const ownReply = quote.text.trimStart().replace(/^(?:\[引用原文已无法访问\]|\[淘股吧\]|\s)+/u,"");
    const source = ownReply.split(/\[引用原文|【引用原文|原帖由[^\n]{0,45}发表|\n\s*引用\s*[:：]/u, 1)[0]!.trim();
    const anchor = methodDates.get(quote.date)?.find(m=>anchorsQuote(m,quote));
    let best: typeof rows[number] | undefined;
    for (let start = 0; start < source.length; start += 340) {
      const text = source.slice(start, start + 460).trim();
      const overlap = topics.filter(topic => topic.test(text)).length;
      if (overlap && text.length >= 12 && (anchor || reasoning.test(text) || mistake.test(text))) {
        const error = mistake.test(text);
        const score = overlap * 2 + Number(reasoning.test(text)) * 2 + Number(!!anchor) * 2 + Number(error);
        if (!best || best.score < score) best = {quote, text, title:anchor?.title ?? "历史复盘发言", score, error};
      }
      if (start + 460 >= source.length) break;
    }
    if (best) rows.push(best);
  }
  rows.sort((a,b) => b.score - a.score || a.quote.date.localeCompare(b.quote.date));
  const result: typeof rows = [];
  const usedText = new Set<string>();
  const add = (row: typeof rows[number]) => {
    const key = row.text.replace(/[\s\p{P}]/gu,"");
    if (result.length < limit && !usedText.has(key)) { result.push(row); usedText.add(key); }
  };
  if (rows[0]) add(rows[0]);
  // Keep a relevant self-critique alongside a reading, when the archive has one.
  const alternative = rows.find(row => row.error !== rows[0]!.error && row.score >= rows[0]!.score - 3);
  if (alternative) add(alternative);
  for (const row of rows) { if (result.length >= limit) break; add(row); }
  return result;
}
