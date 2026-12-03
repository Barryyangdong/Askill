import { useNavigate, useParams } from "react-router-dom";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { GpuRentPanel } from "@/components/GpuRentPanel";

// 产业信号：每期从公开零鉴权数据源移植一个「一句话信号」小栏目，逐期在此添加。
const TABS = [
  { key: "gpu-rent", label: "GPU租金", desc: "近一年走势、现货中位价、远期资金预期" },
];


export function Signals() {
  // 当前小栏目由路由驱动（/signals/:tab），可以直接收藏、分享；侧栏只到产业信号这一级。不认识的参数回落到第一个
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam! : TABS[0]!.key;
  const cur = TABS.find((t) => t.key === tab)!;

  useAiPage({
    key: `signals:${tab}`,
    title: `产业信号 · ${cur.label}`,
    context: `产业信号 · 当前小栏目「${cur.label}」：${cur.desc}。可选小栏目：${TABS.map((t) => t.label).join("、")}。`,
    suggestions: ["这个信号怎么读", "它领先还是滞后", "什么情况下算转向"],
  });

  return (
    <div>
      <PageHeader title="产业信号" description="零鉴权公开数据直连，每期加一个小栏目。" />

      {TABS.length > 1 && (
        <Tabs variant="nav" label="产业信号小栏目" className="mb-4" value={tab}
          options={TABS.map(({ key, label }) => ({ key, label }))}
          onChange={(key) => navigate(`/signals/${key}`)} />
      )}

      <Panel title={cur.label} meta={cur.desc}>
        {cur.key === "gpu-rent" && <GpuRentPanel />}
      </Panel>

      <p className="mt-3 text-caption text-3">
        只呈现公开接口的价格事实与合约报价，不产出「过剩 / 短缺」的判断，不构成任何建议；怎么解读交给你自己接入的 AI（工具名 query_gpu_rent）。
      </p>
      <Disclaimer />
    </div>
  );
}
