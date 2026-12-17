import type { ResearchTool, ToolSource } from "./researchTools";

// 本机没有会员、扣次或使用统计。
export function recordTool(_tool: ResearchTool, _source: ToolSource) {}
export function useToolAccess() {
  return {guest: false, hint: (_kind: "chat" | "research" | "debate" | "review") => "",
    login: (_name: string, _target?: string, _example?: boolean) => {}, note: "打开工具不会启动任务"};
}
