import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { focusBackTarget } from "../src/core/lib/focus.ts";

test("侧栏关上后焦点回到打开它之前的元素：⌘J、Esc、关闭按钮都一样", () => {
  const body = { tag: "BODY" };
  const opener = { isConnected: true };
  assert.equal(focusBackTarget(body, body, opener), opener, "焦点掉到 body 时还回去");
  assert.equal(focusBackTarget(null, body, opener), opener);
  assert.equal(focusBackTarget({ tag: "INPUT" }, body, opener), null, "用户已经点到别处就不抢");
  assert.equal(focusBackTarget(body, body, { isConnected: false }), null, "打开它的元素已经不在页面上");
  assert.equal(focusBackTarget(body, body, null), null);
  const dock = readFileSync(new URL("../src/core/ai/AiDock.tsx", import.meta.url), "utf8");
  // 关闭的统一出口在 open 变 false 的 effect 里，不只 Esc 那一条路
  assert.match(dock, /if \(!open\) \{[\s\S]{0,200}focusBackTarget\(document\.activeElement, document\.body, opener\.current\)/);
});
