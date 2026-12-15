import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";

import { textOf, withRenderer } from "./helpers/render.ts";

const UI = "/src/verticals/finance/components/ui";

test("工具栏按钮：读屏名字就是 label；只有图标时页面上没有字，带文字时文字跟在图标后面；开关状态写成 aria-pressed", async () => {
  await withRenderer(async (r) => {
    const { IconButton } = await r.load(`${UI}/IconButton.tsx`);
    const icon = createElement("svg", null);
    const bare = r.html(IconButton, { label: "刷新", icon });
    assert.match(bare, /<button type="button" aria-label="刷新"/);
    assert.equal(textOf(bare), "", "只有图标时不常驻文字（名字在悬停提示和读屏里）");
    const labelled = r.html(IconButton, { label: "回放", icon, pressed: true, children: "回放" });
    assert.equal(textOf(labelled), "回放");
    assert.match(labelled, /aria-pressed="true"/);
  });
});

test("工具栏：给了名字才声明成 toolbar；ⓘ 说明没打开时只在隐藏描述里，浮层里的长文不在页面上", async () => {
  await withRenderer(async (r) => {
    const { Toolbar, ToolbarGroup } = await r.load(`${UI}/Toolbar.tsx`);
    assert.match(r.html(Toolbar, { label: "盯盘工具", children: "x" }), /role="toolbar" aria-label="盯盘工具"/);
    assert.doesNotMatch(r.html(ToolbarGroup, { children: "x" }), /role=/);
    const { InfoButton } = await r.load(`${UI}/InfoButton.tsx`);
    const closed = r.html(InfoButton, { label: "口径", described: true, detail: "整段计算口径", children: "按收盘池统计" });
    assert.match(closed, /aria-label="口径"[^>]*aria-describedby="[^"]+"/);
    assert.match(closed, /hidden="">按收盘池统计<\/span>/);
    assert.ok(!closed.includes("整段计算口径"), "没打开时长文不在页面上");
  });
});
