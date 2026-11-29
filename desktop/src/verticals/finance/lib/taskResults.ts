import type { BackgroundJob, RunListItem } from "./backend";

const statusLabels: Record<string,string> = {
  running: "进行中", cancelling: "正在中止", completed: "已完成", complete: "已完成",
  failed: "未完成", cancelled: "已中止", finalizing: "正在归档", pending: "待开始",
  starting: "正在启动", stale: "已中断", incomplete: "资料不完整", unvalidated: "未通过校验",
};

export function jobStatusLabel(job: BackgroundJob) {
  if (job.status === "completed") {
    if (job.outcome === "needs_input") return "等待补充参数";
    if (job.outcome === "partial") return "部分完成";
  }
  return statusLabels[job.status] ?? "状态未知";
}

export function researchResultHref(id: string, symbol?: string | null) {
  const params = new URLSearchParams({ tab: "research", run: id });
  if (symbol) params.set("symbol", symbol);
  return "/research?" + params;
}

export function taskRows(jobs: BackgroundJob[], runs: RunListItem[]) {
  const background = jobs.map(job => ({
    id: job.id, title: job.title, date: job.created_at, label: jobStatusLabel(job), href: null as string | null,
    group: ["running", "cancelling"].includes(job.status) ? "active"
      : job.status === "failed" || (job.status === "completed" && job.outcome && ["partial", "needs_input"].includes(job.outcome)) ? "attention"
      : job.status === "completed" ? "done" : "closed",
  }));
  const research = runs.map(run => ({
    id: run.run_id, title: `深度研究 · ${run.name || run.symbol || run.run_id}`, date: run.started_at ?? "",
    label: statusLabels[run.status ?? ""] ?? "状态未知", href: researchResultHref(run.run_id, run.symbol),
    group: ["starting", "running", "cancelling", "pending", "finalizing"].includes(run.status ?? "") ? "active"
      : run.status === "complete" ? "done" : run.status === "cancelled" ? "closed" : "attention",
  }));
  return [...background, ...research].sort((a,b) =>
    Number(b.group === "attention") - Number(a.group === "attention") || b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
