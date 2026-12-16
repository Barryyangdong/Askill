import { useCallback, useMemo, useRef } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router-dom";
import { Tabs } from "@/components/ui/Tabs";
import { backend, withSignal } from "@/lib/backend";
import { cachedQuery } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { dailyTiersQuery, peekDailyTiers } from "@/lib/dailyReviewData";
import { reviewDayGuess, useTradingDayStore } from "@/lib/tradingDay";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { shortlinePageQuery } from "./api";
import type { ReviewTiersResult } from "@/lib/reviewTiers";
import { ThemeManagement, useThemeCatalog, type ManagedTheme, type ThemeSource } from "./ThemeManagement";
import { ThemeReviewTab } from "./ThemeReview";
import { Notice } from "@/components/ui/Notice";
import { errorSummary } from "./errorSummary";
import type { ViewTabProps } from "./WeeklyTab";
import type { FeedLayout } from "./customize/feedLayout";

type Mode = "review" | "manage";
const modes: {key: Mode; label: string}[] = [{key: "review", label: "题材复盘"}, {key: "manage", label: "题材管理"}];
const topics = "同花顺涨停题材";
const industries = "东财涨停行业";
const sourceKey = (parent: string, name: string) => `source:${parent}|${name}`;
const standard = "标准行业分类";
/** 标准行业分类：按日取，一天内不变（24 小时） */
const industriesQuery = cachedQuery<ThemeSource[], string>({
  key: day => queryKeys.market.theme("industries", day),
  id: day => day,
  fetch: async (day, { signal, refresh }) => {
    const {envelope} = await withSignal(signal, () => backend.fetch("cn_review_industry_members", {args: {day}, refresh}));
    const groups = envelope.extra?.groups;
    if (envelope.status !== "ok" || envelope.extra?.date !== day || !Array.isArray(groups)) {
      throw new Error("未取得该日标准行业分类。");
    }
    return groups.map((t: ThemeSource) => ({...t, parent: standard}));
  },
  ttl: () => 24 * 3_600_000,
  acrossPeriods: true,
});

/**
 * 题材页要预取的公开读数（复盘日那天的轮动、题材事件树、连板天梯、情绪分数，和 useThemeDesk 同一批查询、同一份缓存）。
 * 进复盘时空闲里顺手调一次；全站预取（鼠标停在侧栏入口上）也调它。day 不给就用本机日历估的复盘日，估不出就不取。
 */
export function prefetchThemes(client: QueryClient, day?: string | null) {
  const d = day ?? reviewDayGuess(undefined, useTradingDayStore.getState());
  if (!d) return;
  for (const [query, ids] of [["shortline_rotation", ["rotation"]], ["shortline_themes", ["themes", "firstboard"]], ["shortline_ladder", ["ladder"]]] as const) {
    void client.prefetchQuery(shortlinePageQuery.options({ query, ids: [...ids], date: d }));
  }
  void client.prefetchQuery(rhythmQuery.options(d));
}

export function reviewSources(result: ReviewTiersResult | undefined, day: string): ThemeSource[] {
  if (result?.date !== day) return [];
  const sources = new Map<string, ThemeSource>();
  function add(parent: string, name: string, code: string, stockName: string) {
    if (!name.trim()) return;
    const key = sourceKey(parent, name);
    const entry = sources.get(key) ?? {parent, name, stocks: []};
    if (!entry.stocks.some(s => s.code === code)) entry.stocks.push({code, name: stockName});
    sources.set(key, entry);
  }
  for (const group of result.groups) {
    for (const stock of group.stocks) {
      const code = normalizeMarketSymbol(stock.symbol);
      if (!code || !/^\d{6}$/.test(code)) continue;
      add(industries, group.industry, code, stock.name);
      for (const tag of stock.tags) add(topics, tag, code, stock.name);
    }
  }
  return Array.from(sources.values()).sort((a, b) => b.stocks.length - a.stocks.length || a.name.localeCompare(b.name, "zh-CN"));
}

export function ThemeWorkspace(props: ViewTabProps & { panelLayout?: FeedLayout }) {
  const {day} = props;
  const catalog = useThemeCatalog();
  const activeReview = useRef<{name: string; id?: string; date: string} | null>(null);
  const remember = useCallback((name: string, id: string | undefined, date: string) => {
    activeReview.current = {name, id, date};
  }, []);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const mode = params.get("themeView") === "manage" ? "manage" : "review";
  const selectedId = params.get("themeId") || undefined;
  const name = params.get("theme") || undefined;
  const requestedDay = params.get("sampleDate");
  const sampleDay = requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) && requestedDay <= day ? requestedDay : day;
  const needsSources = mode === "manage" || selectedId?.startsWith("source:");
  const needsIndustry = mode === "manage" || selectedId?.startsWith(sourceKey(standard, ""));
  const industryRead = useQuery({ ...industriesQuery.options(sampleDay), enabled: Boolean(needsIndustry) });
  const industryError = needsIndustry && industryRead.isError ? "标准行业分类暂未取得，可点页头刷新重试。" : "";
  const tiersRead = useQuery({ ...dailyTiersQuery.options(sampleDay), enabled: Boolean(needsSources) });
  const sourceError = needsSources && tiersRead.isError ? tiersRead.error.message || "来源题材读取失败" : "";
  const dated = tiersRead.data?.date === sampleDay ? tiersRead.data : peekDailyTiers(sampleDay) ?? undefined;
  const industryGroups = industryRead.data;
  const sources = useMemo(() => [...reviewSources(dated, sampleDay), ...(industryGroups ?? [])], [dated, sampleDay, industryGroups]);
  const selectedSource = selectedId ? sources.find(t => sourceKey(t.parent ?? "", t.name) === selectedId) : undefined;
  const managed = useMemo(() => [
    ...catalog.themes.map(t => {
      const parent = t.parentId && catalog.themes.find(item => item.id === t.parentId);
      return { id: t.id, name: t.name, path: parent ? parent.name + " / " + t.name : t.name, members: t.stocks };
    }),
    ...(selectedSource && selectedId ? [{id: selectedId, name: selectedSource.name, path: selectedSource.parent + " / " + selectedSource.name, members: selectedSource.stocks}] : []),
  ], [catalog.themes, selectedSource, selectedId]);

  function update(nextMode: Mode, tag: string | undefined, id: string | undefined, sample = sampleDay) {
    const next = new URLSearchParams(params);
    if (nextMode === "manage") next.set("themeView", "manage"); else next.delete("themeView");
    if (tag) next.set("theme", tag); else next.delete("theme");
    // A public matrix theme and its directory entry share the same notes and selection.
    if (id && !(nextMode === "review" && id === sourceKey(topics, tag ?? ""))) next.set("themeId", id);
    else next.delete("themeId");
    if (sample !== day) next.set("sampleDate", sample); else next.delete("sampleDate");
    if (next.toString() !== params.toString()) setParams(next, {replace: mode === nextMode, state: location.state, preventScrollReset: true});
  }
  function fromCatalog(theme: ManagedTheme | ThemeSource, nextMode: Mode) {
    const id = "id" in theme ? theme.id : sourceKey(theme.parent ?? "", theme.name);
    update(nextMode, theme.name, id);
  }
  return <div className={mode === "review" ? "theme-review-workspace" : "space-y-4"}>
    <Tabs variant="nav" value={mode} options={modes} label="题材工作区" className="theme-mode-nav" onChange={next => {
      if (mode === next) return;
      const active = activeReview.current;
      if (next === "manage" && active?.name) update(next, active.name, active.id ?? sourceKey(topics, active.name), active.date);
      else update(next, name, selectedId);
    }} />
    {mode === "review"
      ? <ThemeReviewTab {...props} onActiveTheme={remember} managedThemes={managed} selectedTheme={name} selectedThemeId={selectedId} selectedDate={sampleDay}
          longWindow={params.get("themeWindow") === "10"} onWindowChange={long => {
            const next = new URLSearchParams(params);
            if(long) next.set("themeWindow","10"); else next.delete("themeWindow");
            setParams(next,{replace:true, state:location.state, preventScrollReset:true});
          }}
          onSelectTheme={(tag, id, date) => update("review", tag, id, date ?? day)}
          onManageTheme={(tag, id, date) => update("manage", tag, id ?? sourceKey(topics, tag), date ?? day)} />
      : <>
          {sourceError && <Notice role="status" className="text-caption text-2">{sampleDay} 的来源题材暂不可用 · {errorSummary(sourceError)}</Notice>}
          {industryError && <Notice role="status" className="text-caption text-2">{industryError}</Notice>}
          <ThemeManagement day={sampleDay} catalog={catalog} sources={sources}
            initialId={selectedId ?? (name ? sourceKey(topics, name) : undefined)}
            onEmpty={() => update("manage", undefined, undefined)}
            onSelect={theme => fromCatalog(theme, "manage")} onReview={theme => fromCatalog(theme, "review")} />
        </>}
  </div>;
}
