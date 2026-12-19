import { createContext, useContext } from "react";
import { Link } from "react-router-dom";
import type { ModeView, RunSettings, TodayTarget } from "@/lib/tactics";
import { simulationHref } from "./studio";

export const SourceMode = createContext<ModeView | undefined>(undefined);

export function modeHome(mode?: ModeView, rules = false) {
  return mode ? "/modes?m=" + encodeURIComponent(mode.id) + (rules ? "&pane=rules" : "") : "/modes";
}

export function ModeReturn({ target, settings }: { target: TodayTarget; settings: RunSettings }) {
  const source = useContext(SourceMode);
  const draft = simulationHref(target,settings);
  if (!source || source.example) return <Link className="ts-jump" to={draft}>用这条战法新建模式 →</Link>;
  const exists = source.refs.some(r => "preset" in target
    ? r.kind === "preset" && r.id === target.preset
    : r.kind === "tactic" && r.id === target.tactic_id && r.version === target.version);
  const id = encodeURIComponent(source.id);
  return <>
    {exists ? <Link className="ts-jump" to={modeHome(source,true)}>已在「{source.name}」中 · 返回</Link>
      : <Link className="ts-jump" to={draft+"&addTo="+id+"&m="+id+"&pane=rules"}>加入「{source.name}」→</Link>}
    <Link className="text-2" to={draft}>另建模式</Link>
  </>;
}
