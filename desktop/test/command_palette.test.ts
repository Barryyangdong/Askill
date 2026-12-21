import assert from "node:assert/strict";
import test from "node:test";

import { flattenGroups, rankCommands, scoreItem, type CommandItem } from "../src/core/lib/commandSearch.ts";
import { COMMANDS, GROUPS, GROUP_ORDER, pageItems } from "../src/verticals/finance/lib/commandItems.ts";
import { visibleStock, stockTaskHref } from "../src/verticals/finance/lib/researchTools.ts";
import { modeDeckHref } from "../src/verticals/finance/lib/nav.ts";
import { addRecent } from "../src/verticals/finance/lib/recents.ts";

const NOW = Date.parse("2026-11-30T10:00:00+08:00");

test("打分：完全相同 > 开头 > 关键词开头 > 包含 > 子序列；不匹配为 0", () => {
  const item: CommandItem = { id: "/shortline", group: "页面", label: "盘面", keywords: ["pm", "panmian"] };
  assert.equal(scoreItem(item, "盘面", NOW), 100);
  assert.equal(scoreItem(item, "盘", NOW), 80);
  assert.equal(scoreItem(item, "pm", NOW), 90, "拼音首字母完全对上");
  assert.equal(scoreItem(item, "pan", NOW), 70);
  assert.equal(scoreItem(item, "面", NOW), 50);
  assert.equal(scoreItem(item, "pmn", NOW), 20, "panmian 里按顺序出现");
  assert.equal(scoreItem(item, "xyz", NOW), 0);
});

test("最近访问过的加分，越近越多，所以排在最前", () => {
  const a: CommandItem = { id: "a", group: "个股", label: "中京电子", sub: "002579" };
  const b: CommandItem = { ...a, id: "b", label: "中京科技", sub: "000001", recentAt: NOW - 60_000 };
  const c: CommandItem = { ...a, id: "c", label: "中京光电", sub: "000002", recentAt: NOW - 30 * 86_400_000 };
  const [g] = rankCommands([a, b, c], "中京", ["个股"], 6, NOW);
  assert.deepEqual(g!.items.map((x) => x.id), ["b", "c", "a"]);
});

test("后端搜出来的个股不再被前端过滤（拼音 gzmt 名字里没有）", () => {
  const stock: CommandItem = { id: "600519", group: "个股", label: "贵州茅台", sub: "600519", prematched: true };
  assert.ok(scoreItem(stock, "gzmt", NOW) > 0);
});

test("分组顺序固定：最近 → 个股 → 题材 → 游资 → 页面 → 命令；同一项只留一次；每组有上限", () => {
  const items: CommandItem[] = [
    { id: "cmd", group: GROUPS.command, label: "盘中 / 收盘 切换", keywords: ["pz"] },
    { id: "p1", group: GROUPS.page, label: "盘中", keywords: ["pz"] },
    { id: "s1", group: GROUPS.stock, label: "盘中股", prematched: true },
    { id: "s1", group: GROUPS.stock, label: "盘中股", prematched: true, recentAt: NOW },
    ...Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, group: GROUPS.theme, label: `盘中题材${i}` })),
  ];
  const groups = rankCommands(items, "盘中", GROUP_ORDER, 6, NOW);
  assert.deepEqual(groups.map((g) => g.group), [GROUPS.stock, GROUPS.theme, GROUPS.page, GROUPS.command]);
  assert.equal(groups[0]!.items.length, 1, "同一只股只出现一次");
  assert.equal(groups[1]!.items.length, 6);
  assert.equal(flattenGroups(groups)[0]!.id, "s1", "上下键从第一组第一项开始");
});

test("页面候选来自导航：拼音首字母能搜到，不重复，含提醒和任务", () => {
  const pages = pageItems();
  const ids = pages.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const to of ["/watch", "/shortline/themes", "/distillation", "/player-analysis", "/observations", "/journal/plans", "/tasks"]) assert.ok(ids.includes(to), to);
  assert.ok(!ids.includes("/"), "根路径只是跳转，不列");
  const [g] = rankCommands(pages, "tc", GROUP_ORDER, 6, NOW);
  assert.equal(g!.items[0]!.id, "/shortline/themes", "tc → 题材");
  const [h] = rankCommands(pages, "yz", GROUP_ORDER, 6, NOW);
  assert.equal(h!.items[0]!.id, "/distillation", "yz → 游资");
});

test("每个导航页面都写了拼音首字母；全屏看板和设置分区也能搜到", () => {
  const pages = pageItems();
  for (const p of pages) assert.ok((p.keywords ?? []).some((k) => /^[a-z]{2,}$/.test(k)), `${p.label} 没有拼音`);
  const top = (q: string) => rankCommands(pages, q, GROUP_ORDER, 6, NOW)[0]!.items[0]!.id;
  assert.equal(top("cjs"), "/shortline/immersive");
  assert.equal(top("双账本"), "/modes?pane=daily&compare=books");
  assert.equal(top("zsdp"), "/watch/personal");
  assert.equal(top("tckb"), "/shortline/themes/immersive");
  assert.equal(top("sjyyc"), "/settings?section=remote");
  assert.equal(top("ysybf"), "/settings?section=privacy");
  assert.equal(top("jrai"), "/settings");
});

test("合页以后的直达项：个股栏目、交易记录栏目、记一笔、总览、产业信号、次日验证都能搜到", () => {
  const pages = pageItems();
  const top = (q: string) => rankCommands(pages, q, GROUP_ORDER, 6, NOW)[0]!.items[0]! as (typeof pages)[number];
  assert.equal(top("sdyj").to, "/workbench?tab=research");
  assert.equal(top("dkbl").to, "/workbench?tab=debate");
  assert.equal(top("jyb").to, "/journal/records?entry=record");
  assert.equal(top("drcjd").to, "/journal/records?entry=import");
  assert.equal(top("nlkd").to, "/journal/analysis");
  assert.equal(top("sgjlm").to, "/journal/plans");
  assert.equal(top("ajhlm").to, "/journal/plans");
  assert.equal(top("wdgpzl").to, "/my-stocks?tab=all");
  const verify = top("cryz");
  assert.equal(verify.to, "/shortline/verify", "次日验证落到日报里的明日验证段");
  assert.deepEqual(verify.state, { focusVerifyPlan: true }, "并把焦点放进第一个输入");
  assert.equal(top("jjypz").label, "盯盘回看", "竞价与盘中改名盯盘回看，旧拼音还能搜到");
  assert.equal(top("gg").to, "/workbench");
  const labels = pages.map((p) => p.label);
  for (const gone of ["个股行情", "个股研究", "多空观点", "竞价与盘中", "自选与持仓", "题材与产业", "研报资料", "候选筛选"]) assert.ok(!labels.includes(gone), gone);
});

test("在高级里搜索战法保留当前模式、分页和日期，不重复执行旧操作；别处打开落到高级", () => {
  const loc = { pathname: "/modes/advanced", search: "?m=old&pane=daily&date=2026-12-18&tactic=t1&version=3&simulate=t1&new=1" };
  assert.equal(modeDeckHref(loc, "/modes?preset=first_board"), "/modes/advanced?preset=first_board&m=old&pane=daily&date=2026-12-18");
  assert.equal(modeDeckHref(loc, "/modes?m=m2&tactic=t2&version=2"), "/modes/advanced?m=m2&tactic=t2&version=2&pane=daily&date=2026-12-18");
  assert.equal(modeDeckHref(loc, "/modes?new=1"), "/modes/advanced?new=1&m=old&pane=daily&date=2026-12-18");
  assert.equal(modeDeckHref(loc, "/backtest"), "/backtest");
  assert.equal(modeDeckHref({ ...loc, pathname: "/watch" }, "/modes?lib=preset"), "/modes/advanced?lib=preset");
  assert.equal(modeDeckHref({ pathname: "/modes", search: "?m=x" }, "/modes?lib=preset"), "/modes/advanced?lib=preset", "新的模式页不把 m 带进高级");
});

test("交易模式、预设战法、AI 回测都能搜到，旧关键词直达战法卡片", () => {
  const pages = pageItems();
  const top = (q: string) => rankCommands(pages, q, GROUP_ORDER, 6, NOW)[0]!.items[0]! as (typeof pages)[number];
  assert.equal(top("wdms").to, "/modes");
  assert.equal(top("msyj").to, "/modes", "模式研究 → 我的模式");
  assert.equal(top("zfk").to, "/modes?lib=preset");
  assert.equal(top("tjsx").to, "/modes?lib=preset", "条件筛选直达预设战法");
  assert.equal(top("aihc").to, "/backtest");
  assert.equal(top("aihc").sub, "研究");
  for (const q of ["lssy", "lsyz", "huice"]) assert.equal(top(q).to, "/backtest", `${q}：历史验证 → AI 回测`);
  assert.equal(top("xjzf").to, "/modes?new=1", "新建战法直接打开编辑器");
  const labels = pages.map((p) => p.label);
  for (const gone of ["模式研究", "条件筛选", "历史验证", "战法库 · 进阶"]) assert.ok(!labels.includes(gone), gone);
  assert.ok(!pages.some((p) => p.to.startsWith("/candidates")), "条件筛选页删了，不再列");
});

test("命令：切换交易日、盘中/收盘、AI、隐私、主题、速查都在；键位写在旁边", () => {
  const cmds = COMMANDS.map((c) => c.command);
  for (const c of ["day-prev", "day-next", "day-latest", "mode-toggle", "ai-toggle", "privacy", "theme", "help"]) assert.ok(cmds.includes(c as never), c);
  assert.equal(COMMANDS.find((c) => c.command === "day-prev")!.hint, "[");
  const [g] = rankCommands(COMMANDS, "ysms", GROUP_ORDER, 6, NOW);
  assert.equal((g!.items[0] as (typeof COMMANDS)[number]).command, "privacy");
});

test("最近访问：同一对象挪到最前，最多 24 条", () => {
  let list = addRecent([], { kind: "stock", id: "600519", label: "贵州茅台" }, 1);
  list = addRecent(list, { kind: "page", id: "/watch", label: "盯盘" }, 2);
  list = addRecent(list, { kind: "stock", id: "600519", label: "贵州茅台" }, 3);
  assert.deepEqual(list.map((x) => `${x.kind}:${x.id}`), ["stock:600519", "page:/watch"]);
  for (let i = 0; i < 40; i += 1) list = addRecent(list, { kind: "stock", id: String(i), label: String(i) }, 10 + i);
  assert.equal(list.length, 24);
});

test("研究工具按任务可搜，只有当前明确的标的才能直达", () => {
  const top = (q: string) => rankCommands([...pageItems(), ...COMMANDS], q, GROUP_ORDER)[0]?.items[0]?.id;
  assert.equal(top("AI能做什么"), "cmd:ai-tools");
  assert.equal(top("研究工具"), "cmd:ai-tools");
  assert.equal(top("战法回测"), "/modes?lib=preset");
  assert.equal(top("首板回测"), "/modes?preset=first_board");
  assert.equal(top("游资案例"), "/distillation");

  const loc = { pathname: "/shortline", search: "?symbol=600001&date=2026-12-16", hash: "" };
  assert.equal(visibleStock(loc, null, false), null);
  const drawer = { symbol: "600002", meta: { date: "2026-12-15" } };
  assert.equal(visibleStock(loc, drawer, true), null);
  assert.equal(visibleStock({ ...loc, pathname: "/workbench" }, null, false)?.symbol, "600001");
  assert.equal(visibleStock({ ...loc, pathname: "/s/600003" }, drawer, false)?.symbol, "600002");
  for (const mode of ["research", "debate"] as const) {
    const href = new URL(stockTaskHref(mode, drawer, loc), "https://test.invalid");
    assert.equal(href.searchParams.get("tab"), mode);
    assert.equal(href.searchParams.get("symbol"), "600002");
    assert.equal(href.searchParams.get("date"), "2026-12-15");
  }
});
