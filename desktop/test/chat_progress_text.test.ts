// 等回答时那一行进度：只说后端报上来的事实（在查什么、查完几项），用人话。
import assert from "node:assert/strict";
import test from "node:test";
import { chatProgressText } from "../src/verticals/finance/lib/chatSources.ts";

test("等待时那一行进度说人话：在查什么、查完几项，不出现「受控工具」这类行话", () => {
  assert.equal(chatProgressText({ phase: "waiting", completed: 0 }), "AI 正在想先查什么");
  assert.equal(chatProgressText({ phase: "tool", completed: 0, tool: "market_lookup" }), "正在查盘面读数");
  assert.equal(chatProgressText({ phase: "tool", completed: 2, tool: "search_web" }), "正在联网搜索 · 已查完 2 项");
  assert.equal(chatProgressText({ phase: "tool", completed: 1 }), "正在查数据 · 已查完 1 项", "旧服务不带工具名");
  assert.equal(chatProgressText({ phase: "tool", completed: 0, tool: "something_new" }), "正在查数据");
  assert.equal(chatProgressText({ phase: "waiting", completed: 3 }), "已查完 3 项，AI 正在看结果");
  assert.equal(chatProgressText({ phase: "complete", completed: 3 }), "正在整理回答");
  for (const s of [{ phase: "tool", completed: 0, tool: "fetch_endpoint" }, { phase: "waiting", completed: 1 }]) assert.doesNotMatch(chatProgressText(s), /受控|工具已返回|模型回复/);
});
