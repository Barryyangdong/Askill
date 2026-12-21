// 模式各页在真浏览器里「先加载、数据到了再画」：先把接口扣住渲染加载态，再放行让同一棵组件树带着数据重画一次。
// 拦的是「钩子写在提前 return 之后」——加载态少调一个钩子、有数据时多调一个，React 会整页报错（#310），
// 服务端渲染一次画完测不出来。每个页签、首屏、三步向导各过一遍，页面不能有报错。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p => p && fs.existsSync(p));

const fixture = `<!doctype html><html lang="zh-CN" data-theme="paper"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<div id="root" style="max-width:1080px;padding:12px;margin:auto"></div>
<script type="module">
import "/src/index.css";
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter, Routes, Route} from "react-router-dom";
import {QueryProvider} from "/src/verticals/finance/lib/query/Provider.tsx";
import {AiPageProvider} from "/src/core/ai/pageContext.tsx";
import {ModesRoute} from "/src/verticals/finance/modes/routes.tsx";
import {ModeWizard} from "/src/verticals/finance/modes/ModeWizard.tsx";
const url = new URLSearchParams(location.search).get("u") || "/modes";
const h = React.createElement;
createRoot(document.getElementById("root")).render(h(QueryProvider, null, h(AiPageProvider, null,
  h(MemoryRouter, {initialEntries: [url]}, h(Routes, null,
    h(Route, {path: "/modes", element: h(ModesRoute)}),
    h(Route, {path: "/modes/new", element: h(ModeWizard)}))))));
</script></html>`;

/** 目录里的内置模式（名字、版本从目录读） */
const SC = JSON.parse(fs.readFileSync(new URL("../src/verticals/finance/tactics/catalog/modeCatalog.json", import.meta.url), "utf8")).showcase[0];
const STATEMENT = "历史统计不代表未来收益，不构成投资建议";
const provenance = { mode_id: "m1", name: "我的首板", version: 1, statement: STATEMENT, computed_by: "程序按规矩算出，不经过 AI" };
const summary = { status: "recording", start: "2026-12-18", days: 1, trading_days: 1, equity: 200000, return_pct: 0, max_drawdown_pct: 0, corrections: 0, as_of: "2026-12-18", note: null };
const VIEWS: Record<string, unknown> = {
  modes_home: { statement: STATEMENT,
    archetypes: [{ key: "first_board", hold_days: 5, sell: ["断板卖", "跌 7% 止损"] }],
    mine: [{ id: "m1", kind: "mine", name: "我的首板", version: 1, description: null, today: { day: "2026-12-18", for_day: "2026-12-21", action: "rest", text: "休息（行情中性）", preview: false }, today_note: "行情中性这一档你定的是不做", record: summary }],
    showcase: [{ id: "s1", kind: "showcase", name: SC.name, version: SC.version, description: "按行情换打法", today: { day: "2026-12-18", for_day: "2026-12-21", action: "trade", text: "可以出手，2 只符合", preview: false }, today_note: null, record: summary },
      { id: "s3", kind: "showcase", name: "乌江望月 · 收盘版", version: 3, description: "六条打法轮动", today: null, today_note: "还没开始记", record: null },
      { id: "intraday", kind: "intraday", name: "乌江望月 · 盘中版", version: 1, description: null, today: null, today_note: null, record: null }] },
  mode_rules: { provenance, kind: "mine", statement: STATEMENT, groups: [], rules: [
    { key: "when", title: "什么行情出手", text: "冰点、低迷正常出手，其余休息", detail: ["情绪指数 < 40"] },
    { key: "sell", title: "怎么卖", text: "断板卖\n亏 6% 卖", detail: [] }] },
  mode_today: { provenance, kind: "mine", day: "2026-12-18", for_day: "2026-12-21", next_note: "下一份计划在 12-21 收盘后（约 17:45）记下",
    days: ["2026-12-18"], replayed: false, recorded_at: null,
    action: "rest", headline: "12-21（周一）的计划：休息（行情中性）",
    reason: { regime: { day: "2026-12-18", index: 42.7, band: 2, label: "中性", choice: "off", in_range: false, note: null }, max_holdings: 3, per_stock: 2, cap_tenths: 0, text: "行情中性这一档你定的是不做" },
    candidates: Array.from({ length: 5 }, (_, i) => ({ order: i + 1, code: `00256${i}`, name: `样例${i}`, reasons: ["打首板 · 当天成交额第 1", "题材：龙头股"], buy_text: "开盘买，开盘就涨停则放弃", planned_amount: 0,
      facts: [{ label: "连板", text: "首板" }, { label: "当天涨幅", text: "+10.02%" }], checks: [{ text: "收盘涨停：是", reading: "是" }] })),
    holdings: [{ code: "601688", name: "华泰证券", buy_date: "2026-12-16", hold_days: 2, max_hold_days: 6, state: "拿着，最多还拿 4 天",
      sell: [{ text: "止损价 15.78（买入价下方 6%）", price: 15.78, due: false }, { text: "最晚 12-24 收盘卖", price: null, due: false }], float_pnl: 135, float_pct: 0.35 }],
    empty_reason: null, past: false, plan_status: "ready", preview: false, preview_note: null, statement: STATEMENT },
  mode_record: { provenance, kind: "mine", summary, curve: [{ day: "2026-12-18", equity: 200000, return_pct: 0, index_pct: 0 }],
    benchmark: { name: "上证指数", return_pct: 0, note: null }, entries: [], entries_total: 0, page: 1, pages: 1, chain: { ok: true, broken_at: null },
    trades: [], history: { source: "run", version: 1, range: { start: "2025-12-18", end: "2026-12-18" }, same_as_estimate: true, range_note: null, return_pct: -21.4, max_drawdown_pct: 34.72, trading_days: 243,
      trades: 1, win_rate: 100, index_pct: -6.47, by_year: [{ year: "2026", start: "2026-01-05", end: "2026-12-18", return_pct: -17.09, max_drawdown_pct: 34.72, trades: 1, win_rate: 100, index_pct: -8.8 }],
      curve: [{ day: "2025-12-18", return_pct: 0 }, { day: "2026-12-18", return_pct: -21.4 }],
      trade_rows: [["2025-12-19", "000950", "重药控股", 6.727, "2025-12-22", 6.833, 1.48, "冰点打首板·打首板（v1）：按「成交额」从大到小排在该战法当天第 3 名", "断板卖出"]],
      trades_file: null, trades_count: 1, run_id: "r1", statement: STATEMENT },
    history_note: null, versions: [], statement: STATEMENT },
};

test("模式各页先加载、数据到了再画：同一棵组件树重画一次不报错", { skip: !chrome, timeout: 120000 }, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-modes-ui-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)), cacheDir, logLevel: "error",
    server: { host: "127.0.0.1", port: 25394, strictPort: false, hmr: false, open: false },
    plugins: [{ name: "modes-ui-test", configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/modes-test") return next();
        vite.transformIndexHtml("/modes-test", fixture).then(body => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
      });
    } }],
  });
  let browser;
  try {
    await server.listen();
    const base = server.resolvedUrls!.local[0]! + "modes-test?u=";
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    // 接口先扣住（页面停在加载态），放行时一起回数据
    let held: (() => void)[] = [];
    await page.route("**/api/**", route => {
      const u = new URL(route.request().url());
      const name = u.pathname.split("/").pop() ?? "";
      // 下线的内置模式（旧链接）：读取视图回 mode_retired
      if (u.searchParams.get("id") === "retired") { held.push(() => void route.fulfill({ status: 400, json: { error: "mode_retired", message: "「冰点首板模式」已经下线：五年回测亏损" } })); return; }
      const body = VIEWS[name];
      held.push(() => void (body ? route.fulfill({ json: body }) : route.fulfill({ status: 404, json: { error: "没有这个接口", code: "not_found" } })));
    });
    const release = () => { const list = held; held = []; for (const f of list) f(); };
    const cases: [string, RegExp][] = [
      ["/modes?m=m1", /12-21（周一）的计划：休息/],
      ["/modes?m=m1&tab=record", /正式回测/],
      ["/modes?m=m1&tab=rules", /亏 6% 卖/],
      ["/modes", /内置模式/],
      ["/modes/new?a=first_board", /做哪种票/],
      ["/modes?m=retired", /^「冰点首板模式」已经下线：五年回测亏损$/],
    ];
    for (const [url, expect] of cases) {
      await page.goto(base + encodeURIComponent(url));
      await page.waitForTimeout(300);
      release();
      await page.getByText(expect).first().waitFor();
      if (url.includes("retired")) {
        // 下线的旧链接：跳回首屏，顶上一条能关掉的提示，不出错页
        assert.equal(await page.getByText(/没读到/).count(), 0);
        release();
        await page.getByRole("button", { name: "知道了" }).click();
        assert.equal(await page.getByText(expect).count(), 0);
        await page.getByText("内置模式", { exact: true }).first().waitFor();
      }
      // 后到的请求（比如数据到了才发的）也放行，再等一轮重画
      release();
      await page.waitForTimeout(200);
      assert.deepEqual(errors, [], url);
      if (process.env.MODES_TEST_SHOTS) for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({ path: path.join(process.env.MODES_TEST_SHOTS, `modes-${encodeURIComponent(url)}-${width}.png`), fullPage: true });
      }
    }
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
