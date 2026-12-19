import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { tacticsApi, type RunOwner, type RunSummary, type TacticsView } from "@/lib/tactics";
import { When } from "./When";
import { reportOrigin } from "./reportModel";
import "./runDesk.css";

export type Running = TacticsView["running"][number];
export type ResultTarget = { id: string; owner: RunOwner; samples?: boolean };
export const sameVersion = (a: RunOwner, b: RunOwner) =>
  a.kind === b.kind && a.id === b.id && a.version === b.version;

type OpenOptions = { version?: number | null; samples?: boolean; started?: boolean };
type Open = (id: string, options?: OpenOptions) => void;
export const RunDesk = createContext<{
  focus: ResultTarget | null; collapsed?: boolean; live?: Running; opening: boolean; open: Open; rules: () => void;
  retrying: boolean;
} | null>(null);

/** 工作区可能有未保存的模式。完整报告另开标签，只带当前模式与位置。 */
function useReportTarget() {
  const { pathname, search } = useLocation();
  const newTab = pathname === "/modes" || pathname === "/modes/";
  const origin = newTab ? reportOrigin(search).toString() : "";
  const href = (id: string, samples?: boolean) => "/modes/report/" + encodeURIComponent(id)
    + (origin ? "?" + origin : "") + (samples ? "#tactic-samples" : "");
  return { newTab, href };
}

export function useOpenReport(): Open {
  const desk = useContext(RunDesk);
  const navigate = useNavigate();
  const { newTab, href } = useReportTarget();
  return desk?.open ?? ((id, options) => {
    const to = href(id, options?.samples);
    if (newTab) window.open(to, "_blank", "noopener,noreferrer");
    else navigate(to);
  });
}

export function ReportLink({ id, version, samples, children, className }: {
  id: string; version?: number | null; samples?: boolean; children: ReactNode; className?: string;
}) {
  const desk = useContext(RunDesk);
  const { newTab, href } = useReportTarget();
  if (desk) return <button type="button" className={className} onClick={() => desk.open(id, { version, samples })}>{children}</button>;
  return <Link className={className} to={href(id, samples)} target={newTab ? "_blank" : undefined}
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
    const ctl = new AbortController();
    const target = kind === "preset" ? { preset: id } : { tactic_id: id };
    let timer: ReturnType<typeof setTimeout>, misses = 0;
    const poll = async () => {
      try {
        const { runs } = await tacticsApi.runs(target, ctl.signal);
        if (ctl.signal.aborted) return;
        if (misses) events.current.network(false);
        misses = 0;
        if (runs.find(r => r.run_id === run_id)?.status !== "running") {
          events.current.finish(runs);
          return;
        }
      } catch {
        if (ctl.signal.aborted) return;
        if (!misses++) events.current.network(true);
      }
      timer = setTimeout(poll, Math.max(document.hidden ? 10000 : 2000, Math.min(20000, 1500 * 2 ** misses)));
    };
    timer = setTimeout(poll, 1000);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [run_id, kind, id]);
  return null;
}

export function Progress({ job, retrying }: {job?: Running; retrying?: boolean}) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!job) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job]);
  const elapsed = job ? Math.max(0, Math.floor((now - Date.parse(job.started_at)) / 1000)) : 0;
  return <section className="td-pending panel" aria-label="回测进度">
    <div className="td-live" role="status"><i aria-hidden="true" />
      <strong>{!job ? "正在提交回测" : retrying ? "正在重新连接" : "正在回测"}</strong>
      {job && <span className="text-3"><When iso={job.started_at} zone /> 开始</span>}
    </div>
    {job && Number.isFinite(elapsed) && <time className="num" aria-label="已用时间">
      {String(Math.floor(elapsed/60)).padStart(2, "0")}:{String(elapsed%60).padStart(2,"0")}
    </time>}
    <div className="td-progress" aria-hidden="true" />
    <p>{retrying ? "暂时没读到进度。恢复连接后自动核对这次回测，无需重新提交。" : job
      ? "后台按交易日模拟买卖和仓位。完成后在这里展示结果，可先查看其他战法。"
      : "正在核对规则和可用计算资源，请勿重复提交。"}</p>
  </section>;
}
