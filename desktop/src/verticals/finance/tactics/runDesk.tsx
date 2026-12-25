import { useEffect, useRef, type ReactNode } from "react";
import { pollWhileVisible } from "@/lib/pollLoop";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { tacticsApi, type RunOwner, type RunSummary, type TacticsView } from "@/lib/tactics";
import { When } from "./When";
import { reportOrigin } from "./reportModel";
import { clock, useElapsed } from "./runClock";
import "./runDesk.css";

export type Running = TacticsView["running"][number];
export const sameVersion = (a: RunOwner, b: RunOwner) =>
  a.kind === b.kind && a.id === b.id && a.version === b.version;

/** 工作区可能有未保存的模式。完整报告另开标签，只带当前模式与位置。 */
function useReportTarget() {
  const { pathname, search } = useLocation();
  const newTab = pathname === "/modes" || pathname === "/modes/";
  const origin = newTab ? reportOrigin(search).toString() : "";
  const href = (id: string) => "/modes/report/" + encodeURIComponent(id) + (origin ? "?" + origin : "");
  return { newTab, href };
}

export function useOpenReport(): (id: string) => void {
  const navigate = useNavigate();
  const { newTab, href } = useReportTarget();
  return id => {
    const to = href(id);
    if (newTab) window.open(to, "_blank", "noopener,noreferrer");
    else navigate(to);
  };
}

export function ReportLink({ id, children, className }: {
  id: string; children: ReactNode; className?: string;
}) {
  const { newTab, href } = useReportTarget();
  return <Link className={className} to={href(id)} target={newTab ? "_blank" : undefined}
    rel={newTab ? "noopener noreferrer" : undefined}>{children}</Link>;
}

/** 每个已提交的编号只有一个观察者。切换战法保留观察，不请求样本、历史明细，也不自动重提。 */
export function RunObserver({ job, finish, network }: {
  job: Running; finish: (runs: RunSummary[]) => void; network: (retrying: boolean) => void;
}) {
  const events = useRef({ finish, network });
  events.current = { finish, network };
  const { run_id, owner } = job;
  const kind = owner.kind, id = owner.id;
  useEffect(() => {
    const target = kind === "preset" ? { preset: id } : { tactic_id: id };
    let lost = false;
    return pollWhileVisible(async signal => {
      const { runs } = await tacticsApi.runs(target, signal);
      if (signal.aborted) return null;
      if (lost) events.current.network(lost = false);
      if (runs.find(r => r.run_id === run_id)?.status === "running") return 2000;
      events.current.finish(runs);
      return null;
    }, 2000, { firstMs: 1000, onFail: () => { if (!lost) events.current.network(lost = true); } });
  }, [run_id, kind, id]);
  return null;
}

/** 回测进度。job 是已经开跑的那次；没有 job 就是刚提交、还在等名额，since 是点下去的时刻 */
export function Progress({ job, retrying, since }: {job?: Running; retrying?: boolean; since?: number}) {
  const elapsed = useElapsed(job ? Date.parse(job.started_at) : since);
  const queued = !job && elapsed !== null && elapsed >= 2;
  return <section className="td-pending panel" aria-label="回测进度">
    <div className="td-live" role="status"><i aria-hidden="true" />
      <strong>{!job ? queued ? "正在排队" : "正在提交回测" : retrying ? "正在重新连接" : "正在回测"}</strong>
      {job && <span className="text-3"><When iso={job.started_at} zone /> 开始</span>}
    </div>
    {elapsed !== null && <time className="num" aria-label={job ? "已用时间" : "已等时间"}>{clock(elapsed)}</time>}
    <div className="td-progress" aria-hidden="true" />
    <p>{retrying ? "暂时没读到进度。恢复连接后自动核对这次回测，无需重新提交。" : job
      ? "后台按交易日模拟买卖和仓位。完成后在这里展示结果，可先查看其他战法。"
      : queued ? "前面有回测在跑，轮到就开始，不用再点（最长约半分钟）。"
      : "正在核对规则和可用计算资源，请勿重复提交。"}</p>
  </section>;
}
