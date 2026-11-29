import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NAV_SECTIONS, navPageOf } from "../src/verticals/finance/lib/nav.ts";
import { isWorkspacePath } from "../src/verticals/finance/lib/workspaceRoutes.ts";

const financeAgent = readFileSync(
  new URL("../src/verticals/finance/components/ui/FinanceAiDock.tsx", import.meta.url),
  "utf8",
);
const coreMessages = readFileSync(
  new URL("../src/core/ai/AiMessages.tsx", import.meta.url),
  "utf8",
);

// 2026-11 交互骨架：死代码首页（pages/Home.tsx，没有路由引用）连同首页对话、功能目录一起删除。
// 研究提案不再用 window.confirm，改成对话里的动作卡（写明任务、耗时、额度；执行后原地变进度）。
test("AI 侧栏的研究提案是动作卡，不再弹浏览器确认框；快捷问题按页面给，不放泛泛的问题", () => {
  assert.doesNotMatch(financeAgent, /window\.confirm\(/);
  assert.match(financeAgent, /pending_research/);
  assert.match(financeAgent, /researchAction\(task, runtime\)/);
  assert.match(financeAgent, /label: "预计耗时"/);
  assert.match(financeAgent, /label: "额度"/);
  assert.match(financeAgent, /backend\.confirmChatResearch\(/, "点「执行」才真的启动");
  assert.doesNotMatch(financeAgent, /解释一下这个产品能干什么/);
  assert.doesNotMatch(financeAgent, /agentEnabled|普通对话|Agent 已关闭/);
  assert.match(coreMessages, /export function AiActionCard/);
  assert.match(coreMessages, />执行<\/button>/);
  assert.match(coreMessages, />取消<\/button>/);
  const router = readFileSync(new URL("../src/verticals/finance/router.tsx", import.meta.url), "utf8");
  assert.match(router, /workspaceRoute\("\/"\), element: <Moved to="\/watch"/);
  for (const s of NAV_SECTIONS) for (const p of s.pages) assert.ok(isWorkspacePath(p.to) && navPageOf(p.to), p.to);
});

test("Core 只在有说明时渲染提醒框，长任务使用统一卡片样式", () => {
  assert.match(coreMessages, /msgs\.length === 0 && notice &&/);
  assert.match(coreMessages, /suggestionStyle === "tasks" \? "grid gap-2 sm:grid-cols-2"/);
  assert.match(coreMessages, /highlighted \? "border-warning\/30 bg-warning\/\[0\.035\]"/);
  assert.match(coreMessages, /const v = value \?\? ref\.current\?\.value \?\? ""/);
  assert.match(coreMessages, /onValueChange\?\.\(""\)/);
});
