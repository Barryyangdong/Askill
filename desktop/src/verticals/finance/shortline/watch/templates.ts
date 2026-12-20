/**
 * 看板模版（纯函数）：一套模版 = 一组面板格子（哪个面板、在哪、多大、联动编号几）+ 各联动编号当前选中的东西。
 * 可以存多套、切换、改名、设为默认；读回来的文档过一遍 parseTemplateDoc（版本迁移、丢掉不认识的面板、收进网格、去重）。
 * 模版存在服务端（视图 shortline_watch_layouts，整份读写、带版本号的乐观锁）：一套模版 ⇄ 服务端的一条 Layout 的互换也在这里；
 * 带状态的那一层在 stores.ts。服务端自带一套内置默认模版（id = builtin，只读）：它的版面以页面这份 DEFAULT_PLACES 为准。
 */
import { BOARD_COLS, TODAY_PANELS, panelLinks, todayPanelMeta, type TodayPanelMeta } from "../todayBoard.ts";
import { addItem, compact, removeItem, type GridItem } from "./grid.ts";
import { LINK_NONE, parseLinkState, validGroup, type LinkState } from "./link.ts";
import type { Layout, LayoutsView } from "../watchTypes.ts";

export const TEMPLATE_VERSION = 1;
/** 和服务端的限制一致（watch_store.ts 的 LAYOUT_NAME_MAX / LAYOUTS_MAX / LAYOUT_ITEMS_MAX）；内置默认模版不占名额 */
export const TEMPLATE_NAME_MAX = 30;
export const TEMPLATE_MAX = 20;
export const TEMPLATE_ITEMS_MAX = 80;
/** 本机旧文档里默认那套的 id（切服务端之前的版本） */
export const DEFAULT_TEMPLATE_ID = "default";
/** 服务端内置默认模版的 id：只读，要改先复制一套 */
export const BUILTIN_TEMPLATE_ID = "builtin";
export const DEFAULT_TEMPLATE_NAME = "默认模版";

export interface BoardPanelItem extends GridItem {
  /** 注册表里的面板 id；i 是这一格自己的编号（同一个面板可以放多格时用来区分） */
  panel: string;
  /** 联动编号 1–9；0 = 不联动 */
  link: number;
}
export interface BoardTemplate {
  id: string;
  name: string;
  items: BoardPanelItem[];
  /** 是否显示首屏速览。旧的用户模版没有这个字段，保持原来的不显示。 */
  deck?: boolean;
  /** 各联动编号当前选中的个股和题材 */
  links: LinkState;
  updatedAt: string;
  /** 服务端的版本号（存的时候带上，对不上说明别处改过）；只存在本机的没有 */
  version?: number;
  /** 内置默认模版：只读 */
  builtin?: boolean;
}
export interface TemplateDoc {
  version: number;
  /** 打开盯盘时先显示哪一套 */
  defaultId: string;
  templates: BoardTemplate[];
}

type Place = [panel: string, x: number, y: number, w: number, h: number];
/**
 * 默认模版：覆盖注册表里的全部面板（标了 offDefault 的除外：「交易阶段与报价」和页头状态标是同一份内容，只在面板库里留着）。从上到下按盘中看盘的顺序排：
 * 指标带 → 连板天梯 + 大盘情绪 + 情绪路径 → 题材涨停 → 全部题材 + 成分股 + 分时 / 日 K → 资金流 + 题材天梯 → 龙头 + 今日风向标
 * → 行情池 + 综合排名 → 昨日风向标 + 异动 → 开仓 + 持仓 + 大盘风向标 + 自选股 → 题材全览 + 自选题材 → 验证与计划对照 → 收盘、竞价、盘前的几块。
 * 24 列；1440 和 1920 两档都按这一份等比放宽。
 * 🔴 服务端内置默认模版（orchestrator/src/finance/shortline/watch_store.ts 的 BUILTIN_PLACES）是同一份排法，改这里要一起改（有测试守着）。
 */
export const DEFAULT_PLACES: Place[] = [
  ["band", 0, 0, 24, 3],
  ["liveLadder", 0, 3, 14, 21],
  ["breadth", 14, 3, 10, 13],
  ["path", 14, 16, 10, 8],
  ["boardFeedback", 0, 24, 10, 12],
  ["themes", 10, 24, 14, 12],
  ["allThemes", 0, 36, 8, 16],
  ["members", 8, 36, 8, 16],
  ["minute", 16, 36, 8, 8],
  ["kline", 16, 44, 8, 8],
  ["flow", 0, 52, 14, 13],
  ["themeLadder", 14, 52, 10, 13],
  ["dragon", 0, 65, 14, 14],
  ["vaneToday", 14, 65, 10, 14],
  ["pool", 0, 79, 12, 14],
  ["ranks", 12, 79, 12, 14],
  ["vane", 0, 93, 13, 13],
  ["alerts", 13, 93, 11, 13],
  ["gate", 0, 106, 10, 20],
  ["positions", 10, 106, 14, 10],
  ["vaneMarket", 10, 116, 7, 10],
  ["watchStocks", 17, 116, 7, 10],
  ["themeOverview", 0, 126, 18, 12],
  ["watchThemes", 18, 126, 6, 12],
  ["checks", 0, 138, 12, 12],
  ["planLive", 12, 138, 12, 12],
  ["close", 0, 150, 24, 4],
  ["auction", 0, 154, 10, 13],
  ["auctionTop", 10, 154, 6, 13],
  ["auctionRank", 16, 154, 8, 13],
  ["plan", 0, 167, 8, 15],
  ["voice", 8, 167, 6, 15],
  ["yesterday", 14, 167, 10, 7],
  ["ladderNames", 14, 174, 10, 8],
  ["slots", 0, 182, 24, 11],
];

/**
 * 面板默认不联动：点股票只开右侧个股抽屉，别的面板不跟着变。要联动的自己在面板标题右边选编号。
 * (2026-12-10 之前默认全部是 1 号联动,点一只票整块看板都跟着筛,使用者没设过、也不知道在哪关 —— 见 LINK_OPT_IN。)
 */
const itemOf = (meta: TodayPanelMeta, i: string, x: number, y: number, w: number, h: number, link?: number): BoardPanelItem => ({
  i, panel: meta.id, x, y, w, h, minW: meta.min.w, minH: meta.min.h, link: link ?? LINK_NONE,
});
const unlinked = (items: readonly BoardPanelItem[]): BoardPanelItem[] => items.map(it => ({ ...it, link: LINK_NONE }));

/**
 * 存到服务端的版面文档带这个标记 = 联动编号是使用者自己选的。
 * 没有标记的是改默认之前存的：那时每个面板自动是 1 号联动，读回来一律当「不联动」、选中也清掉；之后再存就带上标记，以后自己选的照留。
 */
export const LINK_OPT_IN = 1;

export function defaultItems(panels: readonly TodayPanelMeta[] = TODAY_PANELS): BoardPanelItem[] {
  const placed = DEFAULT_PLACES.flatMap(([id, x, y, w, h]) => { const meta = panels.find(p => p.id === id); return meta ? [itemOf(meta, id, x, y, w, h)] : []; });
  // 注册表里新加、还没排进默认版面的面板：按默认尺寸接在最下面，保证「默认模版覆盖全部面板」
  let items = compact(placed, BOARD_COLS);
  for (const meta of panels) if (!meta.offDefault && !items.some(it => it.panel === meta.id)) items = addItem(items, itemOf(meta, meta.id, 0, 0, meta.size.w, meta.size.h), BOARD_COLS);
  return items;
}

const nowIso = () => new Date().toISOString();
export const defaultTemplate = (at = nowIso()): BoardTemplate => ({ id: DEFAULT_TEMPLATE_ID, name: DEFAULT_TEMPLATE_NAME, items: defaultItems(), links: {}, updatedAt: at });
export const defaultDoc = (at = nowIso()): TemplateDoc => ({ version: TEMPLATE_VERSION, defaultId: DEFAULT_TEMPLATE_ID, templates: [defaultTemplate(at)] });

export const cleanName = (raw: unknown, fallback: string): string => {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, TEMPLATE_NAME_MAX) : "";
  return name || fallback;
};

/** 内置是来源，默认是打开时的选择。旧记录保留原名，避免用展示名写回服务端。 */
export const templateTitle = (t: BoardTemplate) => t.builtin ? "完整看板" : t.name;

export function templateNameIssue(doc: TemplateDoc, raw: string, id?: string): string | null {
  const name = cleanName(raw, "");
  if (!name) return "请输入模板名称";
  if (raw.trim().length > TEMPLATE_NAME_MAX) return `名称最多 ${TEMPLATE_NAME_MAX} 个字`;
  if (doc.templates.some(t => t.id === id && t.name === name)) return null;
  return doc.templates.some(t => t.id !== id && (t.name === name || templateTitle(t) === name))
    ? "已有同名模板，请换个名称" : null;
}

// 只比较用户能编排的内容。版本、请求时间、选中个股等均不会产生新模板。
export function sameLayout(a: BoardTemplate, b: BoardTemplate) {
  return !!a.deck === !!b.deck && a.items.length === b.items.length && a.items.every((it, i) => {
    const t = b.items[i]!;
    return it.panel === t.panel && it.x === t.x && it.y === t.y && it.w === t.w && it.h === t.h && it.link === t.link;
  });
}

export function legacyCopyNote(t: BoardTemplate, doc: TemplateDoc): string | null {
  if (t.builtin || !/^默认模[板版]\s*副本(?:\s*\d+)?$/.test(t.name)) return null;
  const base = doc.templates.find(o => o.builtin);
  if (!base) return null;
  const diff = sameLayout(t, base) ? "面板配置与内置相同" :
    sameLayout({ ...t, deck: base.deck }, base) ? "面板与内置相同，未显示首屏速览" : "配置与内置不同";
  return `旧版编辑或调整联动时可能自动生成。${diff}。`;
}

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback);

/** 一组格子读回来：不认识的面板丢掉，「只放一个」的面板留第一个，编号重复的重编，尺寸收进最小值和网格，最后收紧 */
export function parseItems(raw: unknown): BoardPanelItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BoardPanelItem[] = [];
  const ids = new Set<string>();
  for (const entry of raw.slice(0, TEMPLATE_ITEMS_MAX * 2)) {
    if (out.length >= TEMPLATE_ITEMS_MAX) break;
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const meta = typeof e.panel === "string" ? todayPanelMeta(e.panel) : undefined;
    if (!meta) continue;
    if (meta.single && out.some(it => it.panel === meta.id)) continue;
    let i = typeof e.i === "string" && e.i.trim() ? e.i.trim() : meta.id;
    for (let n = 2; ids.has(i); n++) i = `${meta.id}-${n}`;
    ids.add(i);
    out.push(itemOf(meta, i, num(e.x, 0), num(e.y, 9999), Math.max(meta.min.w, num(e.w, meta.size.w)), Math.max(meta.min.h, num(e.h, meta.size.h)),
      panelLinks(meta) ? validGroup(e.link) : LINK_NONE));
  }
  // 读回来的版面如果有重叠（手改过、旧版本），按从上到下的顺序一格一格重新放
  let placed: BoardPanelItem[] = [];
  for (const it of out) {
    const fit = compact([it], BOARD_COLS)[0]!;
    const at = { ...fit, y: it.y };
    placed = placed.some(p => p.i !== at.i && p.x < at.x + at.w && p.x + p.w > at.x && p.y < at.y + at.h && p.y + p.h > at.y) ? addItem(placed, at, BOARD_COLS) : [...placed, at];
  }
  return compact(placed, BOARD_COLS);
}

/**
 * 存的文档读回来。坏的、空的、版本不认识的 → 默认文档；模版至少留一套；默认模版指向不存在的 → 第一套。
 * 版本迁移写在这里：现在只有 1；以后加字段时在这里把旧版本补齐，再把 version 写成新的。
 */
export function parseTemplateDoc(raw: unknown, at = nowIso()): TemplateDoc {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultDoc(at);
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== "number" || o.version < 1 || o.version > TEMPLATE_VERSION || !Array.isArray(o.templates)) return defaultDoc(at);
  const templates: BoardTemplate[] = [];
  for (const entry of o.templates.slice(0, TEMPLATE_MAX * 2 + 2)) {
    if (!entry || typeof entry !== "object") continue;
    const t = entry as Record<string, unknown>;
    let id = typeof t.id === "string" && t.id.trim() ? t.id.trim() : `t${templates.length + 1}`;
    while (templates.some(x => x.id === id)) id = `${id}-2`;
    templates.push({
      id, name: cleanName(t.name, `模版 ${templates.length + 1}`), items: parseItems(t.items), links: parseLinkState(t.links),
      deck: t.builtin === true || t.deck === true,
      updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : at,
      ...(typeof t.version === "number" && Number.isInteger(t.version) ? { version: t.version } : {}),
      ...(t.builtin === true ? { builtin: true } : {}),
    });
    if (templates.filter(x => !x.builtin).length >= TEMPLATE_MAX) break;
  }
  if (!templates.length) return defaultDoc(at);
  const defaultId = typeof o.defaultId === "string" && templates.some(t => t.id === o.defaultId) ? o.defaultId : templates[0]!.id;
  return { version: TEMPLATE_VERSION, defaultId, templates };
}

export const templateOf = (doc: TemplateDoc, id: string | null | undefined): BoardTemplate =>
  doc.templates.find(t => t.id === id) ?? doc.templates.find(t => t.id === doc.defaultId) ?? doc.templates[0]!;

const replace = (doc: TemplateDoc, next: BoardTemplate): TemplateDoc => ({ ...doc, templates: doc.templates.map(t => (t.id === next.id ? next : t)) });

/** 新建一套：照 from 那一套的版面抄一份（不给就是默认版面）。满了返回 null */
export function createTemplate(doc: TemplateDoc, name?: string, from?: BoardTemplate, at = nowIso()): { doc: TemplateDoc; id: string } | null {
  if (userTemplates(doc).length >= TEMPLATE_MAX) return null;
  let n = doc.templates.length + 1;
  while (doc.templates.some(t => t.id === `t${n}`)) n++;
  const id = `t${n}`;
  let label = cleanName(name, `模版 ${n}`);
  for (let k = 2; doc.templates.some(t => t.name === label); k++) label = `${cleanName(name, `模版 ${n}`).slice(0, TEMPLATE_NAME_MAX - 2)} ${k}`;
  const items = (from?.items ?? defaultItems()).map(it => ({ ...it }));
  return { id, doc: { ...doc, templates: [...doc.templates, { id, name: label, items, deck: from?.deck === true, links: { ...(from?.links ?? {}) }, updatedAt: at }] } };
}

export function saveTemplate(doc: TemplateDoc, template: BoardTemplate, at = nowIso()): TemplateDoc {
  return replace(doc, { ...template, name: cleanName(template.name, templateOf(doc, template.id).name), items: parseItems(template.items), updatedAt: at });
}

/** 删掉一套。最后一套、内置默认模版不能删；删的是默认那套时，默认换成剩下的第一套 */
export function deleteTemplate(doc: TemplateDoc, id: string): TemplateDoc {
  if (doc.templates.length <= 1 || !doc.templates.some(t => t.id === id && !t.builtin)) return doc;
  const templates = doc.templates.filter(t => t.id !== id);
  return { ...doc, templates, defaultId: doc.defaultId === id ? templates[0]!.id : doc.defaultId };
}

export const setDefaultTemplate = (doc: TemplateDoc, id: string): TemplateDoc => (doc.templates.some(t => t.id === id) ? { ...doc, defaultId: id } : doc);
export const setTemplateLinks = (doc: TemplateDoc, id: string, links: LinkState): TemplateDoc => {
  const t = doc.templates.find(x => x.id === id);
  return t ? replace(doc, { ...t, links }) : doc;
};

// ---------------------------------------------------------------- 和服务端的 Layout 互换

export const userTemplates = (doc: TemplateDoc): BoardTemplate[] => doc.templates.filter(t => !t.builtin);

/** 一套模版交给服务端存的那份版面文档（服务端只看 items 的基本形状，其余原样存） */
export const layoutDocOf = (t: Pick<BoardTemplate, "items" | "links" | "deck">) =>
  ({ items: t.items.map(it => ({ ...it })), deck: t.deck === true, links: t.links, link_opt_in: LINK_OPT_IN });

/** 服务端的一条 Layout → 页面的一套模版。内置默认模版的版面以页面这份为准（两边一致有测试守着） */
export function templateOfLayout(l: Layout, at = nowIso()): BoardTemplate {
  const fallback = l.builtin ? DEFAULT_TEMPLATE_NAME : "未命名模版";
  const chosen = (l.doc as { link_opt_in?: unknown } | undefined)?.link_opt_in === LINK_OPT_IN;
  const items = l.builtin ? defaultItems() : parseItems(l.doc?.items);
  return {
    id: l.id, name: cleanName(l.name, fallback), items: chosen ? items : unlinked(items), links: l.builtin || !chosen ? {} : parseLinkState(l.doc?.links),
    deck: l.builtin || l.doc?.deck === true,
    updatedAt: l.updated_at ?? at, version: l.version, ...(l.builtin ? { builtin: true } : {}),
  };
}

/** 服务端的模版清单 → 页面的模版文档。keepLinks：这些模版的联动选中先用本机的（内置模版的选中只在本机；刚点过、还没存上去的也是） */
export function docOfLayouts(view: LayoutsView, keepLinks: Readonly<Record<string, LinkState>> = {}, at = nowIso()): TemplateDoc {
  const list = Array.isArray(view?.layouts) ? view.layouts.filter(l => l && typeof l.id === "string" && typeof l.version === "number") : [];
  const templates = list.map(l => { const t = templateOfLayout(l, at); return keepLinks[t.id] ? { ...t, links: keepLinks[t.id]! } : t; });
  if (!templates.some(t => t.builtin)) templates.unshift({ ...defaultTemplate(at), id: BUILTIN_TEMPLATE_ID, version: 1, builtin: true, deck: true, links: keepLinks[BUILTIN_TEMPLATE_ID] ?? {} });
  return { version: TEMPLATE_VERSION, defaultId: templates.some(t => t.id === view.default_id) ? view.default_id : BUILTIN_TEMPLATE_ID, templates };
}

/** 起一个不和现有模版重名的名字 */
export function uniqueName(doc: TemplateDoc, wanted: string): string {
  const base = cleanName(wanted, "模版");
  let label = base;
  for (let k = 2; doc.templates.some(t => t.name === label); k++) label = `${base.slice(0, TEMPLATE_NAME_MAX - 3)} ${k}`;
  return label;
}

/**
 * 本机旧文档里哪些模版要迁到服务端：默认那套没动过（版面还是默认排法、名字没改）就不迁；其余都迁。
 * 返回要新建的模版（名字已避开服务端现有的）和「原来的默认模版对应迁过去的第几个」（-1 = 默认还是内置的）。
 */
export function migrationPlan(local: TemplateDoc, server: TemplateDoc): { create: { name: string; items: BoardPanelItem[]; links: LinkState }[]; defaultIndex: number; deferred: BoardTemplate[] } {
  const shape = (items: readonly BoardPanelItem[]) => JSON.stringify(unlinked(items));
  const base = shape(defaultItems());
  const create: { name: string; items: BoardPanelItem[]; links: LinkState }[] = [];
  const deferred: BoardTemplate[] = [];
  let defaultIndex = -1;
  let names: TemplateDoc = server;
  for (const t of local.templates) {
    if (t.builtin || t.version != null) continue;
    const untouched = t.id === DEFAULT_TEMPLATE_ID && t.name === DEFAULT_TEMPLATE_NAME && shape(t.items) === base;
    if (untouched || !t.items.length && t.id === DEFAULT_TEMPLATE_ID) continue;
    // 上一次迁到一半断了：服务端已经有一套一模一样的就不再传
    const body = shape(t.items);
    if (server.templates.some(x => !x.builtin && shape(x.items) === body && (x.name === t.name || x.name === "我的默认模版"))) continue;
    if (userTemplates(names).length >= TEMPLATE_MAX) { deferred.push(t); continue; }
    const name = uniqueName(names, t.name === DEFAULT_TEMPLATE_NAME ? "我的默认模版" : t.name);
    if (local.defaultId === t.id) defaultIndex = create.length;
    // 本机旧模版的联动编号也是当年自动给的：迁过去一律不联动
    create.push({ name, items: unlinked(t.items), links: {} });
    names = { ...names, templates: [...names.templates, { ...t, id: `m${create.length}`, name }] };
  }
  return { create, defaultIndex, deferred };
}

// ---------------------------------------------------------------- 编辑一套模版里的格子

/** 模版里每个面板放了几个（面板库里写「已添加 N 个」） */
export function panelCounts(items: readonly BoardPanelItem[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) out[it.panel] = (out[it.panel] ?? 0) + 1;
  return out;
}

/** 这个面板还能不能再加：「只放一个」的已经有了就不能 */
export function canAddPanel(items: readonly BoardPanelItem[], panel: string): boolean {
  const meta = todayPanelMeta(panel);
  return Boolean(meta) && items.length < TEMPLATE_ITEMS_MAX && !(meta!.single && items.some(it => it.panel === panel));
}

export function addPanel(items: readonly BoardPanelItem[], panel: string): BoardPanelItem[] {
  const meta = todayPanelMeta(panel);
  if (!meta || !canAddPanel(items, panel)) return [...items];
  let i = meta.id;
  for (let n = 2; items.some(it => it.i === i); n++) i = `${meta.id}-${n}`;
  return addItem(items, itemOf(meta, i, 0, 0, meta.size.w, meta.size.h), BOARD_COLS);
}

export const removePanel = (items: readonly BoardPanelItem[], i: string): BoardPanelItem[] => removeItem(items, i, BOARD_COLS);

export function setPanelLink(items: readonly BoardPanelItem[], i: string, link: number): BoardPanelItem[] {
  return items.map(it => (it.i === i && panelLinks(todayPanelMeta(it.panel) ?? {}) ? { ...it, link: validGroup(link) } : it));
}
