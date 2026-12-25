import type { RunListItem, ResearchStatus } from "../lib/backend";
import { Loader2, Trash2 } from "lucide-react";
import { beijingText } from "../../../core/lib/beijingTime.ts";

export const STATUS: Record<string, string> = {
  complete: "完成", failed: "失败", incomplete: "资料不完整", unvalidated: "未通过校验", stale: "资料过期",
  running: "进行中", cancelled: "已取消", cancelling: "正在取消", finalizing: "归档收尾中", pending: "待跑",
};

/** 一份研究叫什么：哪只票、几点开始的。运行编号是给查问题用的，收在悬停提示里 */
export function researchTitle(run: Pick<RunListItem, "name" | "symbol" | "started_at"> | null): string {
  const who = run?.name && run.symbol ? `${run.name}（${run.symbol}）` : run?.name ?? run?.symbol ?? "";
  return [who, beijingText(run?.started_at, "datetime")].filter(Boolean).join(" ");
}

export function ResearchRunItem({ run, onOpen, onDelete, deleting }: {
  run: RunListItem; onOpen: (id: string) => void;
  onDelete?: (id: string) => void; deleting?: boolean;
}) {
  const date = run.started_at ? new Date(run.started_at) : null;
  const validDate = date && Number.isFinite(date.getTime());
  // 🔴 删除许可要**正向确认**:status 必须落在已知终态集合里才给删除按钮。
  // 进行中(running/cancelling/finalizing/pending)、或 status 为 null/未知态都禁删——
  // "无法确认记录已结束"就不让删(后端 deleteRun 另有 manifest/control 双防线兜底)。
  const TERMINAL = new Set(["complete", "failed", "incomplete", "unvalidated", "stale", "cancelled"]);
  const deletable = TERMINAL.has(run.status ?? "");
  return (
    <div className="group relative flex w-full items-center hover:bg-layer/60">
      <button type="button" onClick={() => onOpen(run.run_id)} title={`运行标识：${run.run_id}`}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2.5 pr-9 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        <span className="text-body font-medium text-1">{run.name ?? "个股"}</span>
        <span className="font-mono text-caption text-3">{run.symbol ?? "—"}</span>
        <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">{STATUS[run.status ?? ""] ?? "状态未知"}</span>
        <span className="num w-full text-caption text-3 sm:ml-auto sm:w-auto">
          {validDate ? <>开始 <time dateTime={run.started_at!} title={run.started_at!}>{beijingText(date)}</time></> : "时间未记录"}
        </span>
      </button>
      {onDelete && (
        <button type="button" onClick={() => onDelete(run.run_id)}
          disabled={!deletable || deleting}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-3 opacity-0 transition group-hover:opacity-100 hover:text-error disabled:cursor-not-allowed disabled:opacity-30 focus-visible:opacity-100"
          title={deletable ? "删除这次研究归档" : "该研究未确认结束，不能删"} aria-label="删除">
          {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />}
        </button>
      )}
    </div>
  );
}

/**
 * 研究没做完时说清三件事：为什么、接下来怎么办、已经查到的还在不在。
 * 没分出原因的（服务重启、产物没过核对）也要说，不能只剩一个「失败」。
 */
export function ResearchFailureNotice({ failure }: { failure?: ResearchStatus["failure"] }) {
  return <div role="status" className="mt-3 text-body alert-warn">
    <p className="font-medium text-1">{failure?.message ?? "这次研究中途停了，没有写出报告。"}</p>
    <p className="mt-1 text-2">{failure?.action ?? "可以重新发起研究。"}</p>
    <p className="mt-1 text-caption text-3">已落盘资料保留在本次运行中；重新发起会建立新运行，不是从断点续跑。</p>
    {failure && <a href="/settings" className="mt-2 inline-block text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">检查 AI 接入设置</a>}
  </div>;
}
