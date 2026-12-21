import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Settings2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Tabs } from "@/components/ui/Tabs";
import { Drawer } from "@/journal/bits";
import { storageGet, storageSet } from "@/lib/storage";
import { REMINDER_TABS, reminderTab, type ReminderTab } from "@/lib/reminders";
import { Inbox } from "./Inbox";
import { Observations } from "./Observations";

const LAST_TAB = "vr-reminders-tab";

/**
 * 「我的 · 提醒」（/observations）：收到的（程序发来的提醒，原 /inbox）+ 我设的（自己写的提醒条件和复核日，原观察条件）。
 * 发送时间、推送渠道、免打扰收进页头的设置抽屉。
 * 🔴 不登记页面上下文（不调 useAiPage）：这里有自己写的条件和复核日。
 */
export function Reminders({ settingsOpen = false }: { /** 一进来就打开设置抽屉（测试用） */ settingsOpen?: boolean } = {}) {
  const [params, setParams] = useSearchParams();
  const tab = reminderTab(params, storageGet(LAST_TAB));
  useEffect(() => { storageSet(LAST_TAB, tab); }, [tab]);
  const [drawer, setDrawer] = useState(settingsOpen);
  const close = useCallback(() => setDrawer(false), []);
  const pick = (next: ReminderTab) => setParams(() => new URLSearchParams({ tab: next }));
  return <div className="mx-auto max-w-7xl">
    <PageHeader title="提醒" description="只列事实和你自己写的条件，不给买卖建议。"
      info={<InfoButton label="提醒的说明">
        <p>收到的：盘前提醒、收盘摘要、自选变动，以及你设的条件触达或到了复核日时发来的消息。</p>
        <p>我设的：给一只票写下在等什么（A 股可让程序盘中帮你盯），到复核日回来判定；论点、待办的复核日也列在这里。</p>
      </InfoButton>}
      actionsLabel="提醒工具"
      actions={<ToolbarGroup><IconButton label="提醒设置" hint="发送时间、推送渠道、免打扰" icon={<Settings2 />} aria-expanded={drawer} onClick={() => setDrawer(true)} /></ToolbarGroup>} />
    <Tabs variant="nav" label="提醒的栏目" className="mb-4" value={tab} onChange={pick}
      options={REMINDER_TABS.map(({ key, label }) => ({ key, label }))} />
    {tab === "received" ? <Inbox embedded onSettings={() => setDrawer(true)} /> : <Observations />}
    <Drawer open={drawer} onClose={close} title="提醒设置">
      <Inbox settings embedded />
    </Drawer>
  </div>;
}
