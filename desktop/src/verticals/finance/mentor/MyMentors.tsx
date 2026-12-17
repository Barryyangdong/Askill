// 自己加的人物：只有原帖和素材，没有人格档案。添加、导入都在大厅底部。
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Upload, UserPlus } from 'lucide-react';
import { isImeComposing } from '../../../core/lib/hotkeys';
import { mentorApi, type Mentor } from '@/lib/distillation';

const errorText = (e: unknown) => e instanceof Error ? e.message : '操作未完成，请重试。';

export async function importPackFile(file: File) {
  if (file.size > 32 * 1024 * 1024) throw new Error('标准 JSON 人物包最大为 32 MiB。');
  const text = await file.text();
  let pack: unknown;
  try { pack = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法解析 JSON，请检查人物包文件格式。'); }
  return mentorApi.importPack(pack);
}

export function MentorPicker({items, current, onSelect, onCreate, onImported}: {items: Mentor[]; current?: Mentor; onSelect: (id: string) => void; onCreate: (item: Mentor) => void; onImported: (item: Mentor) => void}) {
  const [menu, setMenu] = useState<'list' | 'create' | 'import' | null>(null);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const chooseFile = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const importButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (menu === 'import') importButton.current?.focus(); }, [menu]);
  const close = () => { setMenu(null); trigger.current?.focus(); };
  const open = (next: typeof menu) => { setError(''); setMenu(next); };
  useEffect(() => {
    if (!menu || busy) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setMenu(null);
    }
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isImeComposing(event)) { setMenu(null); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onEscape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', onEscape); };
  }, [menu, busy]);
  async function save(load: () => Promise<Mentor>, done: (person: Mentor) => void) {
    if (busy) return;
    setBusy(true); setError('');
    try { const person = await load(); done(person); setName(''); close(); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return <div ref={picker} className="mentor-person-picker" onBlur={event => {
    if (!busy && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
  }}>
    <button ref={trigger} className="mentor-button mh-others" type="button" aria-label="没有档案的人物，以及添加人物"
      aria-expanded={!!menu} aria-controls="mentor-person-menu" aria-busy={busy}
      onClick={() => { if (!busy) open(menu ? null : 'list'); }}>
      <span>{current?.name ?? '其他人物'}</span>{items.length > 0 && !current && <span className="num">{items.length}</span>}<ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div id="mentor-person-menu" className="mentor-person-menu" hidden={!menu}>
      <div hidden={menu !== 'list'}>
        {items.length > 0 && <p className="mh-others-note">公开原帖太少，还没蒸馏出档案，只能看原帖</p>}
        <div className="mentor-person-list" role="group" aria-label="人物名单">
          {items.map(m => <button key={m.id} type="button" aria-pressed={current?.id === m.id}
            onClick={() => { if (current?.id !== m.id) onSelect(m.id); close(); }}>
            <span>{m.name}</span>{current?.id === m.id && <Check size={14} aria-hidden="true"/>}
          </button>)}
        </div>
        <div className="mentor-person-actions">
          <button type="button" onClick={() => open('create')}><UserPlus size={15}/>添加人物</button>
          <button type="button" onClick={() => open('import')}><Upload size={15}/>导入人物包</button>
        </div>
      </div>
      {menu === 'create' && <form className="mentor-person-form" onSubmit={e => {
        e.preventDefault(); if (name.trim()) void save(() => mentorApi.create(name.trim()), onCreate);
      }}>
        <label>人物名称<input autoFocus required maxLength={36} value={name} onChange={e => setName(e.target.value)}/></label>
        <div className="mentor-toolbar"><button className="mentor-button is-primary" disabled={busy || !name.trim()}>{busy ? '正在创建…' : '创建'}</button>
          <button className="mentor-button" type="button" disabled={busy} onClick={close}>取消</button></div>
      </form>}
      <div hidden={menu !== 'import'} className="mentor-person-form">
        <h2>导入人物包</h2>
        <button ref={importButton} type="button" className="mentor-button" disabled={busy} onClick={() => chooseFile.current?.click()}>{busy ? '正在导入…' : '选择 JSON 文件'}</button>
        <input type="file" hidden ref={chooseFile} accept=".json,application/json" aria-label="选择标准 JSON 人物包" onChange={e => {
          const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
          if (file) void save(() => importPackFile(file), onImported);
        }}/>
        <a className="text-caption text-3 underline underline-offset-2 hover:text-1" href="/mentor-pack-format.md" target="_blank" rel="noreferrer">人物包格式</a>
      </div>
      {error && <p className="mentor-error" role="alert">{error}</p>}
    </div>
  </div>;
}
