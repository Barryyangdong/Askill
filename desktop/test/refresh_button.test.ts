// 页头的「刷新」按钮：有没有在取数只在按钮里订阅，不让整页跟着每个查询的开始、结束重画。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { withRenderer } from "./helpers/render.ts";

const SRC = fileURLToPath(new URL("../src/verticals/finance/", import.meta.url));

test("刷新按钮：有名字，没有查询在取时能点", async () => {
  await withRenderer(async (r) => {
    const { RefreshButton } = await r.load("/src/verticals/finance/components/ui/RefreshButton.tsx");
    const html = r.html(RefreshButton, { watch: ["mkt"], hint: "重新取当前分页", onRefresh: () => {} });
    assert.match(html, /aria-label="刷新"/);
    assert.doesNotMatch(html, /disabled=""/);
  });
});

test("页面组件里绝不直接订阅「有没有查询在取」：复盘页一千多个组件，订阅了就每个查询重画两遍", () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
  const users = walk(SRC).filter((f) => /\buseIsFetching\b|\buseIsMutating\b/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f));
  assert.deepEqual(users, ["components/ui/RefreshButton.tsx"]);
});
