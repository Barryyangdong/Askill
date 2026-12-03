/**
 * 面板联动（纯函数）：每个面板头上有一个联动编号（1–9，或 0 = 不联动）。同编号的面板共用一份「当前选中」——
 * 选中的个股和选中的题材。在任何一个面板里点了个股或题材，同编号的其它面板跟着换。
 * 选中状态按编号记在模版里（templates.ts 的 links），随模版一起保存。
 * 带状态的那一层在 boardStore.ts；面板里用 useWatchLink()（WatchData.tsx）读写。
 */
import type { LinkKind } from "../todayBoard.ts";

export type { LinkKind };
export const LINK_NONE = 0;
export const LINK_GROUPS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export interface LinkedStock { code: string; name: string }
export interface LinkSelection {
  stock: LinkedStock | null;
  theme: string | null;
  /** 最近一次选的是哪一样（两样都有时，分时、日 K 这类面板按它决定画个股还是题材） */
  last: LinkKind | null;
}
export type LinkState = Record<string, LinkSelection>;
export const EMPTY_SELECTION: LinkSelection = { stock: null, theme: null, last: null };

export const validGroup = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 9 ? v : LINK_NONE);

export function linkedOf(state: LinkState | null | undefined, group: number): LinkSelection {
  return (validGroup(group) && state?.[String(group)]) || EMPTY_SELECTION;
}

/** 在某个编号下选中一只个股；编号 0（不联动）什么都不改 */
export function selectStock(state: LinkState, group: number, stock: LinkedStock | null): LinkState {
  if (!validGroup(group)) return state;
  const cur = linkedOf(state, group);
  const code = stock?.code.trim();
  if (!code) return { ...state, [group]: { ...cur, stock: null, last: cur.theme ? "theme" : null } };
  if (cur.stock?.code === code && cur.last === "stock") return state;
  return { ...state, [group]: { ...cur, stock: { code, name: stock!.name.trim() || code }, last: "stock" } };
}

export function selectTheme(state: LinkState, group: number, theme: string | null): LinkState {
  if (!validGroup(group)) return state;
  const cur = linkedOf(state, group);
  const tag = theme?.trim();
  if (!tag) return { ...state, [group]: { ...cur, theme: null, last: cur.stock ? "stock" : null } };
  if (cur.theme === tag && cur.last === "theme") return state;
  return { ...state, [group]: { ...cur, theme: tag, last: "theme" } };
}

export function clearGroup(state: LinkState, group: number): LinkState {
  if (!validGroup(group) || !state[String(group)]) return state;
  const next = { ...state };
  delete next[String(group)];
  return next;
}

/** 本机存的联动状态读回来：坏的丢掉 */
export function parseLinkState(raw: unknown): LinkState {
  const out: LinkState = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const group = validGroup(Number(key));
    if (!group || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const s = v.stock && typeof v.stock === "object" ? v.stock as Record<string, unknown> : null;
    const stock = s && typeof s.code === "string" && s.code.trim() ? { code: s.code.trim(), name: typeof s.name === "string" && s.name.trim() ? s.name.trim() : s.code.trim() } : null;
    const theme = typeof v.theme === "string" && v.theme.trim() ? v.theme.trim() : null;
    if (!stock && !theme) continue;
    const last = v.last === "stock" && stock ? "stock" : v.last === "theme" && theme ? "theme" : stock ? "stock" : "theme";
    out[String(group)] = { stock, theme, last };
  }
  return out;
}

/** CSS 属性选择器里的字符串值（题材名是任意文字） */
export const cssAttr = (v: string): string => v.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\n\r\f]/g, " ");

/**
 * 选中态的样式（一段 CSS 文本）：scope 是面板外框的选择器，面板里凡是带 data-stock-link / data-theme-link 的元素，
 * 值等于当前选中的就标出来。面板自己不用写选中态——新面板只要用 StockLink 和 ThemeTag 就有。
 */
export function linkCss(scope: string, sel: LinkSelection): string {
  const rules: string[] = [];
  const mark = "background: hsl(var(--accent) / .16); outline: 1px solid hsl(var(--accent) / .7); outline-offset: 1px; border-radius: 2px; text-decoration: none;";
  if (sel.stock) rules.push(`${scope} [data-stock-link="${cssAttr(sel.stock.code)}"] { ${mark} }`);
  if (sel.theme) rules.push(`${scope} [data-theme-link="${cssAttr(sel.theme)}"] { ${mark} }`);
  return rules.join("\n");
}
