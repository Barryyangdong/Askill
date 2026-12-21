// 「我的」整合（2026-12-22，搬自网站版）：侧栏只有我的票 / 提醒 / 交易记录 / 守规矩了吗四项；
// 提醒两个页签、交易记录两个页签、守规矩了吗三块；旧地址都转到新地方。断言用户看得到的内容。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { NAV_SECTIONS } from "../src/verticals/finance/lib/nav.ts";
import { journalTab } from "../src/verticals/finance/journal/tabs.ts";
import { reminderTab, INBOX_PATH } from "../src/verticals/finance/lib/reminders.ts";
import { WORKSPACE_ALIASES } from "../src/verticals/finance/lib/workspaceRoutes.ts";
import { weekDiscipline, weekStart } from "../src/verticals/finance/journal/discipline.ts";
import type { JournalRow, JournalView } from "../src/verticals/finance/lib/journal.ts";

const VIEW = JSON.parse(readFileSync(new URL("./fixtures/journal-view.json", import.meta.url), "utf8")) as Extract<JournalView, { available: true }>;
const noop = () => {};

test("导航：「我的」只有四项，「日志」不再出现，事件日历挪到「今日」", () => {
  const mine = NAV_SECTIONS.find((s) => s.label === "我的")!;
  assert.deepEqual(mine.pages.map((p) => p.label), ["我的票", "提醒", "交易记录", "守规矩了吗"]);
  assert.deepEqual(mine.pages.map((p) => p.to), ["/my-stocks", "/observations", "/journal", "/journal/plans"]);
  assert.ok(!NAV_SECTIONS.some((s) => s.label === "日志"));
  const pages = (label: string) => NAV_SECTIONS.find((s) => s.label === label)!.pages.map((p) => p.to);
  assert.ok(!pages("个股").includes("/my-stocks"));
  assert.ok(pages("今日").includes("/calendar"), "事件日历挂到「今日」下");
});

test("旧地址：收件箱转到提醒的「收到的」，我的打法、个人报告、盈亏分析转到新页签", () => {
  assert.deepEqual(WORKSPACE_ALIASES["/inbox"], { path: "/observations", tab: "received" });
  assert.equal(INBOX_PATH, "/observations?tab=received");
  assert.deepEqual(journalTab("modes", null), { tab: "plans", moved: true });
  assert.deepEqual(journalTab("risk", null), { tab: "plans", moved: true });
  assert.deepEqual(journalTab("profile", null), { tab: "analysis", moved: true });
  assert.deepEqual(journalTab("review", null), { tab: "analysis", moved: true });
  assert.deepEqual(journalTab(undefined, "analysis"), { tab: "analysis", moved: false });
  assert.deepEqual(journalTab("plans", null), { tab: "plans", moved: false });
  const p = (s: string) => new URLSearchParams(s);
  assert.equal(reminderTab(p(""), null), "received");
  assert.equal(reminderTab(p(""), "mine"), "mine", "记住上次看的页签");
  assert.equal(reminderTab(p("due=1"), null), "mine", "到复核日的链接进「我设的」");
  assert.equal(reminderTab(p("kind=thesis&object=x"), null), "mine", "事件日历的旧复核日链接进「我设的」");
  assert.equal(reminderTab(p("tab=received&due=1"), "mine"), "received", "写明页签的以页签为准");
});

test("提醒：两个页签「收到的」「我设的」，通知设置收进页头的设置抽屉", async () => {
  await withRenderer(async (r) => {
    const { Reminders } = await r.load("/src/verticals/finance/pages/Reminders.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const page = (url: string, settingsOpen = false) =>
      r.html(() => createElement(MemoryRouter, { initialEntries: [url] }, createElement(Reminders, { settingsOpen })), {});
    const received = page("/observations?tab=received");
    const tabs = textOf(received.split('aria-label="提醒的栏目"')[1]!.split("</div>")[0]!);
    assert.match(tabs, /收到的.*我设的/);
    assert.match(textOf(received), /^提醒/);
    assert.match(received, /aria-label="提醒设置"/);
    const mine = textOf(page("/observations?tab=mine"));
    assert.match(mine, /新建提醒条件/);
    assert.doesNotMatch(mine, /观察条件|判据|关联论点/);
    const drawer = textOf(page("/observations?tab=received", true));
    assert.match(drawer, /提醒设置/);
  });
});

test("交易记录：两个页签「记录」「分析」；守规矩了吗：本周小结 → 我的底线 → 逐笔核对，旧打法只读", async () => {
  await withRenderer(async (r) => {
    const { Journal } = await r.load("/src/verticals/finance/pages/Journal.tsx");
    const { PlanTab } = await r.load("/src/verticals/finance/journal/PlanTab.tsx");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
    const client = r.queryClient();
    client.setQueryData(queryKeys.own.any("journal"), VIEW);
    const at = (url: string) => textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [url] },
      createElement(Routes, null, createElement(Route, { path: "/journal/:tab?", element: createElement(Journal) }))), {}, { client }));
    const records = at("/journal/records");
    assert.match(records, /^交易记录/);
    assert.match(records, /记录 分析/);
    assert.match(records, /导入成交单.*记一笔/);
    assert.doesNotMatch(records, /个人报告|盈亏分析|按计划了吗|我的打法|交易日志/);
    const plans = at("/journal/plans");
    assert.match(plans, /^守规矩了吗/);
    assert.doesNotMatch(plans, /记录 分析/, "守规矩了吗单独一页，不带交易记录的页签");

    const html = r.html(() => createElement(MemoryRouter, null, createElement(PlanTab, { v: VIEW, hide: false, act: noop })), {});
    const text = textOf(html);
    const order = ["本周小结", "我的底线", "逐笔核对"].map((k) => text.indexOf(k));
    assert.ok(order.every((i) => i >= 0), text.slice(0, 200));
    assert.deepEqual([...order].sort((a, b) => a - b), order, "先本周、再底线、最后逐笔");
    assert.doesNotMatch(text, /纪律值多少钱|你自己的规矩|按计划|计划外|执行复核/);
    assert.match(text, new RegExp(`你以前手写过 ${VIEW.modes.available ? VIEW.modes.cards.length : 0} 套打法`));
    assert.match(text, /去定成模式/);
    assert.match(html, /href="\/modes"/);
    assert.doesNotMatch(text, /新建打法|删除打法/, "旧打法只读");
    // 隐私模式：本周小结的金额遮住
    const hidden = textOf(r.html(() => createElement(MemoryRouter, null, createElement(PlanTab, { v: VIEW, hide: true, act: noop })), {}));
    assert.doesNotMatch(hidden.split("我的底线")[0]!, /\d+\.\d{2} 元/);
  });
});

test("本周小结：按北京时间周一起算，在规矩内 / 规矩外 / 没标分开计笔数和已实现盈亏", () => {
  assert.equal(weekStart("2026-12-21"), "2026-12-21", "周一");
  assert.equal(weekStart("2026-12-27"), "2026-12-21", "周日归到本周一");
  const row = (date: string, as_planned: boolean | null, realized_pnl: number | null) => ({ ...VIEW.rows[0]!, date, as_planned, realized_pnl, pnl_pct: null }) as JournalRow;
  const w = weekDiscipline([
    row("2026-12-18", true, 100), row("2026-12-21", true, 50.5), row("2026-12-22", true, null),
    row("2026-12-22", false, -30), row("2026-12-23", null, 10), row("2026-12-28", false, 999),
  ], "2026-12-23");
  assert.equal(w.from, "2026-12-21");
  assert.equal(w.total, 4);
  assert.deepEqual(w.planned, { count: 2, net: 50.5, avg_pct: null });
  assert.deepEqual(w.unplanned, { count: 1, net: -30, avg_pct: null });
  assert.deepEqual(w.untagged, { count: 1, net: 10, avg_pct: null });
});
