import type { ReactNode } from "react";
import { PanelStudio, revealSavedPanel, type Choice } from "../customize/PanelStudio";
import { arrange, placeAt } from "../customize/arrange";
import { BOARD_COLS, TODAY_PANELS, TODAY_SCENES, panelLinks, todayPanelMeta } from "../todayBoard";
import { BoardGrid } from "./BoardGrid";
import { sortItems } from "./grid";
import { LINK_GROUPS } from "./link";
import { PANEL_ICONS } from "./panelViews";
import { draftChanged, useBoardStore } from "./stores";
import { addPanel, defaultItems, panelCounts, templateNameIssue, TEMPLATE_ITEMS_MAX, TEMPLATE_NAME_MAX, type BoardPanelItem, type BoardTemplate } from "./templates";

const starter: Record<string, [string, number, number][]> = {
  一键精简: [["band", 24, 3], ["breadth", 12, 11], ["alerts", 12, 11], ["liveLadder", 14, 15], ["watchStocks", 10, 15], ["themes", 24, 11]],
  盘前竞价: [["yesterday", 12, 6], ["plan", 12, 6], ["boardFeedback", 12, 13], ["auctionTop", 12, 13], ["auction", 14, 13], ["auctionRank", 10, 13], ["ladderNames", 24, 10]],
  题材跟踪: [["themes", 24, 12], ["allThemes", 8, 18], ["members", 8, 18], ["minute", 8, 9], ["kline", 8, 9], ["flow", 14, 13], ["themeLadder", 10, 13]],
};

export const watchPresetNames = Object.keys(starter);

export function watchPreset(name: string): BoardPanelItem[] {
  const base = defaultItems();
  return arrange(starter[name]!.map(([panel, w, h]) => {
    const it = base.find(item => item.panel === panel)!;
    return { ...it, w: Math.max(w, it.minW ?? 1), h: Math.max(h, it.minH ?? 1), x: 0 };
  }), BOARD_COLS);
}

function choice(panel: string, id = panel): Choice {
  const meta = todayPanelMeta(panel)!;
  const Icon = PANEL_ICONS[meta.icon];
  return { id, title: meta.title, icon: <Icon aria-hidden />, group: TODAY_SCENES[meta.scene]!.title,
    detail: meta.desc + (meta.noReplay ? " 不支持回放。" : "") };
}

export function WatchStudio({ draft, notes, initial }: { draft: BoardTemplate; notes?: ReactNode; initial?: string }) {
  const s = useBoardStore();
  const creating = draft.version == null;
  const issue = templateNameIssue(s.doc, draft.name, draft.id);
  const changed = draftChanged(s);
  const saveLabel = creating ? "保存为模板" : "保存布局";
  const items = draft.items;
  const order = sortItems(items);
  const counts = panelCounts(items);
  const current = order.map(it => {
    const c = choice(it.panel, it.i);
    if (counts[it.panel]! > 1) c.title += " · " + (items.filter(o => o.panel === it.panel).sort((a, b) => a.i.localeCompare(b.i, "en", { numeric: true })).indexOf(it) + 1);
    return c;
  });
  const library = TODAY_PANELS.map(p => {
    const n = counts[p.id] ?? 0;
    const c = choice(p.id);
    if (n) c.detail = "已添加 " + n + " 个 · " + c.detail;
    if (p.single && n) c.disabled = "已添加 · 每套限一个";
    else if (items.length >= TEMPLATE_ITEMS_MAX) c.disabled = "已达 " + TEMPLATE_ITEMS_MAX + " 个上限";
    return c;
  }).sort((a, b) => Number(!!a.disabled) - Number(!!b.disabled));
  const add = (id: string) => {
    const next = addPanel(items, id);
    const added = next.find(it => !items.some(o => o.i === it.i));
    if (added) s.setItems(next);
    return added?.i;
  };
  const resize = (it: BoardPanelItem, w: number, h: number) => {
    // 面板靠右时，主动选择更宽的尺寸要向左腾出空间。
    s.setItems(arrange(order.map(o => o.i === it.i ? { ...o, w, h, x: Math.min(it.x, BOARD_COLS - w) } : o), BOARD_COLS));
  };
  return <PanelStudio title="盯盘" initial={initial} current={current} library={library} add={add} remove={s.remove}
    move={(id, to) => s.setItems(placeAt(items, id, to, BOARD_COLS))}
    presets={[...watchPresetNames.map(title => ({ title, run: () => s.setItems(watchPreset(title), false) })),
      { title: "恢复默认", run: s.resetDraft }, { title: "清空", run: s.clearDraft }]}
    undo={s.undo} redo={s.redo} canUndo={s.canUndo} canRedo={s.canRedo} busy={s.saving} blocked={!!s.conflict || !!issue || !changed} saveLabel={saveLabel}
    cancel={s.cancelEdit} save={async reveal => {
      await s.finishEdit();
      if (reveal && !useBoardStore.getState().draft) revealSavedPanel(`[data-watch-panel="${CSS.escape(reveal)}"]`);
    }} notes={<>{notes}{issue && <p role="alert" className="ps-error">{issue}</p>}</>}
    header={<div className="wt-name-field">
      <label className="ps-field">{creating ? "新模板" : "模板名称"}<input aria-label="模板名称" aria-invalid={!!issue} value={draft.name}
        maxLength={TEMPLATE_NAME_MAX} onChange={e => s.rename(e.target.value)} /></label>
      {creating && <small>{s.draftBase ? "保留内置看板，" : ""}保存后才创建</small>}
    </div>}
    hint="拖卡片移动，拖右下角缩放"
    preview={({ selected, pick }) => <>
      {draft.deck && <div className="ps-note">首屏速览 · 固定在面板上方<button type="button" className="ml-auto" onClick={() => s.setDeck(false)}>隐藏速览</button></div>}
      <BoardGrid items={items} cols={BOARD_COLS} gap={4} rowHeight={7} narrowPx={0} editing label="盯盘布局预览"
        onChange={s.setItems} onNudge={s.nudge} onSelectItem={pick} onRemove={s.remove}
        describe={it => current[order.indexOf(it)]!.title} renderItem={it => {
          const i = order.indexOf(it), c = current[i]!;
          return <div className="ps-card" data-drag-handle data-touch-grip data-selected={it.i === selected || undefined} title={c.title}>
            <small>{String(i + 1).padStart(2, "0")}</small>{c.icon}<strong>{c.title}</strong><em>{it.w} × {it.h}</em>
          </div>;
        }} />
    </>}
    settings={id => {
      const it = items.find(o => o.i === id)!;
      const meta = todayPanelMeta(it.panel)!;
      return <>
        <div className="ps-pair">
          <label className="ps-field">宽<select aria-label="面板宽度" value={it.w} onChange={e => resize(it, +e.target.value, it.h)}>
            {Array.from({ length: BOARD_COLS - meta.min.w + 1 }, (_, i) => i + meta.min.w).map(n => <option key={n} value={n}>{n} 格</option>)}
          </select></label>
          <label className="ps-field">高<select aria-label="面板高度" value={it.h} onChange={e => resize(it, it.w, +e.target.value)}>
            {Array.from(new Set([...Array.from({ length: 40 - meta.min.h + 1 }, (_, i) => i + meta.min.h), it.h])).map(n => <option key={n} value={n}>{n} 格</option>)}
          </select></label>
        </div>
        <div className="ps-pair">
          <button type="button" className="ps-note" disabled={meta.min.w > 12} onClick={() => resize(it, 12, it.h)}>半行</button>
          <button type="button" className="ps-note" onClick={() => resize(it, 24, it.h)}>整行</button>
          <button type="button" className="ps-note" onClick={() => resize(it, meta.size.w, meta.size.h)}>原尺寸</button>
        </div>
        {panelLinks(meta) && <label className="ps-field">联动<select aria-label="面板联动" value={it.link} onChange={e => void s.setLink(id, +e.target.value)}>
          <option value={0}>{draft.deck ? "跟随本页" : "不联动"}</option>
          {LINK_GROUPS.map(g => <option key={g} value={g}>第 {g} 组</option>)}
        </select></label>}
      </>;
    }}
    options={<>
      <label><input type="checkbox" checked={!!draft.deck} onChange={e => s.setDeck(e.target.checked)} />显示首屏速览</label>
      <label><input type="checkbox" checked={s.draftDefault} disabled={s.doc.defaultId === draft.id} onChange={e => s.setDraftDefault(e.target.checked)} />打开盯盘时默认使用</label>
    </>} />;
}
