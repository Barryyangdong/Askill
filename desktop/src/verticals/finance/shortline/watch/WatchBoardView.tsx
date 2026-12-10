/**
 * 盯盘的「看板」形态：一块可以自己排版的网格，面板从注册表（todayBoard.ts）取，版面存成模版（templates.ts）。
 * - 模版条：切换模版、编辑模版、新建模版；编辑态工具条：改名、添加面板（面板库）、重置、清空、设为默认、删除模版、取消、完成。
 * - 面板外框（BoardPanel）：标题、联动编号、编辑态的删除；点个股 / 题材时按联动编号选中，同编号的面板跟着换。
 *   单击个股 = 打开右侧个股抽屉（分时、日 K 在抽屉里）并联动选中；⌘ / Ctrl 点击照旧开完整页。
 * 数据来自 WatchData.tsx 的统一数据源（实时或回放帧）。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check, GripVertical, Link2, Plus, RotateCcw, Star, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/DataState";
import { MountInTurn } from "@/components/ui/MountInTurn";
import { cn } from "@/lib/utils";
import { useChartHeight } from "../../immersive/PanelFrame";
import { BoardChartHeightContext, PanelVariantContext } from "../../review/panelVariant";
import { BOARD_COLS, BOARD_GAP, BOARD_ROW, TODAY_PANELS, panelLinks, todayPanelMeta, type TodayPanelMeta } from "../todayBoard";
import { BoardGrid } from "./BoardGrid";
import { WatchPanelLinkContext, useWatchData, type WatchPanelLink } from "./WatchData";
import { LINK_GROUPS, LINK_NONE, linkCss, linkedOf } from "./link";
import { PANEL_ICONS, WatchPanelView } from "./panelViews";
import { useBoardStore, useShownTemplate } from "./stores";
import { TEMPLATE_MAX, TEMPLATE_NAME_MAX, canAddPanel, panelCounts, userTemplates, type BoardPanelItem, type BoardTemplate } from "./templates";

/** 格子里的图表跟着格子高：图上面的工具行、标题行、下面的来源行要留出的高度（像素） */
const CHART_FIT: Record<string, { reserve: number; min: number }> = {
  path: { reserve: 32, min: 120 },
  minute: { reserve: 112, min: 100 },
  kline: { reserve: 112, min: 100 },
  flow: { reserve: 124, min: 120 },
};

/** 一个面板在看板里的外框 */
export function BoardPanel({ item, meta, editing, link, onLink, onRemove, onClear, children }: {
  item: BoardPanelItem; meta: TodayPanelMeta; editing: boolean; link: WatchPanelLink;
  onLink: (group: number) => void; onRemove: () => void; onClear?: () => void; children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const chartHeight = useChartHeight(body, CHART_FIT[meta.id], meta.flush ? 0 : 20);
  const Icon = PANEL_ICONS[meta.icon];
  const linkable = panelLinks(meta);
  const scope = `[data-watch-panel="${item.i}"]`;
  const css = link.group ? linkCss(scope, link.selection) : "";

  // 单击个股 = 打开右侧个股抽屉（StockLink 自己开，抽屉里有分时和日 K），同时按联动编号选中，同编号的面板（成分股等）跟着换；
  // ⌘ / Ctrl 点击照旧开完整页，不动联动
  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    if (!link.group || editing) return;
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-stock-link]");
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const stock = { code: a.dataset.stockLink!, name: a.textContent?.trim() || a.dataset.stockLink! };
    // 联动会让整块看板重画（几十个面板，还要重算选中样式）：等抽屉先画到屏上（下一帧之后）再联动，抽屉不等看板
    requestAnimationFrame(() => window.setTimeout(() => link.pickStock(stock), 0));
  };
  const select = linkable && (
    <label className="watch-panel-link" title={LINK_HELP}>
      <Link2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
      <select aria-label={`${meta.title}的联动编号`} value={link.group} onChange={e => onLink(Number(e.target.value))} data-no-drag>
        <option value={LINK_NONE}>不联动</option>
        {LINK_GROUPS.map(g => <option key={g} value={g}>{g}</option>)}
      </select>
    </label>
  );
  const remove = editing && (
    <button type="button" className="watch-panel-remove" data-capture-skip aria-label={`删除${meta.title}`} title="从模版里删掉这个面板" onClick={onRemove}>
      <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
  const picked = link.group ? [link.selection.stock?.name, link.selection.theme].filter(Boolean).join(" · ") : "";
  return (
    <section className={cn("watch-panel", meta.bare && "watch-panel-bare")} data-watch-panel={item.i} data-panel={meta.id} aria-label={meta.title}
      onClickCapture={onClickCapture}>
      {css && <style>{css}</style>}
      {(!meta.bare || editing) && (
        <header className="watch-panel-head" data-drag-handle={editing ? "true" : undefined}>
          {editing && <GripVertical className="watch-panel-grip h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" data-capture-skip />}
          <Icon className="h-3.5 w-3.5 shrink-0 text-3" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="watch-panel-title">{meta.title}</h2>
          {picked && <button type="button" className="watch-panel-picked" data-no-drag title={`联动 ${link.group} 当前选中：${picked}。点一下清除`}
            aria-label={`联动 ${link.group} 选中了 ${picked}，点一下清除`} onClick={onClear}>{picked}</button>}
          <span className="watch-panel-tools">{select}{remove}</span>
        </header>
      )}
      <div ref={body} className={cn("watch-panel-body", meta.flush && "watch-panel-flush")} inert={editing || undefined}>
        <PanelVariantContext.Provider value="board">
          <BoardChartHeightContext.Provider value={chartHeight}>
            {/* 一帧挂一块（MountInTurn）：打开看板时不卡住界面 */}
            <WatchPanelLinkContext.Provider value={link}><MountInTurn fallback={<Skeleton shape="text" rows={3} />}>{children}</MountInTurn></WatchPanelLinkContext.Provider>
          </BoardChartHeightContext.Provider>
        </PanelVariantContext.Provider>
      </div>
    </section>
  );
}

/** 面板标题右边「联动」选择的说明（悬停看得到） */
export const LINK_HELP = "联动：给几个面板选同一个编号，在其中一个里点股票或题材，其余同编号的面板跟着只看它、或把它排到最前。默认不联动：点股票只打开右侧个股抽屉。";

/** 面板库：注册表里的全部面板，写说明和已添加几个；「只放一个」的加过了就不能再加 */
export function PanelLibrary({ items, onAdd, onClose }: { items: BoardPanelItem[]; onAdd: (panel: string) => void; onClose: () => void }) {
  const counts = panelCounts(items);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="watch-library floating" role="dialog" aria-label="面板库" data-overlay-open data-capture-skip>
      <div className="watch-library-head">
        <h2 className="text-body font-semibold text-1">面板库</h2>
        <span className="num text-caption text-3">共 {TODAY_PANELS.length} 个面板 · 这套模版里放了 {items.length} 个</span>
        <button type="button" onClick={onClose} aria-label="关闭面板库" className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded text-2 hover:bg-layer hover:text-1"><X size={15} /></button>
      </div>
      <ul className="watch-library-list">
        {TODAY_PANELS.map(p => {
          const Icon = PANEL_ICONS[p.icon];
          const n = counts[p.id] ?? 0;
          const can = canAddPanel(items, p.id);
          return <li key={p.id}>
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-2" strokeWidth={1.75} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-2 text-body text-1"><span className="font-medium">{p.title}</span>
                <span className="num text-micro text-3">{n ? `已添加 ${n} 个` : "未添加"}{p.single ? " · 每套一个" : ""}{p.noReplay ? " · 不支持回放" : ""}</span></p>
              <p className="mt-0.5 text-caption text-3">{p.desc}</p>
            </div>
            <Button size="sm" disabled={!can} onClick={() => onAdd(p.id)} icon={<Plus aria-hidden="true" />} aria-label={`添加${p.title}`}
              title={can ? `加到版面最上面的空位（默认 ${p.size.w}×${p.size.h} 格）` : "这个面板每套模版只放一个"}>添加</Button>
          </li>;
        })}
      </ul>
    </div>
  );
}

/**
 * 模版条下面的一行说明：别处改过（冲突）时提示并给「重载服务端版本」「用我的覆盖」；服务端没连上、迁移、内置模版复制成了哪套、存不上的原因。
 * 没有要说的就不画。
 */
export function TemplateNotes({ sync, notice, saveError, conflict, onReload, onOverwrite, onDismiss }: {
  sync: "pending" | "server" | "offline"; notice: string | null; saveError: string | null; conflict: { name: string; message: string } | null;
  onReload: () => void; onOverwrite: () => void; onDismiss: () => void;
}) {
  if (!conflict && !notice && !saveError) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-1.5 text-caption" data-capture-skip>
      {conflict && <span role="alert" className="flex flex-wrap items-center gap-2 text-warn">
        <span>「{conflict.name}」没存上：{conflict.message}。页面上是你刚改的这份，还没存到服务端。</span>
        <Button size="sm" onClick={onReload} title="丢掉我这次的改动，换成服务端现在的那份">重载服务端版本</Button>
        <Button size="sm" variant="ghost" onClick={onOverwrite} title="拿服务端现在的版本号，把我这份整份盖上去">用我的覆盖</Button>
      </span>}
      {saveError && <span role="alert" className="text-warn">{saveError}</span>}
      {notice && <span role="status" className={sync === "offline" ? "text-warn" : "text-2"}>{notice}</span>}
      {sync === "offline" && !conflict && <Button size="sm" variant="ghost" onClick={onReload}>重试</Button>}
      {!conflict && sync !== "offline" && <button type="button" className="text-3 underline-offset-2 hover:text-1 hover:underline" onClick={onDismiss}>知道了</button>}
    </div>
  );
}

/** 模版条：平时是「模版下拉 · 编辑模版 · 新建模版」；编辑态换成工具条。模版存在服务端，内置默认模版只读（点编辑会先复制一套） */
export function TemplateBar({ aside }: { aside?: ReactNode }) {
  const s = useBoardStore();
  const shown = useShownTemplate();
  const editing = Boolean(s.draft);
  const [library, setLibrary] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { if (!editing) { setLibrary(false); setConfirmDelete(false); } }, [editing]);
  const hydrate = s.hydrate;
  useEffect(() => { void hydrate(); }, [hydrate]);
  const isDefault = s.doc.defaultId === shown.id;
  const full = userTemplates(s.doc).length >= TEMPLATE_MAX;
  const offline = s.sync === "offline";
  const notes = <TemplateNotes sync={s.sync} notice={s.notice} saveError={s.saveError} conflict={s.conflict}
    onReload={() => void s.reloadServer()} onOverwrite={() => void s.overwriteMine()} onDismiss={s.dismissNotice} />;
  if (!editing) {
    return (
      <>
        <div className="watch-template-bar" role="toolbar" aria-label="看板模版">
          <label className="watch-template-pick">
            <span className="sr-only">当前模版</span>
            <select aria-label="当前模版" value={shown.id} onChange={e => s.setActive(e.target.value)}>
              {s.doc.templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.builtin && s.doc.templates.length > 1 ? "（内置）" : ""}{t.id === s.doc.defaultId && s.doc.templates.length > 1 ? "（默认）" : ""}</option>)}
            </select>
          </label>
          <Button size="sm" onClick={() => void s.startEdit()} disabled={offline || Boolean(s.conflict)}
            title={shown.builtin ? "内置默认模版只读：会先复制成一套你自己的模版，再进编辑" : undefined}>编辑模版</Button>
          <Button size="sm" variant="ghost" onClick={() => void s.newTemplate()} disabled={full || offline || Boolean(s.conflict)} title={full ? `最多 ${TEMPLATE_MAX} 套` : "照当前这套抄一份，接着改"} icon={<Plus aria-hidden="true" />}>新建模版</Button>
          {aside && <div className="watch-template-aside">{aside}</div>}
        </div>
        {notes}
      </>
    );
  }
  return (
    <>
    <div className="watch-template-bar" data-editing="true" role="toolbar" aria-label="编辑模版" data-capture-skip>
      <span className="text-caption text-2">编辑模版</span>
      <input aria-label="模版名称" className="watch-template-name" value={shown.name} maxLength={TEMPLATE_NAME_MAX} onChange={e => s.rename(e.target.value)} />
      <span className="relative">
        <Button size="sm" onClick={() => setLibrary(v => !v)} aria-haspopup="dialog" aria-expanded={library} icon={<Plus aria-hidden="true" />}>添加面板</Button>
        {library && <PanelLibrary items={shown.items} onAdd={s.add} onClose={() => setLibrary(false)} />}
      </span>
      <Button size="sm" variant="ghost" onClick={s.resetDraft} icon={<RotateCcw aria-hidden="true" />} title="版面回到默认模版的排法（点「完成」才保存）">重置</Button>
      <Button size="sm" variant="ghost" onClick={s.clearDraft} disabled={!shown.items.length} title="删掉这套模版里的全部面板（点「完成」才保存）">清空</Button>
      <Button size="sm" variant="ghost" onClick={() => void s.makeDefault()} disabled={isDefault} icon={<Star aria-hidden="true" />} title="打开盯盘时先显示这一套">{isDefault ? "已是默认" : "设为默认"}</Button>
      {confirmDelete
        ? <span className="inline-flex items-center gap-1"><Button size="sm" variant="danger" onClick={() => void s.removeTemplate()}>确认删除「{shown.name || "这套模版"}」</Button><Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>不删</Button></span>
        : <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} disabled={Boolean(shown.builtin)} icon={<Trash2 aria-hidden="true" />}
            title={shown.builtin ? "内置默认模版不能删" : "删掉这套模版（默认是它的话，默认回到内置默认模版）"}>删除模版</Button>}
      <span className="ml-auto inline-flex items-center gap-2">
        <span className="hidden text-caption text-3 xl:inline">拖面板头移动 · 拖右下角改大小 · 方向键 / Shift+方向键</span>
        <Button size="sm" variant="ghost" onClick={s.cancelEdit}>取消</Button>
        <Button size="sm" variant="primary" onClick={() => void s.finishEdit()} icon={<Check aria-hidden="true" />}>完成</Button>
      </span>
    </div>
    {notes}
    </>
  );
}

/** 看板本体：当前模版的格子，逐格画面板 */
export function WatchBoardView({ template: given }: { template?: BoardTemplate } = {}) {
  const store = useBoardStore();
  const live = useShownTemplate();
  const template = given ?? live;
  const editing = Boolean(store.draft) && !given;
  useEffect(() => { store.hydrate(); }, [store]);
  const data = useWatchData();
  const describe = useMemo(() => (it: BoardPanelItem) => todayPanelMeta(it.panel)?.title ?? it.panel, []);
  if (!template.items.length) {
    return (
      <div className="watch-board-empty panel" role="status">
        <p className="text-body text-1">这套模版里还没有面板。</p>
        <p className="mt-1 text-caption text-3">{editing ? "点上面的「添加面板」从面板库里挑，或点「重置」回到默认排法。" : "点「编辑模版」添加面板。"}</p>
      </div>
    );
  }
  return (
    <BoardGrid items={template.items} cols={BOARD_COLS} rowHeight={BOARD_ROW} gap={BOARD_GAP} editing={editing}
      label={`看板 · ${template.name}`} describe={describe}
      onChange={store.setItems} onNudge={store.nudge} onRemove={store.remove}
      renderItem={item => {
        const meta = todayPanelMeta(item.panel);
        if (!meta) return null;
        const link: WatchPanelLink = {
          group: panelLinks(meta) ? item.link : LINK_NONE, selection: linkedOf(template.links, item.link),
          pickStock: stock => store.pickStock(item.link, stock), pickTheme: theme => store.pickTheme(item.link, theme),
        };
        return (
          <BoardPanel item={item} meta={meta} editing={editing} link={link} onLink={g => store.setLink(item.i, g)} onRemove={() => store.remove(item.i)} onClear={() => store.clearLink(item.link)}>
            {/* 回放时刻变了、数据源换了都由 WatchPanelView 从上下文重读 */}
            <WatchPanelView id={meta.id} key={data.mode} />
          </BoardPanel>
        );
      }} />
  );
}
