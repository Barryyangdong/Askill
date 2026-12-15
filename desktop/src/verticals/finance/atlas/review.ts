import type { EmotionCycle, ThemeNode } from "../shortline/types";
import { ratio, stock, type Topic } from "./model.ts";

export const reviewTopics = (nodes: ThemeNode[]): Topic[] =>
  nodes
    .filter((t) => t.limit_up > 0)
    .sort((a, b) => b.limit_up - a.limit_up)
    .map((t) => ({
      name: t.tag,
      count: t.limit_up,
      highest: t.highest,
      detail: t.state + " · " + t.highest + " 板",
      members: t.members.map(stock),
    }));
export function cyclePoints(cycle: EmotionCycle | undefined, day: string) {
  if (!cycle?.available) return [];
  return (cycle.series ?? [])
    .filter((s) => s.date <= day)
    .map((s) => ({
      day: s.date,
      label: s.date.slice(5),
      y: s.score,
      extra: "涨停 " + s.limit_up + " · 炸板 " + ratio(s.broken_rate),
    }));
}
