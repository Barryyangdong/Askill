import type { BackgroundJob, RunListItem } from "./backend";
import { currentCode } from "./marketSymbol.ts";

// 状态词只说结果；没做完的任务另有一句说明（jobNote / runNote）讲做到哪、还能不能看、接下来怎么办。
// stale 是研究取到的行情不是最新的，不是任务中断。
const statusLabels: Record<string,string> = {
  running: "进行中", cancelling: "正在中止", completed: "已完成", complete: "已完成",
  failed: "失败", cancelled: "已中止", finalizing: "正在收尾", pending: "待开始",
  starting: "正在启动", stale: "行情数据过期", incomplete: "资料不完整", unvalidated: "未通过校验",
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

/**
 * 任务的名字。辩论在任务记录里只有六位代码，回测刚开始时只记了「回测」两个字，直接摆出来看不出是什么任务、哪只票。
 * 这里统一写成「任务种类 · 股票名或题目」，和深度研究那几行一个写法；股票名单还没取到时先写代码。
 */
export function jobTitle(job: Pick<BackgroundJob, "key" | "title">, nameOf?: (code: string) => string | undefined): string {
  const title = job.title.trim();
  const kind = job.key.startsWith("debate:") ? "多空辩论" : job.key.startsWith("guided:backtest:") ? "AI 回测" : "";
  if (!kind || title.startsWith(kind)) return title;
  if (!title || title === "回测") return kind;
  return `${kind} · ${(/^\d{6}$/.test(title) && nameOf?.(title)) || currentCode(title)}`;
}

/**
 * 点开、切换、关掉一个任务时历史记录怎么走。从列表点开要加一条，手机上按返回键才回得到列表（窄屏列表和详情二选一）；
 * 在任务之间切换只替换；关掉时，从列表点开的退回去，直接打开的链接就地去掉任务号。
 */
export function taskHistory(selected: string, next: string, fromList: boolean) {
  return next ? { back: false, replace: !!selected, fromList: selected ? fromList : true } : { back: fromList, replace: true, fromList: false };
}

const RUN_ACTIVE = ["starting", "running", "cancelling", "pending", "finalizing"];

/** 辩论、回测没做完时的一句话；做完的、还在跑的、自己中止的不写。 */
export function jobNote(job: BackgroundJob): string | null {
  if (job.status === "failed") return job.key.startsWith("guided:backtest:") ? "没做成。可以回到 AI 回测重新发起。" : "没做成。可以重新发起。";
  if (job.status !== "completed") return null;
  if (job.outcome === "needs_input") return "回测还缺参数，回到原对话补上就能继续。";
  if (job.outcome === "partial") return "有阶段没做完，已经写出来的内容能看。";
  return null;
}

/** 阶段没做成的原因：认得的几种换成说得清的话，和辩论结果页同一套说法；其余去掉开头的内部代号 */
const STAGE_REASONS: readonly (readonly [RegExp, string])[] = [
  [/证据编号|可核对证据|bad_evidence_reference/, "写出来的内容没按规矩标明出处，程序没让它过"],
  [/bad_output_format|格式/, "写出来的内容不符合规定的格式，程序没让它过"],
  [/超时|timeout/i, "模型那边超时了"],
  [/中断/, "写到一半服务断了一下"],
  [/繁忙|正忙|rate.?limit|\b429\b|busy|capacity/i, "模型那边暂时忙不过来"],
];
export function stageReason(error: string): string {
  return STAGE_REASONS.find(([pattern]) => pattern.test(error))?.[1] ?? error.trim().replace(/^[a-z_]+[:：]\s*/i, "");
}

/** 没做完的阶段连同原因写成一句：「综合判断（写出来的内容没按规矩标明出处，程序没让它过）」；同一个原因只写一次 */
export function unfinishedText(stages: readonly { label: string; status: string; error?: string }[]): string {
  const told = new Set<string>();
  return stages.filter(stage => stage.status !== "done").map(({ label, error }) => {
    const why = error ? stageReason(error).replace(/。$/, "") : "";
    if (!why || told.has(why)) return label;
    told.add(why);
    return `${label}（${why}）`;
  }).join("、");
}

function stageText(run: RunListItem) {
  const { stages_done: done, stages_total: total } = run;
  if (done == null || total == null || !Number.isInteger(done) || !Number.isInteger(total) || total < 1 || done < 0 || done > total) return "";
  return `${total} 个阶段做完 ${done} 个，`;
}

/** 深度研究没跑完整时的一句话。各状态的含义以本机服务的判定为准：资料不完整的报告照常能看，其余三种不展示报告。 */
export function runNote(run: RunListItem): string | null {
  const status = run.status ?? "";
  if (RUN_ACTIVE.includes(status) || status === "complete" || status === "cancelled") return null;
  if (status === "incomplete") return `${stageText(run)}报告能看，没做完的部分在研究里能看到。`;
  if (status === "failed") return `没做成，${stageText(run)}没有可看的报告。可以重新发起。`;
  if (status === "unvalidated") return "跑完了，但报告没通过最后的核对，不展示。可以重新发起。";
  if (status === "stale") return "取到的行情不是最新的，这次的结论不能用。可以重新发起。";
  return "暂时读不到这次研究的状态，稍后刷新看看。";
}

export function taskRows(jobs: BackgroundJob[], runs: RunListItem[], nameOf?: (code: string) => string | undefined) {
  const background = jobs.map(job => ({
    id: job.id, title: jobTitle(job, nameOf), date: job.created_at, label: jobStatusLabel(job), href: null as string | null,
    note: jobNote(job),
    group: ["running", "cancelling"].includes(job.status) ? "active"
      : job.status === "failed" || (job.status === "completed" && job.outcome && ["partial", "needs_input"].includes(job.outcome)) ? "attention"
      : job.status === "completed" ? "done" : "closed",
  }));
  const research = runs.map(run => ({
    id: run.run_id, title: `深度研究 · ${run.name || run.symbol || run.run_id}`, date: run.started_at ?? "",
    label: statusLabels[run.status ?? ""] ?? "状态未知", href: researchResultHref(run.run_id, run.symbol),
    note: runNote(run),
    group: RUN_ACTIVE.includes(run.status ?? "") ? "active"
      : run.status === "complete" ? "done" : run.status === "cancelled" ? "closed" : "attention",
  }));
  return [...background, ...research].sort((a,b) =>
    Number(b.group === "attention") - Number(a.group === "attention") || b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
