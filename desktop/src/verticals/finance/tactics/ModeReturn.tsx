import { createContext, useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { tacticsViewQuery } from "./tacticsViewQuery";
import { Link, useLocation } from "react-router-dom";
import type { ModeView, RunOwner, RunSettings, TodayTarget } from "@/lib/tactics";
import { simulationHref } from "./studio";
import { reportOrigin, tacticDetailHref } from "./reportModel";

export const SourceMode = createContext<ModeView | undefined>(undefined);

export function modeHome(mode?: ModeView, rules = false) {
  return mode ? "/modes/advanced?m=" + encodeURIComponent(mode.id) + (rules ? "&pane=rules" : "") : "/modes/advanced";
}

/** 只在独立报告显示路径。嵌入式报告沿用抽屉或当前工作区的关闭操作。 */
export function ReportTrail(props: { kind: "mode"; modeId?: string } | { kind: "tactic"; owner?: RunOwner }) {
  const { search } = useLocation();
  const mode = props.kind === "mode";
  const origin = reportOrigin(search, mode ? props.modeId : undefined);
  const sourceRun = new URLSearchParams(search).get("sourceRun");
  const links = [{ label: origin.get("workspace") === "tactics" ? "战法库" : "高级", to: "/modes/advanced" + (origin.size ? "?" + origin : "") }];
  if (!mode) {
    // 仅接受服务端生成的模式回测编号，永远不将来源参数当作跳转地址。
    if (origin.has("m") && sourceRun && /^\d{8}-\d{6}-[a-f0-9]{6}$/.test(sourceRun)) {
      links.push({ label: "模式报告", to: "/modes/mode-report/" + sourceRun });
    }
    if (props.owner) links.push({ label: "战法详情", to: tacticDetailHref(props.owner, origin) });
  }
  return <nav aria-label="报告位置" className="flex flex-wrap items-center gap-x-2 text-caption">
    {links.map(({ label, to }) => <span key={label} className="inline-flex items-center gap-2">
      <Link to={to} className="inline-flex min-h-8 items-center text-2 hover:text-accent">{label}</Link>
      <span aria-hidden="true" className="text-3">/</span>
    </span>)}
    <span aria-current="page" className="font-medium text-1">{mode ? "模式报告" : "战法报告"}</span>
  </nav>;
}

export function ModeReturn({ target, settings }: { target: TodayTarget; settings: RunSettings }) {
  const embedded = useContext(SourceMode);
  const { search } = useLocation();
  const origin = reportOrigin(search, embedded?.id);
  const modeId = origin.get("m");
  // 另开标签后没有工作区上下文，只能按来源编号匹配当前用户的个人模式。
  const { data, isPending } = useQuery({
    ...tacticsViewQuery,
    enabled: !!modeId && !embedded,
    select: view => view.modes?.find(mode => mode.id === modeId),
  });
  const source = embedded ?? data;
  if (modeId && !source && isPending) return <span role="status" className="text-3">正在读取来源模式…</span>;
  const draft = simulationHref(target, settings) + (origin.size ? "&" + origin : "");
  if (!source || source.example) return <Link className="ts-jump" to={draft}>用这条战法新建模式</Link>;
  const exists = source.refs.some(r => "preset" in target
    ? r.kind === "preset" && r.id === target.preset
    : r.kind === "tactic" && r.id === target.tactic_id && r.version === target.version);
  const id = encodeURIComponent(source.id);
  // 报告路径保留来源工作区，直接查看引用模式时只带该模式及原页签、日期。
  const modeOrigin = new URLSearchParams(origin);
  modeOrigin.delete("workspace");
  return <>
    {exists ? <Link className="ts-jump" to={"/modes/advanced?" + modeOrigin}>查看「{source.name}」</Link>
      : <Link className="ts-jump" to={draft + "&addTo=" + id}>加入「{source.name}」</Link>}
    <Link className="text-2" to={draft}>另建模式</Link>
  </>;
}
