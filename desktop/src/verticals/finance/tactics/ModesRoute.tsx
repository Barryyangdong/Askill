/**
 * 「模式」一级的两个页面：我的模式 /modes、战法库 /modes/tactics。回测报告是单独的工作台地址（/modes/report/:runId、/modes/mode-report/:runId）。
 * /modes 带着 2026-12-04 以前的参数（view= / pattern= / run= …）时先落到新地址，规则在 lib/modeRoutes.ts。
 */
import { Link, Navigate, useLocation } from "react-router-dom";

import { legacyModesUrl } from "@/lib/modeRoutes";
import { PageHeader } from "@/components/ui/PageHeader";
import { ModesTab } from "./ModesTab";
import { TacticsTab } from "./TacticsTab";

export function ModesRoute() {
  const { search, hash, state } = useLocation();
  const moved = legacyModesUrl(search, hash);
  if (moved) return <Navigate replace state={state} to={moved} />;
  return (
    <div>
      <PageHeader title="我的模式" description="模式是按战法分配资金、模拟交易的账户。复制示例即可开始。" actions={<Link className="text-caption text-2 hover:underline" to="/modes/tactics">战法库 ↗</Link>} />
      <ModesTab />
    </div>
  );
}

export function TacticsRoute() {
  return (
    <div>
      <PageHeader title="战法库" description="战法规定选哪些股票、何时买卖。可从预设开始回测。" />
      <TacticsTab />
      <p className="mt-4 border-t border-line pt-3 text-caption text-3">
        规则写不出来？<Link className="text-2 underline underline-offset-2 hover:text-1" to="/backtest">去 AI 回测问</Link>
      </p>
    </div>
  );
}
