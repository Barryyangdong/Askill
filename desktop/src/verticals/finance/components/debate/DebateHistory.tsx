/**
 * 多空辩论记录：每条一行 —— 倾向色标、一句话结论、日期；点开是同一套结果页（老归档按正文尽力还原）。
 */
import "./debate.css";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, History, Search, Trash2 } from "lucide-react";

import { JourneyLink } from "@/components/JourneyLink";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { archiveSummary, buildDebateView, headlineReason, leanOf, snapshotFromArchive } from "@/lib/debateModel";
import { deleteNote, type Note } from "@/lib/notes";
import { maskPrivateText } from "@/lib/privacy";
import { useSymbolIndex } from "@/lib/useSymbolSuggest";
import { beijingText } from "../../../../core/lib/beijingTime.ts";
import { DebateResult } from "./DebateResult";

const symbolOf = (n: Note) => n.symbol ?? /(\d{6})\s*$/.exec(n.title)?.[1] ?? "";
const sideOf = (lean: string | null) => (lean === "pro" || lean === "strong_pro" ? "pro" : lean === "con" || lean === "strong_con" ? "con" : "none");

export function DebateHistoryRow({ note, open, onToggle, onDelete, deleting, hide, names }: {
  note: Note; open: boolean; onToggle: () => void; onDelete?: () => void; deleting?: boolean; hide?: boolean; names?: Record<string, string>;
}) {
  const sum = archiveSummary(note.content);
  const l = leanOf(sum.lean);
  const code = symbolOf(note);
  const shown = (t: string) => (hide ? maskPrivateText(t) : t);
  // 一句话超过 30 个字截断，悬停看全文
  // 左边的倾向标签已说了哪方，这里只留理由
  const head = shown(headlineReason(sum.headline));
  return <li className="dbt-hist" data-open={open || undefined}>
    <div className="dbt-hist-row">
      <button type="button" className="dbt-hist-main" aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown aria-hidden strokeWidth={1.75} /> : <ChevronRight aria-hidden strokeWidth={1.75} />}
        <span className="dbt-lean-chip" data-side={sideOf(sum.lean)}>{l?.label ?? (sum.judged ? "没写倾向" : "没出结论")}</span>
        <span className="dbt-hist-name">{names?.[code] ?? code}</span>
        <span className="dbt-hist-head" title={head.length > 30 ? head : undefined}>{head ? (head.length > 30 ? `${head.slice(0, 30)}…` : head) : l ? "没有写出一句话结论" : sum.judged ? "综合判断写了，没写明偏向哪一方，点开看原文" : "这一场没走到综合判断，点开看双方已写出的陈述"}</span>
        <span className="dbt-hist-date num">{beijingText(note.ts, "datetime")}</span>
      </button>
      {onDelete && <button type="button" disabled={deleting} onClick={onDelete} className="dbt-hist-del" title="删除这份记录" aria-label="删除这份记录"><Trash2 strokeWidth={1.75} /></button>}
    </div>
    {open && <div className="dbt-hist-body">
      <DebateResult view={buildDebateView(snapshotFromArchive(code, shown(note.content)))} name={names?.[code]} savedAt={note.ts}
        action={<JourneyLink className="dbt-hist-link" to={`/notes?id=${encodeURIComponent(note.id)}`}>在研究记录中打开</JourneyLink>} />
    </div>}
  </li>;
}

export function DebateHistory({ notes, onChange, names }: { notes: Note[]; onChange: (notes: Note[]) => void; names?: Record<string, string> }) {
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { on: hide } = usePrivacyMode();
  const all = useMemo(() => notes.filter(n => n.kind === "多空辩论"), [notes]);
  // 记录里别的股票只有代码：用本机那份股票名单补上名字（有记录才去取）
  const index = useSymbolIndex(all.length > 0);
  const known = useMemo(() => {
    const codes = new Set(all.map(symbolOf));
    const out: Record<string, string> = {};
    for (const row of index?.rows ?? []) if (codes.has(row.code) && row.name) out[row.code] = row.name;
    return { ...out, ...names };
  }, [all, index, names]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(n => !q || `${n.title}\n${known[symbolOf(n)] ?? ""}\n${n.content}`.toLowerCase().includes(q)).sort((a, b) => b.ts - a.ts);
  }, [all, query, known]);
  return <section className="dbt-history" aria-label="多空辩论记录">
    <header className="dbt-history-head">
      <h3><History aria-hidden strokeWidth={1.75} />多空辩论记录</h3>
      <label className="dbt-history-search"><Search aria-hidden strokeWidth={1.75} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜代码、名称或内容" aria-label="搜索辩论记录" /></label>
    </header>
    {error && <p role="alert" className="text-caption text-1 err-icon">{error}</p>}
    {rows.length === 0 ? <p className="dbt-empty">{query ? "没有匹配的记录。" : "辩完一场，结论会存在这里（只存在这台电脑上）。"}</p>
      : <ul className="dbt-hist-list">{rows.map(n => <DebateHistoryRow key={n.id} note={n} names={known} hide={hide} open={openId === n.id} deleting={deleting === n.id}
        onToggle={() => setOpenId(openId === n.id ? null : n.id)}
        onDelete={async () => { setDeleting(n.id); setError(""); try { onChange(await deleteNote(n.id)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setDeleting(null); } }} />)}</ul>}
  </section>;
}
