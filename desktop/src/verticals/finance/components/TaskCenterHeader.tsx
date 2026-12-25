import { useEffect, useRef, type ComponentProps } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { PageHeader } from "./ui/PageHeader";
import { Tabs } from "./ui/Tabs";

const TABS = [{ key: "tasks", label: "任务" }, { key: "notes", label: "研究记录" }] as const;
type TaskCenterTab = (typeof TABS)[number]["key"];

/**
 * 任务中心的页头：「任务」和「研究记录」两个页签共用一个标题，右侧工具各页自己给。
 * 两个页签各有自己的地址（/tasks、/notes），收藏的链接和记录里存的来源都照样能打开。
 */
export function TaskCenterHeader({ tab, ...header }: { tab: TaskCenterTab } & Omit<ComponentProps<typeof PageHeader>, "title">) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const box = useRef<HTMLDivElement>(null);
  // 换页签等于换了一页，焦点会落到正文；从页签过来的，把它放回页签上，方向键能接着换
  const switched = (state as { taskCenterTab?: boolean } | null)?.taskCenterTab === true;
  useEffect(() => {
    if (switched) box.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [switched]);
  return <>
    <PageHeader title="任务中心" {...header} />
    <div ref={box}>
      <Tabs variant="nav" label="任务中心的栏目" className="mb-4 max-sm:[&>button]:min-h-11" value={tab} options={[...TABS]}
        onChange={next => { if (next !== tab) void navigate("/" + next, { state: { taskCenterTab: true } }); }} />
    </div>
  </>;
}
