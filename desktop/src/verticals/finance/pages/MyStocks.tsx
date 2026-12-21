import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LayoutList, Star, Wallet } from "lucide-react";
import { PageTabs } from "@/components/ui/PageTabs";
import { storageGet, storageSet } from "@/lib/storage";
import { MyStocksBoard } from "@/components/MyStocksBoard";
import { MyModeLine } from "@/components/MyModeLine";
import { Watchlist } from "./Watchlist";
import { Portfolio } from "./Portfolio";

type Tab = "all" | "watch" | "hold";
const TAB_KEY = "vr-my-stocks-tab";
const isTab = (v: string | null): v is Tab => v === "all" || v === "watch" || v === "hold";

/**
 * 我的票（「我的」第一项）：总览（自选、持仓、提醒条件、近期事件合成一张表）+ 自选 + 持仓三个视图。
 * 持仓页的「记一笔」「导入成交单」打开的是全站同一个抽屉（components/TradeEntry.tsx）。
 * 地址里的 `?tab=` 说了算（旧的 /watchlist、/portfolio 跳过来会带上），没有就回到上次看的那个；第一次来落到总览。
 * `?entry=1` 打开持仓的「记一笔 / 导入」抽屉。
 * 总览顶部一行是「我的模式」今天的结论（点进模式页；没有我的模式时一行轻引导），不进 AI 页面上下文。
 */
export function MyStocks() {
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get("tab");
  const remembered = storageGet(TAB_KEY);
  const tab: Tab = isTab(fromUrl) ? fromUrl : isTab(remembered) ? remembered : "all";
  useEffect(() => { storageSet(TAB_KEY, tab); }, [tab]);
  const pick = (t: Tab, entry = false) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set("tab", t);
    if (entry) next.set("entry", "1"); else next.delete("entry");
    return next;
  }, { replace: true });

  const tabs = <PageTabs label="我的票" value={tab} onChange={(t) => pick(t)}
    options={[{ key: "all", label: "总览", icon: LayoutList }, { key: "watch", label: "自选", icon: Star }, { key: "hold", label: "持仓", icon: Wallet }]} />;
  if (tab === "watch") return <Watchlist tabs={tabs} />;
  if (tab === "hold") return <Portfolio tabs={tabs} entryRequested={params.get("entry") === "1"} onEntryClosed={() => pick("hold")} />;
  return <MyStocksBoard tabs={tabs} modeLine={<MyModeLine />} onAddWatch={() => pick("watch")} onAddHolding={() => pick("hold", true)} />;
}
