/**
 * 模式的地址：
 * - /modes：首屏；/modes?m=<id>：模式页（今天 / 战绩 / 规矩，?tab=record|rules，?date= 看哪天记下的计划）；
 * - /modes/new：三步定我的模式（?a=<打法>、?id=<模式> 改规矩）；
 * - /modes/advanced：高级（tactics/ModesRoute.tsx，原来的工作台）。
 * 旧地址（带 tactic / preset / lib / new / simulate / pane / workspace 这些参数的书签、旧提醒、报告里的返回链接）一律跳到高级，参数原样带过去；
 * 旧的盘中版编号 wujiang-intraday 改到 intraday。
 */
import { Navigate, useLocation } from "react-router-dom";
import { INTRADAY_ID, LEGACY_INTRADAY_ID } from "@/lib/intradayMode";
import { ModesHome } from "./ModesHome";
import { ModePage } from "./ModePage";

export const ADVANCED = "/modes/advanced";
/** 新页面自己认的参数；带了别的就是旧地址，去高级 */
const OWN = new Set(["m", "tab", "date"]);

export function modesTarget(search: string, hash = ""): string | null {
  const q = new URLSearchParams(search);
  if ([...q.keys()].some((k) => !OWN.has(k))) return ADVANCED + "?" + q + hash;
  if (q.get("m") === LEGACY_INTRADAY_ID) { q.set("m", INTRADAY_ID); return "/modes?" + q + hash; }
  return null;
}

export function ModesRoute() {
  const { search, hash, state } = useLocation();
  const moved = modesTarget(search, hash);
  if (moved) return <Navigate replace state={state} to={moved} />;
  const m = new URLSearchParams(search).get("m");
  return m ? <ModePage key={m} id={m} /> : <ModesHome />;
}
