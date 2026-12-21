/**
 * 高级 /modes/advanced：战法库、规则编辑器、对比回测、多模式同时记……原来的模式工作台整套收在这里。
 * 旧书签的参数（pattern、fromMode、view……）在这里换成现在的写法；/modes/tactics 落到战法库。
 */
import { Navigate, useLocation } from "react-router-dom";
import { legacyModesUrl } from "@/lib/modeRoutes";
import { ModesTab } from "./ModesTab";

export const ADVANCED = "/modes/advanced";
export const toAdvanced = (url: string): string => url.replace(/^\/modes(?=[?#]|$)/, ADVANCED);

export function AdvancedRoute() {
  const { search, hash, state } = useLocation();
  const moved = legacyModesUrl(search, hash);
  if (moved) return <Navigate replace state={state} to={toAdvanced(moved)} />;
  return <ModesTab />;
}

export function TacticsRoute() {
  const { search, hash, state } = useLocation();
  return <Navigate replace state={state} to={toAdvanced(legacyModesUrl(search, hash, true) ?? "/modes")} />;
}
