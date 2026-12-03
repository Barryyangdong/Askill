import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";

import { textOf, withRenderer } from "./helpers/render.ts";

test("表单控件：标签对上控件，说明 / 出错写在下面；外观只有 fieldClass 一份", async () => {
  await withRenderer(async (r) => {
    const { Field, Input, Select, Textarea, fieldClass } = await r.load("/src/verticals/finance/components/ui/Field.tsx");
    const html = r.html(Field, {
      label: "提醒时间",
      hint: "北京时间",
      children: (a11y: Record<string, unknown>) => createElement(Input, { ...a11y, size: "sm", defaultValue: "09:15" }),
    });
    assert.equal(textOf(html), "提醒时间 北京时间");
    const id = /<label for="([^"]+)"/.exec(html)?.[1];
    assert.ok(id && html.includes(`<input id="${id}"`), "标签的 for 指向控件");
    assert.match(html, /aria-describedby="[^"]+-note"/);
    assert.match(html, /<input[^>]*class="[^"]*focus:border-accent[^"]*h-7/, "sm = 28px，聚焦描边换强调色");
    // 出错：替换说明，控件标 aria-invalid
    const bad = r.html(Field, { label: "代码", hint: "六位", error: "代码不对", children: (a11y: Record<string, unknown>) => createElement(Input, a11y) });
    assert.equal(textOf(bad), "代码 代码不对");
    assert.match(bad, /aria-invalid="true"/);
    // 下拉、多行文本框同一套外观；block 占满一行
    const select = r.html(Select, { block: true, children: createElement("option", null, "全部") });
    assert.match(select, /<select class="[^"]*w-full[^"]*h-8|<select class="[^"]*h-8[^"]*w-full/);
    assert.match(r.html(Textarea, {}), /<textarea class="[^"]*min-h-16[^"]*w-full/);
    assert.notEqual(fieldClass("sm"), fieldClass("md"));
    for (const size of ["sm", "md", "area"]) assert.doesNotMatch(fieldClass(size), /shadow|gradient|rounded-(full|lg|xl)/, "没有阴影、渐变和大圆角");
  });
});

test("按钮 loading：图标位换成转圈、不能再点、aria-busy；文字照旧", async () => {
  await withRenderer(async (r) => {
    const { Button } = await r.load("/src/verticals/finance/components/ui/Button.tsx");
    const icon = createElement("svg", { "data-icon": "refresh" });
    const idle = r.html(Button, { icon, children: "刷新" });
    assert.match(idle, /data-icon="refresh"/);
    assert.doesNotMatch(idle, /aria-busy|disabled=""|animate-spin/);
    const busy = r.html(Button, { icon, loading: true, children: "抓取中…" });
    assert.equal(textOf(busy), "抓取中…");
    assert.match(busy, /disabled=""/);
    assert.match(busy, /aria-busy="true"/);
    assert.match(busy, /animate-spin/);
    assert.doesNotMatch(busy, /data-icon="refresh"/, "转圈顶替原来的图标，不并排两个");
    assert.match(r.html(Button, { loading: true, children: "保存" }), /animate-spin/, "没图标的按钮也补一个转圈");
  });
});

test("开关：role=switch 报开关状态；有字时字就是名字，没字时用 label；全站一份样式", async () => {
  await withRenderer(async (r) => {
    const { Switch } = await r.load("/src/verticals/finance/components/ui/Switch.tsx");
    const labelled = r.html(Switch, { on: true, onChange: () => {}, title: "只显示有显著变化的", children: "只看变化" });
    assert.equal(textOf(labelled), "只看变化");
    assert.match(labelled, /role="switch"[^>]*aria-checked="true"/);
    assert.doesNotMatch(labelled, /aria-label=/, "看得见的字就是名字，不再叠一个 aria-label");
    const bare = r.html(Switch, { on: false, onChange: () => {}, label: "系统通知", disabled: true });
    assert.match(bare, /aria-checked="false"[^>]*aria-label="系统通知"|aria-label="系统通知"[^>]*aria-checked="false"/);
    assert.match(bare, /disabled=""/);
    assert.match(bare, /class="switch switch-bare"/);
  });
});
