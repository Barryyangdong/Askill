import type { WatchView } from "./watchTypes";

/**
 * 持仓、自选和因它们才有的异动是个人的：存进浏览器（lib/query/lastSeen.ts）之前去掉，只存公开那部分。
 * 打开时先摆出公开的，个人的紧接着由这一轮轮询补上。
 */
const PERSONAL_SOURCES = new Set(["持仓", "自选"]);
export const publicPart = (v: WatchView): WatchView => ({
  ...v, holdings: [], watchlist: [], events: v.events?.filter(e => !e.personal && e.kind !== "position"),
  alerts: v.alerts.filter(a => !a.sources.some(s => PERSONAL_SOURCES.has(s))),
});
