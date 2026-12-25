import { useRef, useState } from "react";
import { addNote, type Note } from "@/lib/notes";
import type { RotationTheme } from "./types";
import { useDraft } from "@/lib/useDraft";
import { beijingText } from "../../../core/lib/beijingTime.ts";

const noteTitle = (name: string, day: string, id?: string) => `题材预期 · ${name} · ${day}${id ? " · " + id : ""}`;
/** tags = 并进这条题材线的标签：在「人形机器人」名下写过的预期，到「机器人」这条线里照样找得到 */
export function findExpectation(notes: Note[], name: string, day: string, id?: string, tags: readonly string[] = []) {
  return notes.find(n => n.title === noteTitle(name, day, id) || (id && n.title.startsWith("题材预期 · ") && n.title.endsWith(` · ${day} · ${id}`)))
    ?? (id ? undefined : notes.find(n => tags.some(tag => n.title === noteTitle(tag, day))));
}

export function ThemeExpectations({ name, identity, tags, dates, date, trend, notes, onSave }: { name: string; identity?: string; tags?: readonly string[]; dates: string[]; date: string; trend?: Pick<RotationTheme,"series">; notes:Note[]; onSave:(notes:Note[])=>void }) {
  // 没保存的预期留草稿，键带题材和复盘日；保存成功就删
  const [draft, setDraft] = useDraft(`theme-expectation:${identity ?? name}:${date}`);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  async function save() {
    if (!draft.trim() || lock.current) return;
    lock.current = true;
    setSaving(true); setMessage("");
    try {
      onSave(await addNote("复盘", noteTitle(name, date, identity), draft.trim(), { page: "/shortline/themes", date }));
      setDraft(""); setMessage("预期已存入复盘记录。");
    } catch (error) { setMessage(error instanceof Error ? error.message : "保存失败，请重试。"); }
    finally { lock.current = false; setSaving(false); }
  }
  return <section className="glass space-y-3 p-4" aria-label="历史预期与实际">
    <h3 className="text-body font-semibold text-1">历史预期与实际</h3>
    <div className="overflow-x-auto"><table className="w-full text-left text-caption"><thead className="text-micro text-3"><tr>
      <th className="py-2">复盘日</th><th>次日预期</th><th>下一交易日实测</th></tr></thead><tbody>
      {dates.map((d, i) => {
        const note = findExpectation(notes, name, d, identity, tags);
        const next = dates[i + 1];
        return <tr key={d} className="border-t border-line"><td className="whitespace-nowrap py-2 pr-3 font-mono text-2">{d.slice(5)}</td>
          <td className="break-words pr-2">{note ? <>{note.content}<small className="num block text-micro text-3">记录于 {beijingText(note.ts)}</small></> : "未记录"}</td>
          <td>{!next ? "待次日收盘" : trend?.series[i + 1] != null ? `${next.slice(5)} · ${trend.series[i + 1]} 只涨停` : "当日题材样本缺失"}</td></tr>;
      })}
    </tbody></table></div>
    <label className="block text-caption text-2">{date} 的次日预期
      <textarea maxLength={1500} rows={2} value={draft} onChange={e => setDraft(e.target.value)} className="mt-1 block w-full rounded border border-line-strong bg-selected p-2 text-body text-1" />
    </label>
    <button type="button" onClick={() => void save()} disabled={saving || !draft.trim()} className="inline-flex h-7 items-center rounded border border-line-strong px-2.5 text-caption font-medium text-1 hover:bg-layer disabled:opacity-50">{saving ? "保存中…" : "保存预期"}</button>
    {message && <p role="status" className="text-caption text-2">{message}</p>}
  </section>;
}
