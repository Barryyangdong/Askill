import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_ROUTE, PASS, segmentTable, type SegmentRoute } from "../src/http/segment_table.ts";
import { registerPlugin, resetPlugin, type Plugin } from "../src/plugin.ts";
import { FINANCE_PLUGIN } from "../src/finance/plugin.ts";

const body = async () => ({});
const call = (routes: SegmentRoute<null>[], method: string, parts: string[]) => segmentTable(routes)({ method, parts, body }, null);

test("路由表:字面段、参数段(原样不解码)、可选末段、剩余段与方法", async () => {
  const routes: SegmentRoute<null>[] = [
    { method: "GET", path: "", handle: () => "root" },
    { method: "GET", path: "a/:id", handle: ({ params }) => "a:" + params.id },
    { method: "GET", path: "board/:date?", handle: ({ params }) => "board:" + (params.date ?? "-") },
    { method: ["GET", "POST"], path: "x", handle: ({ method }) => "x:" + method },
    { method: "*", path: "rest/*", handle: ({ parts }) => "rest:" + parts.length },
  ];
  assert.equal(await call(routes, "GET", []), "root");
  assert.equal(await call(routes, "GET", ["a", "%E4%B8%AD"]), "a:%E4%B8%AD");
  assert.equal(await call(routes, "GET", ["board"]), "board:-");
  assert.equal(await call(routes, "GET", ["board", "2026-01-05"]), "board:2026-01-05");
  assert.equal(await call(routes, "GET", ["board", "1", "2"]), NO_ROUTE);
  assert.equal(await call(routes, "POST", ["x"]), "x:POST");
  assert.equal(await call(routes, "DELETE", ["x"]), NO_ROUTE);
  assert.equal(await call(routes, "HEAD", ["rest"]), "rest:1");
  assert.equal(await call(routes, "PUT", ["rest", "b", "c"]), "rest:3");
  assert.equal(await call(routes, "POST", []), NO_ROUTE);
});

test("路由表:按声明顺序,PASS 继续往下找", async () => {
  const seen: string[] = [];
  const routes: SegmentRoute<null>[] = [
    { method: "*", path: "*", handle: () => { seen.push("first"); return PASS; } },
    { method: "GET", path: "a", handle: () => "a" },
    { method: "GET", path: "a", handle: () => "never" },
  ];
  assert.equal(await call(routes, "GET", ["a"]), "a");
  assert.deepEqual(seen, ["first"]);
});

test("路由表写法错误在编译时就报", () => {
  assert.throws(() => segmentTable([{ method: "GET", path: "*/a", handle: () => 1 }]), /只能写在最后/);
  assert.throws(() => segmentTable([{ method: "GET", path: ":a?/b", handle: () => 1 }]), /可选参数/);
});

test("Plugin.apiMounts 的校验", () => {
  const load = async () => [];
  const bad: [unknown, RegExp][] = [
    [{}, /必须是数组/],
    [[{ prefix: "A", load }], /prefix/],
    [[{ prefix: "a", load }, { prefix: "a", load }], /重复/],
    [[{ prefix: "a" }], /load 必须是函数/],
    [[{ prefix: "a", load, bodyLimits: [{ method: "POST", path: "x", maxBytes: 0 }] }], /bodyLimits/],
  ];
  try {
    for (const [apiMounts, re] of bad) {
      resetPlugin();
      assert.throws(() => registerPlugin({ ...FINANCE_PLUGIN, apiMounts } as unknown as Plugin), re);
    }
  } finally {
    resetPlugin();
  }
});
