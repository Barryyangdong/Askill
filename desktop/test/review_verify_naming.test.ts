// 复盘里的「明日验证」：页面和命令面板里都叫这一个名字。
// 原来命令面板里叫「次日验证」，页面里叫「明日验证」，看着像两个功能。
import assert from "node:assert/strict";
import test from "node:test";
import { pageItems } from "../src/verticals/finance/lib/commandItems.ts";
import { panelMeta } from "../src/verticals/finance/review/panelRegistry.ts";

test("明日验证在命令面板里也叫这个名字，旧叫法照样搜得到", () => {
  const item = pageItems().find((p) => p.to === "/shortline/verify")!;
  assert.equal(item.label, "明日验证");
  assert.ok(item.keywords?.includes("次日验证"), "旧叫法留在搜索词里，搜得到");
});

// 对账那一块在信息流里叫「昨天写的验证」；总览格子、大屏和「自定义面板」名单读的是面板注册表里的标题，
// 原来那里叫「昨日条件验证」，同一块两个名字。
test("对账那一块在面板注册表里也叫「昨天写的验证」", () => {
  assert.equal(panelMeta("checks")?.title, "昨天写的验证");
});
