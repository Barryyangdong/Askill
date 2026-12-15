/**
 * 复盘几页的公开读数预取（悬停在侧栏入口上、或进了复盘空闲时调，见 lib/pagePrefetch.ts）。
 * 查询定义和页面用的是同一份（queryKey 一字不差），预取到的页面打开时直接用：
 * - 复盘日：盘面页表头那一查（shortline · emotion，不带日期 = 本机服务定的默认复盘日）；
 * - 盘面：今日情绪那四组块（useReviewDay）；
 * - 题材：十日轮动、情绪节奏（themeDeskData），题材树和天梯与盘面同一组块；
 * - 历史与统计：近 5 天、情绪历史、涨停样本（statsDeskData；结构变化带着用户自己登记的制度事件，不预取）。
 * 只预取「跟着最新」的那天；用户钉了别的日子时页面照常自己取。
 */
import type { QueryClient } from "@tanstack/react-query";

import { rhythmQuery } from "../components/ReviewSentimentRhythm";
import { emotionOf, shortlinePageQuery } from "../shortline/api";
import { readStatsWindow } from "../shortline/statsDeskData";
import { shortlineViewQuery } from "../shortline/useView";

/** 和 useReviewDay 的 BLOCKS 同一组 */
const TODAY_BLOCKS: { query: string; ids: string[] }[] = [
  { query: "shortline_facts", ids: ["facts"] },
  { query: "shortline_themes", ids: ["themes", "firstboard"] },
  { query: "shortline_cycle", ids: ["cycle"] },
  { query: "shortline_ladder", ids: ["ladder"] },
];

/** 默认复盘日：先取（或直接用缓存里新鲜的）表头那一查；拿不到返回 null */
export async function prefetchReviewDay(client: QueryClient): Promise<string | null> {
  const page = await client.fetchQuery(shortlinePageQuery.options({ query: "shortline", ids: ["emotion"], date: undefined }));
  return emotionOf(page, undefined).head.day;
}

const blocks = (client: QueryClient, day: string, list = TODAY_BLOCKS) =>
  Promise.all(list.map(({ query, ids }) => client.prefetchQuery(shortlinePageQuery.options({ query, ids, date: day }))));

export async function prefetchReviewToday(client: QueryClient): Promise<void> {
  const day = await prefetchReviewDay(client);
  if (day) await blocks(client, day);
}

export async function prefetchThemes(client: QueryClient): Promise<void> {
  const day = await prefetchReviewDay(client);
  if (!day) return;
  await Promise.all([
    blocks(client, day, [{ query: "shortline_rotation", ids: ["rotation"] }, TODAY_BLOCKS[1]!, TODAY_BLOCKS[3]!]),
    client.prefetchQuery(rhythmQuery.options(day)),
  ]);
}

export async function prefetchStats(client: QueryClient): Promise<void> {
  const day = await prefetchReviewDay(client);
  if (!day) return;
  const days = readStatsWindow();
  await Promise.all([
    client.prefetchQuery(shortlineViewQuery.options({ id: "shortline_weekly", day, days: undefined })),
    client.prefetchQuery(shortlineViewQuery.options({ id: "shortline_history", day, days })),
    client.prefetchQuery(shortlineViewQuery.options({ id: "shortline_samples", day, days })),
  ]);
}
