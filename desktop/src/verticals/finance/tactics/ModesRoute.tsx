/** 所有战法入口落在同一工作区。旧地址仅作兼容，不再挂载另一套工作台。 */
import { Navigate, useLocation } from "react-router-dom";
import { legacyModesUrl } from "@/lib/modeRoutes";
import { ModesTab } from "./ModesTab";

export function ModesRoute() {
  const { search, hash, state } = useLocation();
  const moved = legacyModesUrl(search, hash);
  if (moved) return <Navigate replace state={state} to={moved} />;
  return <ModesTab />;
}

export function TacticsRoute() {
  const { search, hash, state } = useLocation();
  return <Navigate replace state={state} to={legacyModesUrl(search, hash, true) ?? "/modes"} />;
}
