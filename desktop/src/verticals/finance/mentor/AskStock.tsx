// 「拿一只票来问」：输代码、名称或拼音，选中就把票交给他。
import { useId, useState, type KeyboardEvent } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { isImeComposing } from '../../../core/lib/hotkeys';
import { useStockPicker } from '@/lib/mentorWorld';

export function AskStock({ onPick, placeholder = '输入代码、名称或拼音', label = '拿一只票来问', busy }: {
  onPick: (symbol: string, name?: string) => void; placeholder?: string; label?: string; busy?: boolean;
}) {
  const [text, setText] = useState(''), [open, setOpen] = useState(false), [at, setAt] = useState(0);
  const id = useId();
  const { matches, loading, error } = useStockPicker(text);
  const code = /^\d{6}$/.test(text.trim()) ? text.trim() : '';
  const shown = open && text.trim() !== '';
  const pick = (symbol: string, name?: string) => { setText(''); setOpen(false); onPick(symbol, name); };
  const go = () => { const m = matches[at] ?? matches[0]; if (m) pick(m.symbol, m.name); else if (code) pick(code); };
  function key(e: KeyboardEvent) {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); go(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(n => Math.min(n + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(n => Math.max(n - 1, 0)); }
    else if (e.key === 'Escape') setOpen(false);
  }
  return <div className="mx-ask" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <Search size={18} aria-hidden="true"/>
    <input type="text" role="combobox" aria-label={label} aria-expanded={shown} aria-controls={id} autoComplete="off" spellCheck={false} disabled={busy}
      aria-activedescendant={shown && matches[at] ? `${id}-${at}` : undefined}
      placeholder={placeholder} value={text} onFocus={() => setOpen(true)} onKeyDown={key}
      onChange={e => { setText(e.target.value); setOpen(true); setAt(0); }}/>
    <button type="button" className="mx-ask-go" aria-label="问" disabled={busy || (!matches.length && !code)} onClick={go}><ArrowRight size={18}/></button>
    <div id={id} role="listbox" aria-label="找到的股票" className="mx-ask-list" hidden={!shown}>
      {matches.map((m, i) => <button key={m.symbol} id={`${id}-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} onMouseEnter={() => setAt(i)} onMouseDown={e => e.preventDefault()} onClick={() => pick(m.symbol, m.name)}>
        <b>{m.name}</b><span className="num">{m.symbol}</span><small>{m.board}</small></button>)}
      {!matches.length && <p className="mx-dim">{error || (loading ? '正在找…' : '没找到这只 A 股')}</p>}
    </div>
  </div>;
}
