import type { MentorPack } from "./mentors.ts";

/** The bundled archive stores some transcribed screenshot rows alongside forum posts. */
export function isHoldingsSnapshot(text: string): boolean {
  return /^(?:\[持仓截图\]|【持仓截图】|［持仓截图］)/u.test(text.trimStart());
}

/** Bundled archive timestamps use Shanghai time. A date without a time proves visibility only on a later day. */
export function packEvidenceAtClose(stamp: string, day: string): boolean {
  const publishedDay = stamp.slice(0, 10);
  return publishedDay < day || (publishedDay === day && stamp.length === 16 && stamp.slice(11) <= "15:00");
}

/** Earliest calendar close at which the reported action and its published source coexist. */
export function caseDisclosureDay(c:{nextDate:string;reveal:{publishedAt?:string}}) {
  const stamp=c.reveal.publishedAt;
  if (!stamp) return c.nextDate;
  const day=stamp.slice(0,10);
  return packEvidenceAtClose(stamp,day) ? day : new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString().slice(0,10);
}

export function caseActionLabel(c:{evidenceType?:"author_post"}) {
  return c.evidenceType==="author_post" ? "作者在公开帖中自述的操作" : "成交记录";
}
export function anchorsQuote(method:{quoteDate:string;quoteUrl?:string},quote:MentorPack["quotes"][number]) {
  return method.quoteDate===quote.date && (!method.quoteUrl || method.quoteUrl===quote.url) && quote.origin!=="secondary" && !isHoldingsSnapshot(quote.text);
}

