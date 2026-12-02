import type { LocalAgentStatus } from "@/lib/backend";
import { PRODUCT_NAME } from "@/lib/brand";

type CodeBuddyStatus = Pick<LocalAgentStatus, "status" | "cli_kind" | "login_scope">;

/**
 * 再去桌面版登录一次也接不上的两种情况：
 * 桌面版登录了但内置命令行对外没有授权（desktop_only）；或真实测试被拒、用的正是桌面版内置命令行。
 * 这两种都要换路，不能再让人「登录后再点一次」。
 */
export function needsStandaloneCodeBuddy(status: CodeBuddyStatus | undefined, authRejected = false): boolean {
  if (!status) return false;
  if (status.login_scope === "desktop_only") return true;
  return status.cli_kind === "bundled" && (authRejected || status.status === "not_authenticated");
}

/** 三条走得通的路。授权只由使用者本人在官方界面完成，这里只指路。 */
export function CodeBuddyStandaloneHelp({ status }: { status: CodeBuddyStatus | undefined }) {
  return (
    <div data-codebuddy-help="standalone">
      <p>
        {status?.login_scope === "desktop_only"
          ? "WorkBuddy 桌面版已登录，但内置命令行对外没有授权，在这里重试接不上。换一条路："
          : "WorkBuddy 内置命令行没有拿到授权，在这里重试接不上。换一条路："}
      </p>
      <ol className="mt-1 list-decimal space-y-1 pl-5">
        <li>点下面的「一键授权接入」，或在 WorkBuddy 里说「启动{PRODUCT_NAME}」：接入流程会装好官方独立命令行并打开官方授权页，扫码确认即可。</li>
        <li>
          自己装官方独立 CodeBuddy 命令行（<span className="font-mono">npm install -g @tencent-ai/codebuddy-code</span>），
          在终端运行 <span className="font-mono">codebuddy</span> 登录，再到「接入 AI」的 WorkBuddy 卡片填它的位置。
        </li>
        <li>改用模型 API，在「接入 AI」填自己的 key。</li>
      </ol>
      <p className="mt-1 text-muted-foreground">授权只在官方界面由你本人完成，这里不读也不存登录文件。</p>
    </div>
  );
}

/** 「接入 AI」页 WorkBuddy 卡片下的说明：按检测结果只说下一步怎么走。 */
export function CodeBuddyHelp({ status }: { status: CodeBuddyStatus | undefined }) {
  if (needsStandaloneCodeBuddy(status)) return <CodeBuddyStandaloneHelp status={status} />;
  if (status?.status === "not_authenticated") {
    return <>已检测到 CodeBuddy，但没有可用登录态：WorkBuddy 用户请打开应用完成登录；独立 CLI 用户请运行 <span className="font-mono">codebuddy</span> 登录。</>;
  }
  if (status?.status === "not_installed") {
    return <>尚未检测到 WorkBuddy 或 CodeBuddy Code：安装并登录 WorkBuddy 桌面版即可；也可运行 <span className="font-mono">npm install -g @tencent-ai/codebuddy-code</span> 安装腾讯官方 CLI。</>;
  }
  if (status?.status === "probe_failed") {
    return <>已检测到 WorkBuddy / CodeBuddy，但当前版本无法建立受限连接：请先更新 WorkBuddy 或官方 CLI。</>;
  }
  return <>正在检测本机 CodeBuddy 状态…</>;
}

/** 订阅卡片右上角的小标。 */
export function agentBadge(status: Pick<LocalAgentStatus, "status" | "login_scope"> | undefined, failed = false): string {
  if (status?.status === "ready") return "已检测";
  if (status?.login_scope === "desktop_only") return "未授权";
  if (status?.status === "not_authenticated") return "未登录";
  if (status?.status === "not_installed") return "未安装";
  return status?.status === "probe_failed" || failed ? "检测失败" : "检测中";
}
