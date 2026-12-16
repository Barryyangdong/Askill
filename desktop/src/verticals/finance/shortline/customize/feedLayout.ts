import { FEED_PANELS, REVIEW_SECTION_META, feedUnitsOf, type ReviewSectionId } from "../../review/panelRegistry.ts";
import { STATS_CHAPTERS, STATS_PANELS } from "../statsBoard.ts";
import { THEME_CHAPTERS } from "../themeBoard.ts";

export type FeedKind = "market" | "stats" | "theme";
export interface FeedLayout { order: string[]; wide: string[]; overview: boolean; band?: boolean }
export interface FeedChoice { id: string; title: string; group: string; pair?: string; detail?: string }

const pairs: Record<ReviewSectionId, string[][]> = {
  market: [["charts", "indices"], ["breadth", "exchanges"]],
  emotion: [["rhythm", "cycle", "matrix"], ["money", "premium", "loss"]],
  relay: [["ladder", "metrics"], ["seal", "system"], ["firstboard", "lianban", "broken"]],
  themes: [["tree", "timing"], ["tiers", "news"], ["funds", "dragon"]],
  risk: [["alerts", "events", "check"]],
  background: [["charts"], ["global"]],
};

// 默认清单与正文共用阅读顺序，数据提示和盘中入口仍随页面状态显示。
export const feedChoices: Record<FeedKind, FeedChoice[]> = {
  market: REVIEW_SECTION_META.flatMap(({ id, title }) => {
    const names = pairs[id].flat().map(name => id + "." + name);
    const ids = new Set([...names, ...feedUnitsOf(id).filter(m => !m.aux && m.place !== "hero").map(m => m.id)]);
    return [...ids].flatMap(key => {
      const meta = FEED_PANELS[key];
      const row = pairs[id].find(group => group.includes(key.split(".")[1]!));
      return meta ? [{ id: key, title: meta.title, group: title, pair: row && row.length > 1 ? id + "." + row[0] : undefined, detail: meta.info }] : [];
    });
  }),
  stats: STATS_PANELS.map(p => ({ id: p.id, title: p.title, group: STATS_CHAPTERS.find(c => c.id === p.chapter)!.title, pair: p.place === "half" ? p.chapter : undefined })),
  theme: THEME_CHAPTERS.map(c => ({ id: c.id, title: c.title, group: "题材详情" })),
};
export const fullFeed = (kind: FeedKind): FeedLayout => ({ order: feedChoices[kind].map(c => c.id), wide: [], overview: true, band: true });

const compact = {
  market: ["market.breadth", "emotion.rhythm", "emotion.money", "relay.ladder", "themes.tree", "risk.alerts"],
  stats: ["heat", "position", "trends", "seal", "shift"],
  theme: ["trend", "members", "drivers"],
};
export function compactFeed(kind: FeedKind): FeedLayout {
  return { ...fullFeed(kind), order: [...compact[kind]], overview: false };
}

export function readFeed(kind: FeedKind, raw: unknown): FeedLayout {
  const fallback = fullFeed(kind);
  if (!raw || typeof raw !== "object") return fallback;
  const value = raw as Partial<FeedLayout>;
  const known = (v: unknown) => Array.isArray(v) ? [...new Set(v.filter((id): id is string => typeof id === "string" && fallback.order.includes(id)))] : [];
  const order = known(value.order);
  return order.length ? { order, wide: known(value.wide).filter(id => order.includes(id)), overview: value.overview !== false, band: value.band !== false } : fallback;
}

export function feedRows<T>(kind: FeedKind, items: T[], id: (item: T) => string, wide: string[] = []): T[][] {
  const rows: T[][] = [];
  let pair: string | undefined;
  for (const it of items) {
    const key = id(it);
    const next = wide.includes(key) ? undefined : feedChoices[kind].find(c => c.id === key)?.pair;
    if (next && pair === next) rows.at(-1)!.push(it);
    else rows.push([it]);
    pair = next;
  }
  return rows;
}

/** 跨章移动时保留每块原来的读数口径，连续的同章合并；再次出现的章有独立的跳转锚点。 */
export function marketGroups(order: string[]) {
  const groups: { id: ReviewSectionId; anchor: string; title: string; ids: string[] }[] = [];
  for (const key of order) {
    const id = FEED_PANELS[key]?.section;
    if (!id) continue;
    const last = groups.at(-1);
    if (last?.id === id) { last.ids.push(key); continue; }
    const nth = groups.filter(g => g.id === id).length + 1;
    const title = REVIEW_SECTION_META.find(s => s.id === id)!.title;
    groups.push({ id, title: nth === 1 ? title : title + " · " + nth, anchor: nth === 1 ? id : id + "-" + key.slice(id.length + 1), ids: [key] });
  }
  return groups;
}
