import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { candidatesUrl } from "../src/verticals/finance/lib/modeRoutes.ts";
import { NAV_SECTIONS, navPageOf } from "../src/verticals/finance/lib/nav.ts";

const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");

// 条件筛选页 2026-12-04 删了：它能做的（自选 / 指数成分里按读数筛今天）战法的选股层都能做。后端候选池视图留给 AI / MCP。
test("条件筛选的旧地址（含 ?rule=）去战法库新建一条战法；侧栏高亮战法库", () => {
  assert.equal(candidatesUrl(""), "/modes/tactics?new=1");
  assert.equal(candidatesUrl("?rule=r1&universe=hs300&pb_max=1"), "/modes/tactics?rule=r1", "修订旧规则落到迁过来的战法；条件筛选自己的参数不带");
  assert.equal(candidatesUrl("?date=2026-11-20", "#x"), "/modes/tactics?date=2026-11-20&new=1#x", "全站日期照带");
  assert.equal(navPageOf("/candidates")?.page.to, "/modes/tactics");
  assert.ok(!NAV_SECTIONS.flatMap((s) => s.pages).some((p) => p.to === "/candidates"), "侧栏不再列条件筛选");
  const router = read("router.tsx");
  assert.doesNotMatch(router, /pages\/Candidates/, "页面删了");
});

test("个股页读 ?symbol=:选股只换正在看的那只、显示走势,不自动开始研究", () => {
  const page = read("components/StockPage.tsx");
  assert.match(page, /const requested = normalizeMarketSymbol\(params\.get\("symbol"\)\);/, "地址里的 symbol 优先");
  const from = page.indexOf("const select = (raw: string, fromList = false) =>");
  const select = page.slice(from, page.indexOf("\n  };", from));
  assert.match(select, /normalizeMarketSymbol\(raw\)/);
  assert.match(select, /setQuery\(\{ symbol: code, run: null,/);
  assert.doesNotMatch(select, /start\(|startResearch/, "选股不开始研究");
  assert.doesNotMatch(page, /startResearch|debateStream/, "个股页本身不发起研究或辩论");
  const src = read("components/StockResearch.tsx");
  // start 这个名字只出现两次：定义一次、「开始」按钮里调用一次 —— 别处（effect、选股、打开报告）都不许碰它
  assert.deepEqual(src.match(/(?<![\w.$])start(?!\w)/g), ["start", "start"], "只有深度研究栏目里的「开始」按钮会启动研究");
  assert.match(src, /onClick=\{\(\) => void start\(\)\}/);
  // 带进来的代码会触发一次名称搜索;没点输入框时结果不弹下拉
  const search = read("components/SymbolSearch.tsx");
  assert.equal((search.match(/setOpen\(focused\.current\)/g) ?? []).length, 2);
  assert.doesNotMatch(search, /setHi\(0\); setOpen\(true\)/);
});
