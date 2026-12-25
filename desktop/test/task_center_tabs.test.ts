// 任务中心的两个页签（/tasks、/notes）：同一个页头、选中的对得上；研究记录页带「防篡改核对」。断言用户看得到的内容。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";

import { textOf, withRenderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const selected = (html: string) => [...html.matchAll(/<button [^>]*role="tab"[^>]*aria-selected="true"[^>]*>([^<]+)/g)].map(m => m[1]);

test("研究记录的标题：和左边分类重复的开头不写，辩论的代码换成股票名，没取到名字先写代码，别的标题不动", async () => {
  await withRenderer(async r => {
    const { noteTitle } = await r.load(`${F}/pages/Notes.tsx`);
    const nameOf = (code: string) => ({ "600001": "示例科技" })[code];
    const show = (kind: string, title: string) => noteTitle({ kind, title }, nameOf);
    assert.equal(show("多空辩论", "多空辩论 · 600001"), "示例科技");
    assert.equal(show("多空辩论", "多空辩论 · 600002"), "600002");
    assert.equal(show("问 AI", "问 AI · 最近三天炸板率为什么一直高"), "最近三天炸板率为什么一直高");
    assert.equal(show("反思审计", "反思 · 多空辩论 · 600001"), "反思 · 多空辩论 · 600001");
    assert.equal(show("资讯", "2026-12-25 午间小结"), "2026-12-25 午间小结");
  });
});

test("任务和研究记录共用任务中心的页头，各自标亮自己的页签；研究记录带防篡改核对", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { Tasks } = await r.load(`${F}/pages/Tasks.tsx`);
    const { Notes } = await r.load(`${F}/pages/Notes.tsx`);
    const page = (C: unknown, path: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [path] },
      createElement(AiPageProvider, null, createElement(C as never))), {});
    const [, notes] = [[Tasks, "/tasks", "任务"], [Notes, "/notes", "研究记录"]].map(([C, path, name]) => {
      const html = page(C, path as string);
      assert.match(html, /<h1[^>]*>任务中心<\/h1>/, `${path} 的标题`);
      assert.match(html, /role="tablist" aria-label="任务中心的栏目"/);
      assert.equal(selected(html)[0], name, `${path} 标亮的页签`);
      return textOf(html);
    });
    assert.match(notes!, /防篡改核对/, "文件在自己电脑上：能核对有没有被绕开软件改过");
  });
});
