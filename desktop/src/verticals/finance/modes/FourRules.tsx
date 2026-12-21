import { useState } from "react";
import type { RuleSentence } from "./types";

/**
 * 四句规矩：每句标题、正文（后端可能写成多行，每行一条，比如每条卖法一行）；「精确条件」是句子右侧的小链接，展开在句子下方。
 * 规矩页签、今天的空状态、盘中版共用。
 */
export function FourRules({ rules }: { rules: readonly RuleSentence[] }) {
  return <ol className="modes-four">{rules.map((r) => <RuleItem key={r.key} rule={r} />)}</ol>;
}

/**
 * 一行太长就拆成一条一行：「什么行情出手」（几个打法各有出手条件时很长）在分号处断开；
 * 「怎么卖」几个打法卖法不同时按句号分到各打法一行。其余照后端给的行。
 */
const LONG_LINE = 28;
export function ruleLines(r: Pick<RuleSentence, "key" | "text">): string[] {
  const lines = r.text.split("\n").map((x) => x.trim()).filter(Boolean);
  const cut = r.key === "when" ? /[；;]/ : r.key === "sell" ? /。/ : null;
  if (!cut) return lines;
  return lines.flatMap((l) => l.length > LONG_LINE ? l.split(cut).map((x) => x.trim()).filter(Boolean) : [l]);
}

function RuleItem({ rule: r }: { rule: RuleSentence }) {
  const [open, setOpen] = useState(false);
  const lines = ruleLines(r);
  return <li>
    <span className="modes-four-title">{r.title}</span>
    <div className="modes-four-body">
      {lines.length > 1 ? <ul className="modes-four-lines">{lines.map((l, i) => <li key={i} className="modes-four-text">{l}</li>)}</ul>
        : <p className="modes-four-text">{lines[0] ?? r.text}</p>}
      {open && r.detail.length > 0 && <ul className="modes-four-detail">{r.detail.map((d, i) => <li key={i}>{d}</li>)}</ul>}
    </div>
    {r.detail.length > 0 ? <button type="button" className="modes-four-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "精确条件"}</button> : <span />}
  </li>;
}
