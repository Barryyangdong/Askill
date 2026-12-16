/**
 * 盯盘的「看板」形态：一块可以自己排版的网格，面板从注册表（todayBoard.ts）取，版面存成模版（templates.ts）。
 * - 模版条：切换模版、编辑模版、新建模版；编辑态工具条：改名、添加面板（面板库）、重置、清空、设为默认、删除模版、取消、完成。
 * - 面板外框（BoardPanel）：标题、联动编号、编辑态的删除；点个股 / 题材时按联动编号选中，同编号的面板跟着换。
 *   单击个股 = 打开右侧个股抽屉（分时、日 K 在抽屉里）并联动选中；⌘ / Ctrl 点击照旧开完整页。
 * 数据来自 WatchData.tsx 的统一数据源（实时或回放帧）。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, GripVertical, Maximize2, Minimize2, LayoutDashboard, Link2, Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { MenuEntry } from "@/components/ui/OverflowMenu";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Skeleton } from "@/components/ui/DataState";
import { MountInTurn } from "@/components/ui/MountInTurn";
import { cn } from "@/lib/utils";
import { useChartHeight } from "../../immersive/PanelFrame";
import { BoardChartHeightContext, PanelVariantContext } from "../../review/panelVariant";
import { BOARD_COLS, BOARD_GAP, BOARD_ROW, panelLinks, todayPanelMeta, type TodayPanelMeta } from "../todayBoard";
import { DetailGrid } from "./DetailGrid";
import { CustomizeButton } from "../customize/PanelStudio";
import { WatchStudio } from "./WatchStudio";
import { BoardGrid } from "./BoardGrid";
import { PanelHeadSlotContext } from "./headSlot";
import { WatchPanelLinkContext, useDeckSelection, useWatchData, type WatchPanelLink } from "./WatchData";
import { LINK_GROUPS, LINK_NONE, linkCss, linkedOf } from "./link";
import { LiveBand } from "../TodayDesk";
import { PANEL_ICONS, WatchPanelView } from "./panelViews";
import { useBoardStore } from "./stores";
import { TEMPLATE_MAX, templateOf, userTemplates, type BoardPanelItem, type BoardTemplate, type TemplateDoc } from "./templates";

/** 格子里的图表跟着格子高：图上面的工具行、标题行、下面的来源行要留出的高度（像素） */
const CHART_FIT: Record<string, { reserve: number; min: number }> = {
  path: { reserve: 32, min: 120 },
  minute: { reserve: 112, min: 100 },
  kline: { reserve: 112, min: 100 },
  flow: { reserve: 124, min: 120 },
};

/** 一个面板在看板里的外框 */
export function BoardPanel({ item, meta, editing, link, onLink, onRemove, onClear, onCustomize, children }: {
  item: BoardPanelItem; meta: TodayPanelMeta; editing: boolean; link: WatchPanelLink;
  onLink: (group: number) => void; onRemove: () => void; onCustomize?: () => void; onClear?: () => void; children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  // 标题后面的「口径」位：面板内容里的 ⓘ 画到这里（headSlot.tsx）
  const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
  const chartHeight = useChartHeight(body, CHART_FIT[meta.id], meta.flush ? 0 : 20);
  const Icon = PANEL_ICONS[meta.icon];
  const linkable = panelLinks(meta);
  const scope = `[data-watch-panel="${item.i}"]`;
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const expanded = open && !editing;
  useEffect(() => {
    if (editing) setOpen(false);
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isImeComposing(e) || document.querySelector('[data-overlay-open], .stock-drawer')) return;
      e.stopPropagation();
      setOpen(false);
    };
    const outside = (e: Event) => {
      if (e.target instanceof Element && !panel.current?.contains(e.target) && e.target.closest(".watch-shell")) setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded, editing]);
  const css = link.group || link.deck ? linkCss(scope, link.selection) : "";

  // 单击个股 = 打开右侧个股抽屉（StockLink 自己开，抽屉里有分时和日 K），同时按联动编号选中，同编号的面板（成分股等）跟着换；
  // ⌘ / Ctrl 点击照旧开完整页，不动联动
  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    if (!(link.group || link.deck) || editing) return;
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
        <option value={LINK_NONE}>{link.deck ? "本页" : "不联动"}</option>
        {LINK_GROUPS.map(g => <option key={g} value={g}>{g}</option>)}
      </select>
    </label>
  );
  const remove = editing && (
    <button type="button" className="watch-panel-remove" data-capture-skip aria-label={`删除${meta.title}`} title="从模版里删掉这个面板" onClick={onRemove}>
      <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
  const picked = link.group || link.deck ? [link.selection.stock?.name, link.selection.theme].filter(Boolean).join(" · ") : "";
  return (
    <section ref={panel} data-expanded={expanded || undefined} className={cn("watch-panel", meta.bare && "watch-panel-bare")} data-watch-panel={item.i} data-panel={meta.id} aria-label={meta.title}
      onClickCapture={onClickCapture}>
      {css && <style>{css}</style>}
      {(!meta.bare || editing) && (
        <header className="watch-panel-head" data-drag-handle={editing ? "true" : undefined}>
          {editing && <GripVertical className="watch-panel-grip h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" data-capture-skip />}
          <Icon className="h-3.5 w-3.5 shrink-0 text-3" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="watch-panel-title">{meta.title}</h2>
          <span ref={setInfoSlot} className="watch-panel-info" data-no-drag />
          {picked && <button type="button" className="watch-panel-picked" data-no-drag title={link.deck ? "清除本页联动" : `联动 ${link.group} 当前选中：${picked}。点一下清除`}
            aria-label={link.deck ? "清除本页选择 " + picked : `联动 ${link.group} 选中了 ${picked}，点一下清除`} onClick={onClear}>{picked}</button>}
          <span className="watch-panel-tools">{select}{remove}
            {onCustomize && !editing && <button className="wd-expand" type="button" data-capture-skip aria-haspopup="dialog"
              aria-label={"编排" + meta.title} title="自定义面板 · 调整位置和大小" onClick={() => { setOpen(false); onCustomize(); }}>
              <LayoutDashboard size={14}/>
            </button>}
            {!editing && <button className="wd-expand" type="button" data-capture-skip aria-expanded={expanded}
              aria-label={(expanded ? "收起" : "放大") + meta.title} title={expanded ? "收起 · Esc" : "放大面板"} onClick={() => setOpen(!open)}>
              {expanded ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
            </button>}
          </span>
        </header>
      )}
      <div ref={body} className={cn("watch-panel-body", meta.flush && "watch-panel-flush")} inert={editing || undefined}>
        <PanelVariantContext.Provider value="board">
          <BoardChartHeightContext.Provider value={chartHeight}>
            {/* 一帧挂一块（MountInTurn）：打开看板时不卡住界面 */}
            <PanelHeadSlotContext.Provider value={infoSlot}>
              <WatchPanelLinkContext.Provider value={link}><MountInTurn fallback={<Skeleton shape="text" rows={3} />}>{children}</MountInTurn></WatchPanelLinkContext.Provider>
            </PanelHeadSlotContext.Provider>
          </BoardChartHeightContext.Provider>
        </PanelVariantContext.Provider>
      </div>
    </section>
  );
}

/** 面板标题右边「联动」选择的说明（悬停看得到） */
export const LINK_HELP = "联动：给几个面板选同一个编号，在其中一个里点股票或题材，其余同编号的面板跟着只看它、或把它排到最前。默认不联动：点股票只打开右侧个股抽屉。";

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

/** 收起时只显示当前名称。整块由原生选择框接收点击，展开时再区分内置和默认。 */
export function TemplateSwitch({ doc, activeId, onChange, disabled }: {
  doc: TemplateDoc; activeId: string; onChange: (id: string) => void; disabled: boolean;
}) {
  if (doc.templates.length < 2) return null;
  const shown = templateOf(doc, activeId);
  return (
    <label className="watch-template-select" title={`当前模版 · ${shown.name}`}>
      <span aria-hidden="true">当前</span>
      <span aria-hidden="true" className="watch-template-name">{shown.name}</span>
      <ChevronDown aria-hidden="true" />
      <select aria-label="当前模版" value={shown.id} onChange={e => onChange(e.target.value)} disabled={disabled}>
        {doc.templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.builtin ? "（内置）" : ""}{t.id === doc.defaultId ? "（默认）" : ""}</option>)}
      </select>
    </label>
  );
}

/** 始终保留自定义入口，便于关闭编辑器后恢复键盘焦点。 */
export function TemplatePicker() {
  const s = useBoardStore();
  const hydrate = s.hydrate;
  useEffect(() => { void hydrate(); }, [hydrate]);

  return (
    <ToolbarGroup label="看板模版" className="watch-template-pick">
      <TemplateSwitch doc={s.doc} activeId={s.activeId} onChange={s.setActive} disabled={s.saving || !!s.draft} />
      <CustomizeButton onClick={() => void s.startEdit()} disabled={s.sync !== "server" || !!s.conflict || s.saving}
        title={s.sync !== "server" ? "连接后可编辑面板" : "选择、排序和调整面板大小"} />
    </ToolbarGroup>
  );
}

/** 「更多」菜单里的两项：编辑模版、新建模版（原来是模版条上的两个按钮；禁用条件和说明照旧） */
export function useTemplateActions(): MenuEntry[] {
  const shown = useBoardStore(s => templateOf(s.doc, s.activeId));
  const full = useBoardStore(s => userTemplates(s.doc).length >= TEMPLATE_MAX);
  const blocked = useBoardStore(s => s.sync !== "server" || Boolean(s.conflict) || s.saving);
  const s = useBoardStore.getState();
  if (s.draft) return [];
  return [
    { key: "tpl-edit", label: "编辑模版", icon: <Pencil />, disabled: blocked, onSelect: () => void s.startEdit(),
      hint: shown.builtin ? "保存时创建副本，保留内置模版" : undefined },
    { key: "tpl-new", label: "新建模版", icon: <Plus />, disabled: full || blocked, onSelect: () => void s.newTemplate(),
      hint: full ? `最多 ${TEMPLATE_MAX} 套` : "照当前这套抄一份，接着改" },
  ];
}

/** 编辑器只渲染布局，背后的行情继续显示已保存的版本。 */
export function TemplateBar() {
  const s = useBoardStore();
  useEffect(() => { void s.hydrate(); }, [s.hydrate]);
  const notes = <TemplateNotes sync={s.sync} notice={s.notice} saveError={s.saveError} conflict={s.conflict}
    onReload={() => void s.reloadServer()} onOverwrite={() => void s.overwriteMine()} onDismiss={s.dismissNotice} />;
  return s.draft ? <WatchStudio draft={s.draft} initial={s.initialPanel} notes={notes} /> : notes;
}

/** 看板本体：当前模版的格子，逐格画面板 */
export function WatchBoardView({ template: given }: { template?: BoardTemplate } = {}) {
  const store = useBoardStore.getState();
  const live = useBoardStore(s => templateOf(s.doc, s.activeId));
  const template = given ?? live;
  const editable = useBoardStore(s => s.sync === "server" && !s.conflict && !s.saving);
  const deck = useDeckSelection();

  useEffect(() => { if (!given) store.hydrate(); }, [store, given]);
  const data = useWatchData();
  const describe = useMemo(() => (it: BoardPanelItem) => todayPanelMeta(it.panel)?.title ?? it.panel, []);
  if (!template.items.length) {
    return (
      <div className="watch-board-empty panel" role="status">
        <p className="text-body text-1">这套模版里还没有面板。</p>
        <p className="mt-1 text-caption text-3">点「自定义面板」从面板库添加。</p>
      </div>
    );
  }
  const renderItem = (item: BoardPanelItem) => {
    const info = todayPanelMeta(item.panel);
    if (!info) return null;
    const meta = info;
    const follow = (template.builtin || template.deck) && !item.link && panelLinks(meta);
    const link: WatchPanelLink = follow ? { ...deck, deck: true, group: LINK_NONE } : {
      group: panelLinks(meta) ? item.link : LINK_NONE, selection: linkedOf(template.links, item.link),
      pickStock: stock => store.pickStock(item.link, stock), pickTheme: theme => store.pickTheme(item.link, theme),
    };
    return (
      <BoardPanel item={item} meta={meta} editing={false} link={link}
        onCustomize={!given && editable ? () => void store.startEdit(item.i) : undefined}
        onLink={g => store.setLink(item.i, g)} onRemove={() => store.remove(item.i)} onClear={follow ? deck.clear : () => store.clearLink(item.link)}>
        {/* 回放时刻变了、数据源换了都由 WatchPanelView 从上下文重读 */}
        {meta.id === "band" && data.replay && data.frame?.breadth && data.poll.data
          ? <LiveBand key="minute" v={data.poll.data} r={data.r} replayFrame={data.frame} />
          : <WatchPanelView id={meta.id} key={data.mode} />}
      </BoardPanel>
    );
  };
  if (template.builtin) {
    return <DetailGrid items={template.items} renderItem={renderItem} label={`看板 · ${template.name}`} />;
  }
  return (
    <BoardGrid items={template.items} cols={BOARD_COLS} rowHeight={BOARD_ROW} gap={BOARD_GAP} editing={false}
      label={`看板 · ${template.name}`} describe={describe}
      onChange={store.setItems} onNudge={store.nudge} onRemove={store.remove}
      renderItem={renderItem} />
  );
}
