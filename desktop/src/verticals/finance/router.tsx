import { workspaceRoute } from "@/lib/workspaceRoutes";
import { createBrowserRouter, Navigate, useLocation, useParams } from "react-router-dom";
import { RouteErrorPage } from "../../core/components/RouteErrorPage";
import { Layout } from "@/components/layout/Layout";
import { movedUrl } from "@/lib/nav";
import { candidatesUrl } from "@/lib/modeRoutes";

/** 搬了家的旧地址（收藏的书签、旧提醒里的链接）：带着原来的查询参数跳到新页面 */
function Moved({ to, tab, set }: { to: string; tab?: string; set?: Record<string, string> }) {
  const { search, hash, state } = useLocation();
  return <Navigate replace state={state} to={movedUrl(to, search, hash, tab, set)} />;
}

function CandidatesMoved() {
  const { search, hash } = useLocation();
  return <Navigate replace to={candidatesUrl(search, hash)} />;
}

/** 个股页 /s/:symbol：就是 /workbench 带上代码（/workbench、/research、/debate 是同一个个股页的不同栏目） */
function StockAlias() {
  const { symbol = "" } = useParams();
  // useParams 给的已经是解码后的值；再 decodeURIComponent 一次，带 % 的地址会抛 URIError 进错误页
  return <Moved to="/workbench" set={{ symbol }} />;
}

export const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <RouteErrorPage />,
    hydrateFallbackElement: <p role="status" className="p-6 text-sm text-muted-foreground">正在打开研究工作台…</p>,
    children: [
      { path: workspaceRoute("/"), element: <Moved to="/watch" /> },
      { path: workspaceRoute("/tasks"), lazy: async () => ({ Component: (await import("@/pages/Tasks")).Tasks }) },
      { path: workspaceRoute("/companion"), lazy: async () => ({ Component: (await import("@/pages/Companion")).Companion }) },
      { path: workspaceRoute("/distillation"), lazy: async () => ({ Component: (await import("@/pages/Distillation")).Distillation }) },
      { path: workspaceRoute("/player-analysis"), lazy: async () => ({ Component: (await import("@/pages/PlayerAnalysis")).PlayerAnalysis }) },
      // 模式：首屏和模式页（?m=），三步定我的模式，高级（原来的工作台）；带旧参数的地址由 /modes 转到高级
      { path: workspaceRoute("/modes"), lazy: async () => ({ Component: (await import("@/modes/routes")).ModesRoute }) },
      { path: workspaceRoute("/modes/new"), lazy: async () => ({ Component: (await import("@/modes/ModeWizard")).ModeWizard }) },
      { path: workspaceRoute("/modes/advanced"), lazy: async () => ({ Component: (await import("@/tactics/ModesRoute")).AdvancedRoute }) },
      { path: workspaceRoute("/modes/tactics"), lazy: async () => ({ Component: (await import("@/tactics/ModesRoute")).TacticsRoute }) },
      // 回测报告：一次回测一页，runId 是服务端给的。登记成工作台地址，从报告点进个股页再「返回」才回得到报告
      // 缺少报告编号时直接打开高级
      { path: workspaceRoute("/modes/report"), element: <Moved to="/modes/advanced" /> },
      { path: workspaceRoute("/modes/report/:runId"), lazy: async () => ({ Component: (await import("@/tactics/ReportPage")).TacticReportPage }) },
      { path: workspaceRoute("/modes/mode-report"), element: <Moved to="/modes/advanced" /> },
      { path: workspaceRoute("/modes/mode-report/:runId"), lazy: async () => ({ Component: (await import("@/tactics/ModeReportPage")).ModeReportPage }) },
      { path: workspaceRoute("/workbench"), lazy: async () => ({ Component: (await import("@/pages/Workbench")).Workbench }) },
      // 提醒：收到的（原收件箱）+ 我设的（原观察条件）
      { path: workspaceRoute("/observations"), lazy: async () => ({ Component: (await import("@/pages/Reminders")).Reminders }) },
      { path: workspaceRoute("/watch"), lazy: async () => ({ Component: (await import("@/pages/Watch")).Watch }) },
      { path: workspaceRoute("/watch/personal"), lazy: async () => ({ Component: (await import("@/pages/PersonalWatch")).PersonalWatch }) },
      // 竞价与盘中（盯盘回看）：和盯盘同一个组件，地址写死(不用 :tab)，侧栏高亮盯盘
      { path: workspaceRoute("/watch/intraday"), lazy: async () => ({ Component: (await import("@/pages/Watch")).Watch }) },
      // 今日看板：盯盘页的全屏看板（盯盘页吸顶条「沉浸式 F」进入）
      { path: workspaceRoute("/watch/immersive"), lazy: async () => ({ Component: (await import("@/immersive/TodayImmersive")).TodayImmersive }) },
      // 市场快照和盘面是同一个组件：旧地址跳到盘面的盘中时态（由顶栏交易日条接管日期和时态）
      { path: workspaceRoute("/watch/market"), element: <Moved to="/shortline" /> },   // 不带 mode：带了会被当成用户选的时态，把全站钉在盘中
      { path: workspaceRoute("/shortline"), lazy: async () => ({ Component: (await import("@/pages/Shortline")).Shortline }) },
      // 沉浸式复盘：全屏看板（盘面页头部「沉浸式 F」进入）；写死的地址排在 :tab 前面
      { path: workspaceRoute("/shortline/immersive"), lazy: async () => ({ Component: (await import("@/immersive/ImmersiveReview")).ImmersiveReview }) },
      // 题材看板：题材页的全屏看板（题材页头部「沉浸式 F」进入）
      { path: workspaceRoute("/shortline/themes/immersive"), lazy: async () => ({ Component: (await import("@/immersive/ThemeImmersive")).ThemeImmersive }) },
      // 历史与统计看板：历史与统计信息流的全屏看板（吸顶条「沉浸式 Shift+F」进入）
      { path: workspaceRoute("/shortline/stats/immersive"), lazy: async () => ({ Component: (await import("@/immersive/StatsImmersive")).StatsImmersive }) },
      // 旧地址 /shortline/market-report（市场解读已删）、/shortline/verify（次日验证并进日报）由盘面页自己落到日报
      { path: workspaceRoute("/shortline/:tab"), lazy: async () => ({ Component: (await import("@/pages/Shortline")).Shortline }) },
      { path: workspaceRoute("/journal"), lazy: async () => ({ Component: (await import("@/pages/Journal")).Journal }) },
      { path: workspaceRoute("/journal/:tab"), lazy: async () => ({ Component: (await import("@/pages/Journal")).Journal }) },
      { path: workspaceRoute("/daily-review"), element: <Moved to="/shortline" /> },
      { path: workspaceRoute("/intel"), lazy: async () => ({ Component: (await import("@/pages/Intel")).Intel }) },
      { path: workspaceRoute("/intel/:tab"), lazy: async () => ({ Component: (await import("@/pages/Intel")).Intel }) },
      // 产业信号已撤；页面本身只剩跳转到「产业链 · AI 算力」（旧链接带的 /signals/gpu-rent 也落过去）
      { path: workspaceRoute("/signals"), lazy: async () => ({ Component: (await import("@/pages/Signals")).Signals }) },
      { path: workspaceRoute("/signals/:tab"), lazy: async () => ({ Component: (await import("@/pages/Signals")).Signals }) },
      { path: workspaceRoute("/sectors"), lazy: async () => ({ Component: (await import("@/pages/Sectors")).Sectors }) },
      { path: workspaceRoute("/sectors/:key"), lazy: async () => ({ Component: (await import("@/pages/SectorDetail")).SectorDetail }) },
      // 条件筛选已删（战法的选股层都能做）：旧地址（含 ?rule=）打开战法编辑器
      { path: workspaceRoute("/candidates"), element: <CandidatesMoved /> },
      { path: workspaceRoute("/my-stocks"), lazy: async () => ({ Component: (await import("@/pages/MyStocks")).MyStocks }) },
      { path: workspaceRoute("/calendar"), lazy: async () => ({ Component: (await import("@/pages/Calendar")).Calendar }) },
      { path: workspaceRoute("/backtest"), lazy: async () => ({ Component: (await import("@/pages/Backtest")).Backtest }) },
      // /research、/debate 是个股页的「深度研究」「多空辩论」栏目（/debate?job= 是任务中心打开的历史辩论）；地址保留，侧栏高亮「个股」
      { path: workspaceRoute("/research"), lazy: async () => ({ Component: (await import("@/pages/Research")).Research }) },
      { path: workspaceRoute("/debate"), lazy: async () => ({ Component: (await import("@/pages/Debate")).DebatePage }) },
      { path: workspaceRoute("/my-reports"), lazy: async () => ({ Component: (await import("@/pages/MyReports")).MyReports }) },
      { path: workspaceRoute("/notes"), lazy: async () => ({ Component: (await import("@/pages/Notes")).Notes }) },
      // 收件箱并进「提醒」的「收到的」（2026-12-21）
      { path: workspaceRoute("/inbox"), element: <Moved to="/observations" tab="received" /> },
      { path: workspaceRoute("/s"), element: <Moved to="/workbench" /> },
      { path: workspaceRoute("/s/:symbol"), element: <StockAlias /> },
      { path: workspaceRoute("/settings"), lazy: async () => ({ Component: (await import("@/pages/Settings")).Settings }) },
      // 旧地址保留兼容（收藏的书签、旧提醒里的链接）：自选和持仓并成「我的股票」；个股数据页就是个股页。
      { path: workspaceRoute("/stock-data"), element: <Moved to="/workbench" /> },
      { path: workspaceRoute("/watchlist"), element: <Moved to="/my-stocks" tab="watch" /> },
      { path: workspaceRoute("/portfolio"), element: <Moved to="/my-stocks" tab="hold" /> },
    ],
  },
]);
