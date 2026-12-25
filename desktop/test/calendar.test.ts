import { navPageOf } from "../src/verticals/finance/lib/nav.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { KIND_META, badgeOf, dayLabel, groupByDate, groupOf, type CalendarEvent, uncoveredSymbols } from "../src/verticals/finance/lib/calendar.ts";

const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");
const ev = (date: string, kind: CalendarEvent["kind"], title = "t"): CalendarEvent => ({ date, kind, symbol: null, name: "", title, detail: [], source: "s", fetched_at: null });

test("日期标签按窗口起点算相对天数,不拿浏览器时区猜", () => {
  assert.deepEqual(dayLabel("2026-10-08", "2026-10-08"), { main: "10月8日 周四", rel: "今天" });
  assert.deepEqual(dayLabel("2026-10-09", "2026-10-08"), { main: "10月9日 周五", rel: "明天" });
  assert.deepEqual(dayLabel("2026-11-02", "2026-10-08"), { main: "11月2日 周一", rel: "25 天后" });
  assert.equal(dayLabel("2026-09-30", "2026-10-08").rel, "8 天前");
  assert.deepEqual(dayLabel("bad", "2026-10-08"), { main: "bad", rel: "" });
});

test("按日期分组保持后端顺序", () => {
  const g = groupByDate([ev("2026-10-12", "criterion", "a"), ev("2026-10-12", "dividend", "b"), ev("2026-10-24", "disclosure", "c")]);
  assert.deepEqual(g.map((d) => [d.date, d.items.map((e) => e.title)]), [["2026-10-12", ["a", "b"]], ["2026-10-24", ["c"]]]);
  assert.deepEqual(groupByDate([]), []);
});

test("每类事件都有归组;台账三类归「我的台账」;不用红绿(红涨绿跌,事件不带涨跌含义)", () => {
  const kinds = ["disclosure", "lockup", "dividend", "earnings", "macro", "criterion", "review", "action"] as const;
  for (const k of kinds) assert.ok(KIND_META[k], k);
  assert.deepEqual(kinds.filter((k) => KIND_META[k].group === "ledger"), ["criterion", "review", "action"]);
  assert.ok(kinds.every((k) => !("tone" in KIND_META[k])), "事件类别不带颜色：日历上的事件不用红绿，也不再留没人用的色值");
});

test("前端调用:GET /view/calendar,参数只带天数和是否重新取", async () => {
  const prev = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input, init) => {
    assert.equal(init?.method ?? "GET", "GET");
    urls.push(String(input));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.calendar();
    await backend.calendar({ days: 90, refresh: true });
  } finally { globalThis.fetch = prev; }
  assert.deepEqual(urls, ["/api/view/calendar", "/api/view/calendar?days=90&refresh=1"]);
});

test("页面:不给建议、取不到单独列出、选择只存在本机偏好里", () => {
  const src = read("pages/Calendar.tsx");
  assert.match(src, /不打分、不给买卖建议/);
  assert.match(src, /没查到的/);
  assert.match(src, /不代表真的没有/);
  assert.match(src, /storageSet\("vr-calendar-groups"/);
  assert.doesNotMatch(src, /localStorage/);
  assert.doesNotMatch(src, /目标价|评级|买入|卖出/);
  assert.deepEqual(navPageOf("/calendar")?.page, {to:"/calendar",label:"事件日历",icon:"CalendarDays"});
  assert.match(src, /<Link to="\/my-stocks\?tab=watch"[^>]*>自选股<\/Link>/, "空状态带去自选与持仓的自选分页");
});

test("宏观条目分三类：能对上题材的是题材催化，名单里的大事是宏观要事，其余默认不显示", () => {
  const m = (extra: Partial<CalendarEvent>) => ({ ...ev("2026-12-09", "macro", "x"), ...extra });
  assert.equal(groupOf(m({ themes: [{ name: "光伏", limit_up: 3 }], major: true })), "catalyst");
  assert.equal(groupOf(m({ major: true })), "macro");
  assert.equal(groupOf(m({})), "other");
  assert.equal(groupOf(ev("2026-12-09", "lockup")), "company");
  assert.equal(groupOf(ev("2026-12-09", "criterion")), "ledger");
  assert.equal(badgeOf(m({ themes: [{ name: "光伏", limit_up: null }] })), "催化");
  assert.equal(badgeOf(m({ major: true })), "要事");
  assert.equal(badgeOf(ev("2026-12-09", "criterion")), "观察条件");
  const src = read("pages/Calendar.tsx");
  assert.match(src, /const DEFAULT_GROUPS: EventGroup\[\] = \["company", "catalyst", "macro", "ledger"\]/, "其余宏观默认收起");
  assert.match(src, /不代表会影响股价/);
});

test("没有来源的和没取到的分开：基金、债券、港股单独说一句，股票不算", () => {
  const sym = (symbol: string, name = "") => ({ symbol, name, origin: ["自选" as const] });
  const list = uncoveredSymbols({ symbols: [sym("300750"), sym("510300", "沪深300ETF"), sym("113050"), sym("00700.HK", "腾讯控股"), sym("AAPL"), sym("920047"), sym("688981")] });
  assert.deepEqual(list.map((s) => s.symbol), ["510300", "113050", "00700.HK"]);
});
