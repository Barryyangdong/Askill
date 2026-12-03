import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { tokenEquals } from "../src/api.ts";

test("API token 比较:常量时间实现,结果与逐字比较一致", () => {
  const t = "Bearer 0123456789abcdef0123456789abcdef";
  assert.equal(tokenEquals(t, t), true);
  assert.equal(tokenEquals(t.slice(0, -1), t), false, "前缀不算");
  assert.equal(tokenEquals(t + "x", t), false, "多一位不算");
  assert.equal(tokenEquals("", t), false);
  assert.equal(tokenEquals(null, t), false);
  assert.equal(tokenEquals(undefined, t), false);
  assert.equal(tokenEquals("bearer 0123456789abcdef0123456789abcdef", t), false, "大小写敏感");
});

test("鉴权路径不再用 === 直接比较 token", () => {
  // 鉴权在 http/guards.ts(api.ts 只做组装);两处都不许直接比较
  const src = ["api.ts", "http/guards.ts"].map((f) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", f), "utf8")).join("\n");
  assert.match(src, /tokenEquals\(req\.headers\.authorization/);
  assert.doesNotMatch(src, /===\s*`Bearer \$\{opts\.token\}`/);
  assert.doesNotMatch(src, /!==\s*opts\.token/);
  assert.doesNotMatch(src, /===\s*opts\.token/);
});
