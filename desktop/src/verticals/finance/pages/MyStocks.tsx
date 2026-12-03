import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LayoutList, Star, Wallet } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageTabs } from "@/components/ui/PageTabs";
import { storageGet, storageSet } from "@/lib/storage";
import { MyStocksBoard } from "@/components/MyStocksBoard";
import { Watchlist } from "./Watchlist";
import { Portfolio } from "./Portfolio";

type Tab = "all" | "watch" | "hold";
const TAB_KEY = "vr-my-stocks-tab";
const isTab = (v: string | null): v is Tab => v === "all" || v === "watch" || v === "hold";

/**
 * 我的股票：总览（自选、持仓、观察计划、近期事件合成一张表）+ 自选 + 持仓三个视图。
 * 地址里的 `?tab=` 说了算（旧的 /watchlist、/portfolio 跳过来会带上），没有就回到上次看的那个；第一次来落到总览。
 * `?entry=1` 打开持仓的「记一笔 / 导入」抽屉。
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

  const tabs = <PageTabs label="我的股票" value={tab} onChange={(t) => pick(t)}
    options={[{ key: "all", label: "总览", icon: LayoutList }, { key: "watch", label: "自选", icon: Star }, { key: "hold", label: "持仓", icon: Wallet }]} />;
  if (tab === "watch") return <Watchlist tabs={tabs} />;
  if (tab === "hold") return <Portfolio tabs={tabs} entryRequested={params.get("entry") === "1"} onEntryClosed={() => pick("hold")} />;
  return <div>
    <PageHeader title="我的股票" description="自选、持仓、观察计划和近期公司事件合成一张表，每只股票一行。持仓只在本机显示，不发给 AI。" />
    <MyStocksBoard tabs={tabs} onAddWatch={() => pick("watch")} onAddHolding={() => pick("hold", true)} />
  </div>;
}
