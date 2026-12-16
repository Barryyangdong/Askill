import { useEffect, useState } from "react";
import { GripVertical } from "lucide-react";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { backend } from "@/lib/backend";
import { panelIcon } from "../../review/feed/depthIcons";
import { moveTo } from "./arrange";
import { CustomizeButton, PanelStudio, revealSavedPanel, type Preview } from "./PanelStudio";
import { compactFeed, feedChoices, feedRows, fullFeed, readFeed, type FeedChoice, type FeedKind, type FeedLayout } from "./feedLayout";
import { useSortHandle } from "./useSortHandle";

const scopes = {
  market: { key: "panel-order", title: "市场复盘", overview: "显示首屏图表" },
  stats: { key: "panel-history", title: "历史与统计", overview: "显示统计结论" },
  theme: { key: "panel-detail", title: "题材复盘", overview: "显示题材格局" },
};
function previewIcon(c: FeedChoice) {
  const Icon = panelIcon(c.id);
  return { ...c, icon: <Icon size={15} aria-hidden /> };
}
function FeedPreview({ kind, draft, selected, move, pick }: Preview & { kind: FeedKind; draft: FeedLayout }) {
  const drag = useSortHandle(move);
  const groups: { name: string; items: FeedChoice[] }[] = [];
  for (const id of draft.order) {
    const item = feedChoices[kind].find(c => c.id === id)!;
    if (groups.at(-1)?.name !== item.group) groups.push({ name: item.group, items: [] });
    groups.at(-1)!.items.push(item);
  }
  return <>
    {kind === "market" && draft.band && <div className="ps-note">指标带</div>}
    {draft.overview && scopes[kind].overview && <div className="ps-note">{scopes[kind].overview.slice(2)}</div>}
    {groups.map(g => <div className="ps-preview-group" key={g.items[0]!.id}>
      <h3>{g.name}</h3>
      {feedRows(kind, g.items, c => c.id, draft.wide).map(row => <div className="ps-preview-row" key={row[0]!.id}>
        {row.map(c => <button type="button" key={c.id} title={c.title} className="ps-preview-card" data-selected={selected === c.id || undefined}
          data-sort-id={c.id} onClick={() => pick(c.id)} onKeyDown={e => {
            if (isImeComposing(e)) return;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault(); move(c.id, draft.order.indexOf(c.id) + (e.key === "ArrowDown" ? 1 : -1));
            }
          }}>
          <span className="ps-grip" aria-hidden onPointerDown={e => drag(e, c.id)}><GripVertical size={14} /></span>
          <small>{String(draft.order.indexOf(c.id) + 1).padStart(2, "0")}</small><strong>{c.title}</strong>
        </button>)}
      </div>)}
    </div>)}
  </>;
}

interface RecordState { kind: FeedKind; revision: number; layout: FeedLayout }
function Editor({ initial, close, saved }: { initial: RecordState; close: () => void; saved: (s: RecordState) => void }) {
  const { kind } = initial;
  const [history, setHistory] = useState({ all: [initial.layout], index: 0 });
  const { all, index } = history;
  const draft = all[index]!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const update = (next: FeedLayout) => {
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    const steps = [...all.slice(0, index + 1), next].slice(-61);
    setHistory({ all: steps, index: steps.length - 1 });
  };
  const save = async (reveal?: string) => {
    if (busy || !draft.order.length) return;
    setBusy(true);
    try {
      const result = await backend.savePreference(scopes[kind].key, draft, initial.revision);
      saved({ kind, revision: result.revision, layout: readFeed(kind, result.value) });
      if (reveal) revealSavedPanel(kind === "theme" ? `.theme-chapter[data-chapter="${CSS.escape(reveal)}"]` :
        `[data-panel="${kind === "stats" ? "stats:" : ""}${CSS.escape(reveal)}"]`);
    } catch { setError("保存失败，草稿已保留。请重试，若其他窗口已修改布局，请取消并刷新后再编辑。"); }
    finally { setBusy(false); }
  };
  const choices = feedChoices[kind];
  const current = draft.order.map(id => previewIcon(choices.find(c => c.id === id)!));
  return <PanelStudio title={scopes[kind].title} current={current}
    library={choices.map(c => ({ ...previewIcon(c), disabled: draft.order.includes(c.id) ? "已添加" : undefined })).sort((a, b) => Number(!!a.disabled) - Number(!!b.disabled))}
    add={id => { update({ ...draft, order: [...draft.order, id] }); return id; }}
    remove={id => update({ ...draft, order: draft.order.filter(k => k !== id), wide: draft.wide.filter(k => k !== id) })}
    move={(id, to) => update({ ...draft, order: moveTo(draft.order, draft.order.indexOf(id), to) })}
    preview={p => <FeedPreview {...p} draft={draft} kind={kind} />}
    settings={id => choices.find(c => c.id === id)?.pair && <label className="ps-field">
      <input type="checkbox" checked={draft.wide.includes(id)}
        onChange={e => update({ ...draft, wide: e.target.checked ? [...draft.wide, id] : draft.wide.filter(k => k !== id) })} />独占一行</label>}
    options={<>
      {kind === "market" && <label><input type="checkbox" checked={draft.band} onChange={e => update({ ...draft, band: e.target.checked })} />显示指标带</label>}
      <label><input type="checkbox" checked={draft.overview} onChange={e => update({ ...draft, overview: e.target.checked })} />{scopes[kind].overview}</label>
    </>}
    hint="拖动手柄排序，也可直接指定位置"
    presets={[
      { title: "一键精简", run: () => update(compactFeed(kind)) },
      { title: "恢复默认", run: () => update(fullFeed(kind)) },
    ]}
    undo={() => setHistory({ all, index: Math.max(0, index - 1) })} redo={() => setHistory({ all, index: Math.min(all.length - 1, index + 1) })}
    canUndo={!!index} canRedo={index < all.length - 1} busy={busy} blocked={!current.length}
    notes={(error || !current.length) && <p className="ps-error" role="alert">{error || "请至少保留一个面板"}</p>}
    cancel={close} save={save} />;
}

/** 只读已保存的偏好，首次点保存时才创建。页面切换和旧请求晚到都不会串用布局。 */
export function useFeedStudio(kind: FeedKind | null) {
  const [record, setRecord] = useState<RecordState>();
  const [edit, setEdit] = useState<RecordState>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setFailed(false); setEdit(undefined); setRecord(undefined);
    if (!kind) return;
    let gone = false;
    void backend.preference(scopes[kind].key).then(r => {
      if (!gone) setRecord({ kind, revision: r.revision, layout: readFeed(kind, r.value) });
    }).catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [kind, retry]);
  const current = record?.kind === kind ? record : undefined;
  return {
    layout: current?.layout,
    button: kind && <CustomizeButton disabled={!current && !failed} onClick={() => failed ? setRetry(n => n + 1) : setEdit(current)}
      title={failed ? "布局读取失败，点击重试" : undefined} />,
    dialog: edit && edit.kind === kind ? <Editor key={kind} initial={edit} close={() => setEdit(undefined)} saved={next => {
      setRecord(next); setEdit(undefined);
    }} /> : failed && kind && <div role="alert" className="ps-error">布局暂未读取，先显示默认面板。<button type="button" onClick={() => setRetry(n => n + 1)}>重试</button></div>,
  };
}
