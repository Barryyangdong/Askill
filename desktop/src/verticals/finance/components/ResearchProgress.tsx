import { useState } from "react";
import { beijingText } from "../../../core/lib/beijingTime";
import { ResearchPath, type ResearchScene } from "./ResearchPath";

const scenes: Record<string, ResearchScene> = {
  profile: "profile", financials: "financials", estimates: "estimates", valuation: "valuation", risk: "risk", report: "report",
};

/** 要等多久：核心取数接模型 API 实测 6 到 13 分钟，本机 Agent、限流的模型会更久；完整取数还没有样本，只说更久 */
export const researchTimeText = (scope: "core" | "full") =>
  `${scope === "full" ? "完整取数多取一批扩展数据，比核心取数更久。" : "核心取数只取关键数据，一般十分钟左右，快慢也看接入的 AI。"}离开页面也会在后台做完。`;

export function ResearchPreview({ labels, scope }: { labels: Record<string, string>; scope: "core" | "full" }) {
  const details: Record<string, string> = {
    profile: "梳理主营", financials: "核对报表", estimates: "查看预期", valuation: "比较估值", risk: "检查反证", report: "追溯出处",
  };
  return <div aria-live="polite" className="mb-4">
    <ResearchPath label="六阶段研究流程" steps={Object.entries(labels).map(([stage, title]) => ({
      scene: scenes[stage] ?? "report", title, detail: details[stage],
    }))} />
    <p className="mt-2 text-caption text-2">{researchTimeText(scope)}</p>
  </div>;
}

interface ProgressRun {
  status: string | null;
  stages: { stage: string; status: string; attempts?: number }[];
  last_events?: unknown[];
}

export function researchStages(run: ProgressRun, known: string[]) {
  const busy = ["running", "cancelling", "finalizing"].includes(run.status ?? "");
  if (!busy && run.stages.length) return run.stages;
  const saved = new Map(run.stages.map(stage => [stage.stage, stage]));
  const latest = [...(run.last_events ?? [])].reverse()
    .filter((event): event is Record<string, unknown> => !!event && typeof event === "object" && !Array.isArray(event))
    .find(event => typeof event.stage === "string" && known.includes(event.stage));
  return known.map(stage => {
    const value = saved.get(stage) ?? { stage, status: "pending" };
    if (busy && latest?.stage === stage && !["complete", "incomplete", "cancelled"].includes(value.status) &&
        !["stage.completed", "stage.failed", "stage.cancelled"].includes(String(latest.type))) {
      return { stage, status: run.status === "cancelling" ? "cancelling" : "running" };
    }
    return value;
  });
}

const eventTitles: Record<string, string> = {
  "fetch.executed": "执行取数", "fetch.cancelled": "取数取消", "local_agent.turn_start": "开始分析",
  "direct.turn_start": "开始分析", "direct.request_retry": "重新请求", "direct.request_failed": "请求失败",
  "direct.model_reply": "收到回复", "direct.tool_ok": "工具完成", "conflicts.updated": "更新冲突记录",
  "validator": "运行校验", "stage.completed": "阶段结束", "research.execution_stopped": "停止研究",
};

/** 仅展示事件类型和时间。原始事件可能包含用户资料或模型请求内容。 */
function recentSteps(events: unknown[], stage: string) {
  return events.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const { ts, type, stage: key } = item as Record<string, unknown>;
    if (key !== stage || typeof type !== "string" || !Object.hasOwn(eventTitles, type)) return [];
    return [{ label: eventTitles[type], time: typeof ts === "string" ? beijingText(ts) : "" }];
  }).slice(-4);
}

export function ResearchProgress({ run, labels, statuses }: { run: ProgressRun; labels: Record<string, string>; statuses: Record<string, string> }) {
  const stages = researchStages(run, Object.keys(labels));
  const [selected, select] = useState<string>();
  const stageInfo = stages.find(s => s.stage === selected);
  const recent = stageInfo ? recentSteps(run.last_events ?? [], stageInfo.stage) : [];
  const attempts = run.stages.find(s => s.stage === selected)?.attempts;
  const current = stages.find(stage => stage.status === "running" || stage.status === "cancelling");
  return <>
    <div className="mb-3 flex flex-wrap items-center gap-2 text-caption text-2">
      <span className="num font-semibold text-1">已完成 {stages.filter(s => s.status === "complete").length} / {stages.length}</span>
      {current && <p role="status" className="text-caption text-1">{current.status === "cancelling" ? "等待停止" : "正在执行"}：{labels[current.stage] ?? current.stage}</p>}
      <span className="ml-auto text-3">点选阶段查看记录</span>
    </div>
    <ResearchPath label="研究阶段索引" steps={stages.map(({ stage, status }) => ({
      scene: scenes[stage] ?? "report", title: labels[stage] ?? stage, detail: statuses[status] ?? status,
      action: { open: selected === stage, onClick: () => select(selected === stage ? undefined : stage) },
      state: status === "running" ? "active" : status === "complete" ? "done" : status === "pending" ? "pending" : "warn",
    }))} />
    {stageInfo && <section className="rp-record" aria-label="阶段记录">
      <header><strong>{labels[stageInfo.stage] ?? stageInfo.stage}</strong>
        <span>{statuses[stageInfo.status] ?? stageInfo.status}</span>
        {attempts != null && attempts > 0 && <span>尝试 {attempts} 次</span>}
        <button type="button" onClick={() => select(undefined)}>收起</button>
      </header>
      {recent.length ? <ol aria-label="近期事件">{recent.map(({label, time}, i) =>
        <li key={i}>{label}{time && <time className="num">{time}</time>}</li>)}</ol>
        : <p>{stageInfo.status === "pending" ? "尚未开始" : "近期无此阶段的事件"}</p>}
    </section>}
  </>;
}
