/**
 * 辩论正文：正常正文排版（不是等宽字），证据编号换成小号上标序号，悬停 / 点开看是哪份资料的哪一条；
 * 资料里找不到出处的数字就地加一道不显眼的虚线记号。
 */
import "./debate.css";
import { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { noRemoteImages } from "../../../../core/ai/noRemoteImages";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { replaceNotAfter } from "../../../../core/lib/notAfter";
import { Floating } from "@/components/ui/Floating";
import { CitationIndex, escapeRe, evidenceCard, fieldName, withoutDates, type EvidenceMeta } from "@/lib/debateModel";
import { cn } from "@/lib/utils";

/** 正文 → 带引用链接的 markdown（纯函数，测试直接调） */
export function citedMarkdown(text: string, cite: CitationIndex, unsourced: readonly string[] = []): string {
  let body = text;
  // 找不到出处的数字先标（在引用替换之前，免得碰到序号）。日期里碰巧有同样的数字不标，「22.2%」的整数部分也不当成 22
  for (const raw of [...new Set(unsourced)].filter(r => r && r.length >= 2).sort((a, b) => b.length - a.length)) {
    const plain = withoutDates(body);
    body = replaceNotAfter(body, new RegExp(`${escapeRe(raw)}(?!\\.?\\d)`, "g"), before => !/[\w.\-[]$/.test(before),
      ({ 0: m, index: at }) => (plain.startsWith(m, at) ? `[${m}](#nosrc)` : m));
  }
  // 括号里的一组编号：[ev-a, 2026-11-13]、【ev-a】、〔ev-a〕
  body = body.replace(/[[【〔]\s*((?:ev|calc)-[^\]】〕\n]*)[\]】〕]/g, (_m, inner: string) => {
    const ids = [...inner.matchAll(/\bev-[A-Za-z0-9_-]+\b/g)].map(x => x[0]);
    return ids.map(id => `[${cite.number(id)}](#cite:${id})`).join("");
  });
  // 散写的编号
  body = replaceNotAfter(body, /ev-[A-Za-z0-9_-]+\b/g, before => !/[#:\w]$/.test(before), ([id]) => `[${cite.number(id)}](#cite:${id})`);
  body = body.replace(/\bcalc-[A-Za-z0-9_-]+\b/g, "");
  // 内部字段名换成中文
  body = body.replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, t => { const n = fieldName(t); return n === "数据" ? t : n; });
  // 模型常用单个换行分条（「我方第 1 条…」「我方第 3 条…」），markdown 会把它们并成一段：普通文字行之间换成硬换行
  body = body.replace(/([^\n|])\n(?=[^\n\s#>|*\-\d])/g, "$1  \n");
  return body;
}

/**
 * 引用序号。用行内文字而不是 <button>：浏览器在按钮前后总能断行，序号会单独掉到下一行、后面的句号会跑到行首；
 * 行内文字按排版规则断（debate.css 里再放一个不许断行的字符，把它粘在前面那个字上）。
 * 展开和说明按钮（InfoButton）一个规矩：移上去临时展开，点了固定住，再点一次或点别处才关。
 * 手机上点一下，浏览器会先当成「移上去」再当成点击：只做「点一下就切换」的话，卡片刚展开就关掉了。
 */
export function Cite({ n, meta }: { n: number; meta?: EvidenceMeta }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState<false | "hover" | "pinned">(false);
  const pin = () => setOpen(now => (now === "pinned" ? false : "pinned"));
  const hover = (on: boolean) => setOpen(now => (now === "pinned" ? now : on ? "hover" : false));
  const card = evidenceCard(meta);
  return <sup className="dbt-cite">
    <span ref={ref} role="button" tabIndex={0} aria-label={`引用 ${n}${card ? `：${card.title}` : ""}`} aria-expanded={!!open}
      onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)} onClick={pin} onBlur={() => setOpen(false)}
      onKeyDown={e => { if (!isImeComposing(e) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pin(); } }}>{n}</span>
    {open && <Floating anchor={ref} align="center" prefer="above" role="tooltip" className="tooltip dbt-cite-card" onDismiss={open === "pinned" ? () => setOpen(false) : undefined}>
      {card ? <><span className="dbt-cite-title">{card.title}</span>{card.detail && <span className="tooltip-hint">{card.detail}</span>}</> : <span>本场资料里的第 {n} 条引用</span>}
    </Floating>}
  </sup>;
}

/** 一串证据编号 → 上标序号（结构化结论里每条后面跟的那几个） */
export function Cites({ ids, cite }: { ids: readonly string[]; cite: CitationIndex }) {
  if (!ids.length) return null;
  return <>{ids.map(id => <Cite key={id} n={cite.number(id)} meta={cite.meta[id]} />)}</>;
}

/** 一句短文字（结构化结论里的）：里面写到的编号、找不到出处的数字一样处理，但不走 markdown 段落 */
export function InlineText({ text, cite, unsourced = [] }: { text: string; cite: CitationIndex; unsourced?: readonly string[] }) {
  return <DebateText text={text} cite={cite} unsourced={unsourced} inline />;
}

export function DebateText({ text, cite, unsourced = [], inline = false, className }: {
  text: string; cite: CitationIndex; unsourced?: readonly string[]; inline?: boolean; className?: string;
}) {
  const body = citedMarkdown(text, cite, unsourced);
  const md = <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    ...noRemoteImages,
    ...(inline ? { p: ({ children }) => <>{children}</> } : {}),
    a: ({ href, children }) => {
      if (href?.startsWith("#cite:")) { const id = href.slice(6); return <Cite n={cite.number(id)} meta={cite.meta[id]} />; }
      if (href === "#nosrc") return <span className="dbt-nosrc" title="资料里没找到这个数字的出处，也没写算式">{children}</span>;
      return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
    },
  }}>{body}</ReactMarkdown>;
  return inline ? <span className={className}>{md}</span> : <div className={cn("dbt-prose", className)}>{md}</div>;
}
