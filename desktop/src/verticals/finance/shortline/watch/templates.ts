/**
 * 看板模版（纯函数）：一套模版 = 一组面板格子（哪个面板、在哪、多大、联动编号几）+ 各联动编号当前选中的东西。
 * 可以存多套、切换、改名、设为默认；读回来的文档过一遍 parseTemplateDoc（版本迁移、丢掉不认识的面板、收进网格、去重）。
 * 存在哪由 storage.ts 的适配层决定；带状态的那一层在 boardStore.ts。
 */
import { BOARD_COLS, TODAY_PANELS, panelLinks, todayPanelMeta, type TodayPanelMeta } from "../todayBoard.ts";
import { addItem, compact, removeItem, type GridItem } from "./grid.ts";
import { LINK_NONE, parseLinkState, validGroup, type LinkState } from "./link.ts";

export const TEMPLATE_VERSION = 1;
export const TEMPLATE_NAME_MAX = 16;
export const TEMPLATE_MAX = 12;
export const DEFAULT_TEMPLATE_ID = "default";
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
  /** 各联动编号当前选中的个股和题材 */
  links: LinkState;
  updatedAt: string;
}
export interface TemplateDoc {
  version: number;
  /** 打开盯盘时先显示哪一套 */
  defaultId: string;
  templates: BoardTemplate[];
}

type Place = [panel: string, x: number, y: number, w: number, h: number];
/**
 * 默认模版：覆盖注册表里的全部面板。从上到下按盘中看盘的顺序排：
 * 状态与指标带 → 连板天梯 + 分布量能 + 情绪路径 → 题材涨停 → 行情池 + 综合排名 → 风向标 + 异动 + 验证 → 收盘与竞价、盘前的几块。
 * 24 列；1440 和 1920 两档都按这一份等比放宽。
 */
const DEFAULT_PLACES: Place[] = [
  ["status", 0, 0, 24, 2],
  ["band", 0, 2, 24, 3],
  ["liveLadder", 0, 5, 14, 22],
  ["breadth", 14, 5, 10, 14],
  ["path", 14, 19, 10, 8],
  ["themes", 0, 27, 24, 12],
  ["pool", 0, 39, 12, 14],
  ["ranks", 12, 39, 12, 14],
  ["vane", 0, 53, 11, 13],
  ["alerts", 11, 53, 6, 13],
  ["checks", 17, 53, 7, 13],
  ["close", 0, 66, 24, 4],
  ["auction", 0, 70, 11, 13],
  ["auctionTop", 11, 70, 6, 13],
  ["plan", 17, 70, 7, 13],
  ["yesterday", 0, 83, 11, 5],
  ["ladderNames", 0, 88, 11, 8],
  ["slots", 11, 83, 13, 13],
];

const itemOf = (meta: TodayPanelMeta, i: string, x: number, y: number, w: number, h: number, link?: number): BoardPanelItem => ({
  i, panel: meta.id, x, y, w, h, minW: meta.min.w, minH: meta.min.h, link: link ?? (panelLinks(meta) ? 1 : LINK_NONE),
});

export function defaultItems(panels: readonly TodayPanelMeta[] = TODAY_PANELS): BoardPanelItem[] {
  const placed = DEFAULT_PLACES.flatMap(([id, x, y, w, h]) => { const meta = panels.find(p => p.id === id); return meta ? [itemOf(meta, id, x, y, w, h)] : []; });
  // 注册表里新加、还没排进默认版面的面板：按默认尺寸接在最下面，保证「默认模版覆盖全部面板」
  let items = compact(placed, BOARD_COLS);
  for (const meta of panels) if (!items.some(it => it.panel === meta.id)) items = addItem(items, itemOf(meta, meta.id, 0, 0, meta.size.w, meta.size.h), BOARD_COLS);
  return items;
}

const nowIso = () => new Date().toISOString();
export const defaultTemplate = (at = nowIso()): BoardTemplate => ({ id: DEFAULT_TEMPLATE_ID, name: DEFAULT_TEMPLATE_NAME, items: defaultItems(), links: {}, updatedAt: at });
export const defaultDoc = (at = nowIso()): TemplateDoc => ({ version: TEMPLATE_VERSION, defaultId: DEFAULT_TEMPLATE_ID, templates: [defaultTemplate(at)] });

export const cleanName = (raw: unknown, fallback: string): string => {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, TEMPLATE_NAME_MAX) : "";
  return name || fallback;
};

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback);

/** 一组格子读回来：不认识的面板丢掉，「只放一个」的面板留第一个，编号重复的重编，尺寸收进最小值和网格，最后收紧 */
export function parseItems(raw: unknown): BoardPanelItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BoardPanelItem[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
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
  for (const entry of o.templates.slice(0, TEMPLATE_MAX * 2)) {
    if (!entry || typeof entry !== "object") continue;
    const t = entry as Record<string, unknown>;
    let id = typeof t.id === "string" && t.id.trim() ? t.id.trim() : `t${templates.length + 1}`;
    while (templates.some(x => x.id === id)) id = `${id}-2`;
    templates.push({
      id, name: cleanName(t.name, `模版 ${templates.length + 1}`), items: parseItems(t.items), links: parseLinkState(t.links),
      updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : at,
    });
    if (templates.length >= TEMPLATE_MAX) break;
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
  if (doc.templates.length >= TEMPLATE_MAX) return null;
  let n = doc.templates.length + 1;
  while (doc.templates.some(t => t.id === `t${n}`)) n++;
  const id = `t${n}`;
  let label = cleanName(name, `模版 ${n}`);
  for (let k = 2; doc.templates.some(t => t.name === label); k++) label = `${cleanName(name, `模版 ${n}`).slice(0, TEMPLATE_NAME_MAX - 2)} ${k}`;
  const items = (from?.items ?? defaultItems()).map(it => ({ ...it }));
  return { id, doc: { ...doc, templates: [...doc.templates, { id, name: label, items, links: { ...(from?.links ?? {}) }, updatedAt: at }] } };
}

export function saveTemplate(doc: TemplateDoc, template: BoardTemplate, at = nowIso()): TemplateDoc {
  return replace(doc, { ...template, name: cleanName(template.name, templateOf(doc, template.id).name), items: parseItems(template.items), updatedAt: at });
}

/** 删掉一套。最后一套不能删；删的是默认那套时，默认换成剩下的第一套 */
export function deleteTemplate(doc: TemplateDoc, id: string): TemplateDoc {
  if (doc.templates.length <= 1 || !doc.templates.some(t => t.id === id)) return doc;
  const templates = doc.templates.filter(t => t.id !== id);
  return { ...doc, templates, defaultId: doc.defaultId === id ? templates[0]!.id : doc.defaultId };
}

export const setDefaultTemplate = (doc: TemplateDoc, id: string): TemplateDoc => (doc.templates.some(t => t.id === id) ? { ...doc, defaultId: id } : doc);
export const setTemplateLinks = (doc: TemplateDoc, id: string, links: LinkState): TemplateDoc => {
  const t = doc.templates.find(x => x.id === id);
  return t ? replace(doc, { ...t, links }) : doc;
};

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
  return Boolean(meta) && !(meta!.single && items.some(it => it.panel === panel));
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
