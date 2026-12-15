import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { storageGet, storageSet } from "@/lib/storage";
import { useTradingDay } from "@/lib/tradingDay";
import { cn } from "@/lib/utils";
import { rememberedSector } from "./SectorDetail";
import { NewsFlash } from "../news/NewsFlash";
import { MyStocksNews } from "../news/MyStocksNews";
import { OutsidePanel, cctvQuery, macroQuery, wscnQuery } from "../news/OutsidePanel";
import { newsDeskQuery } from "../news/queries";
import type { QueryClient } from "@tanstack/react-query";

/**
 * 市场资讯 = A 股消息台（2026-12 重做）。三个栏目按一天的节奏排：
 *   快讯（盘中）：财联社 + 东财 + 华尔街见闻合流，程序打题材 / 个股标签并配上盘面；顶上是可核对的消息解读
 *   我的票：自选 + 持仓的公告与新闻（/intel/filings、/intel/news 两个来源）
 *   政策与外围（盘前盘后）：新闻联播、外围快讯、利率 / 宏观 / 股指大宗的事件概率
 * 旧栏目：赛道资讯（106 个海外科技 RSS 源）挪到「产业链 → 海外产业线索」；/intel/events 并进政策与外围。
 */
const TABS = [
  { key: "flash", group: "flash", label: "快讯", desc: "财联社电报、东财 7×24、华尔街见闻 A 股频道合流去重；题材标签和盘面由程序算" },
  { key: "filings", group: "mine", label: "我的票", desc: "自选和持仓最近的公告（巨潮公开披露）" },
  { key: "news", group: "mine", label: "我的票", desc: "自选和持仓最近的新闻（公开源）" },
  { key: "outside", group: "outside", label: "政策与外围", desc: "新闻联播、外围快讯、预测市场对利率与宏观数据的定价" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const GROUPS = [
  { key: "flash", label: "快讯", to: "flash" },
  { key: "mine", label: "我的票", to: "filings" },
  { key: "outside", label: "政策与外围", to: "outside" },
] as const;
const LAST_TAB = "Askill-intel-tab";
const LEGACY: Record<string, TabKey> = { events: "outside" };

/**
 * 市场资讯要预取的公开读数（今天的快讯、新闻联播、外围快讯、事件概率），和页面同一份缓存（只预取公开的，「我的票」不预取）。
 * 全站预取（鼠标停在侧栏入口上）调它。
 */
export function prefetchIntel(client: QueryClient) {
  void client.prefetchQuery(newsDeskQuery.options(shanghaiToday()));
  void client.prefetchQuery(cctvQuery.options());
  void client.prefetchQuery(wscnQuery.options());
  void client.prefetchQuery(macroQuery.options());
}

export const shanghaiToday = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(now);

export function Intel() {
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const requested = params.get("symbol") ?? "";
  const focused = /^\d{6}$/.test(requested) ? requested : undefined;
  const [remembered] = useState(() => storageGet(LAST_TAB));
  const { date, pinned } = useTradingDay();
  const today = shanghaiToday();
  // 跟着最新就看今天（周末、晚上的快讯照样有）；条上指定了哪天就看那天的存档
  const day = pinned && date < today ? date : today;

  const asTab = (k: string | null | undefined): TabKey | null => (k && TABS.some((t) => t.key === k) ? (k as TabKey) : k && LEGACY[k] ? LEGACY[k]! : null);
  const tab: TabKey = asTab(tabParam) ?? (focused ? "filings" : asTab(remembered)) ?? "flash";
  const cur = TABS.find((t) => t.key === tab)!;
  useEffect(() => { if (tabParam !== "investment-news") storageSet(LAST_TAB, tab); }, [tab, tabParam]);

  useAiPage({
    key: `intel:${cur.group}`,
    title: `市场资讯 · ${cur.label}`,
    context: `市场资讯（A 股消息台）· 当前栏目「${cur.label}」，日期 ${day}。栏目：快讯（三源合流，题材 / 个股标签由程序匹配）、我的票、政策与外围。快讯可用视图 news_desk 查，收盘消息配对用 news_review。只当线索，不当事实；不荐股。`,
    suggestions: ["今天消息面最集中的是哪几个方向", "哪些涨停题材找得到对应消息", "新闻联播里有没有提到产业相关的内容"],
  });

  // 赛道资讯挪到了产业链：旧地址、收藏、AI 回答里的链接照样能打开
  if (tabParam === "investment-news") return <Navigate replace to={`/sectors/${rememberedSector()}?view=overseas`} />;

  const go = (key: string) => navigate({ pathname: `/intel/${key}`, search: focused ? `?${params.toString()}` : "" });

  return (
    <div>
      <PageHeader title="市场资讯" />
      <div role="tablist" aria-label="资讯栏目" className="mb-4 flex max-w-full items-center gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {GROUPS.map((g) => (
          <button key={g.key} role="tab" aria-selected={cur.group === g.key} onClick={() => go(g.to)}
            className={cn("relative inline-flex shrink-0 items-center whitespace-nowrap px-2.5 py-2 text-body transition-colors",
              cur.group === g.key ? "font-medium text-1 after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5 after:bg-accent" : "text-2 hover:text-1")}>
            {g.label}
          </button>
        ))}
        {day !== today && <span className="ml-auto shrink-0 text-caption text-3">看的是 {day} 的存档</span>}
      </div>

      {focused && cur.group === "mine" && (
        <div className="mb-3 flex items-center gap-3 text-caption text-2">
          <span>仅查看 <span className="font-mono">{focused}</span></span>
          <button className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => navigate(`/intel/${cur.key}`)}>查看全部自选</button>
          <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/workbench?symbol=${focused}`}>返回个股</Link>
        </div>
      )}

      <Panel title={cur.label} meta={cur.desc}>
        {cur.key === "flash" ? (
          <NewsFlash key={day+(params.get("q")??focused??"")} initial={params.get("q")??focused} day={day} isToday={day === today} />
        ) : cur.key === "filings" || cur.key === "news" ? (
          <MyStocksNews key={`${cur.key}:${focused ?? "mine"}`} kind={cur.key} focused={focused} onKind={(k) => go(k)} />
        ) : (
          <OutsidePanel today={today} />
        )}
      </Panel>

      <p className="mt-3 text-caption text-3">公开信息整理 · 题材与封板数据由程序计算。消息先后不代表因果。</p>
      <Disclaimer />
    </div>
  );
}
