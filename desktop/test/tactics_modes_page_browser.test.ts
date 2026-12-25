// 交易模式页在真浏览器里点一遍（这两件事要等请求回来才看得出来，渲染成文字的测试测不到）：
// 一、「回测」按钮：提交成了以后，页面读到「正在回测」之前不放开（放开就能再点一次，换来一句「这个模式正在回测」）；
//     「回测没开始」只在真没开始时留着 —— 这次其实跑起来了（提交的回应丢了、或别处点过），跑完后不再挂在结果旁边；
//     真没开始的，不因为页面刚读到别处跑完的一次就被清掉；提交之前发出、还在路上的读取不算数。
// 二、每日模拟：改了规则或记账设置、账本还没按新的重算出来时，写明页面上还是原来那本，就地能重记。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";
import type { Page, Route } from "playwright-core";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import examples from "../../backtest/tactics/mode_presets.json" with { type: "json" };

const chrome = [process.env.CHROME_PATH, "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p => p && fs.existsSync(p));

const fixture = `<!doctype html><html lang="zh-CN" data-theme="paper"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<div id="root" style="margin:12px"></div>
<script type="module">
import "/src/index.css";
import React from "react";
import {createRoot} from "react-dom/client";
import {MemoryRouter} from "react-router-dom";
import {QueryProvider} from "/src/verticals/finance/lib/query/Provider.tsx";
import {ModesTab} from "/src/verticals/finance/tactics/ModesTab.tsx";
const at = new URLSearchParams(location.search).get("at");
const app = React.createElement(MemoryRouter, {initialEntries:[at]}, React.createElement(ModesTab));
createRoot(document.getElementById("root")).render(React.createElement(QueryProvider, null, app));
</script></html>`;

const presets = templates.presets.map(p => ({ ...p, valid: true, rules_text: ["【择股】" + p.tactic.name], last_run: null, run_count: 0 }));
const spec = examples.presets.find(p => p.id === "wujiang_halfway")!.spec;
const panel = { empty: false, first: "2024-01-02", last: "2026-12-23", days: 720, no_package: [], failed: {}, gaps: [], pool_days: [], columns: {},
  built_at: null, source_first_day: "2022-01-04", note: "", updating: null, update_error: null, update_last_at: null };
/** 一个自己的模式（第 2 版） */
const mine = (over: Record<string, unknown>) => ({ id: "mine", problems: [], book: null, last_run: null, run_count: 0, running: false, name: spec.name, version: 2,
  versions: [{ version: 2, spec }],
  refs: spec.strategies.map((s, index) => ({ ...s.ref, index, name: presets.find(p => p.id === s.ref.id)!.tactic.name, enabled: true, state: "ok" })), ...over });
const viewOf = (mode: unknown, updating: unknown = null) => ({ presets, examples: [], modes: [mode], indicators: [], tactics: [], running: [], errors: [], panel: { ...panel, updating } });
/** 面板正在补到当天：页面没有回测在跑也会隔 4 秒自己读一次 */
const UPDATING = { active: true, inferred: false, pid: 1, since: null, action: "update", range: null, phase: null, current: null, text: "正在补到最近交易日" };

/** 起一个只装着交易模式页的页面，`at` 是页面里的地址；接口由 `api` 回 */
async function withModesPage(at: string, api: (route: Route) => Promise<unknown>, run: (page: Page) => Promise<void>): Promise<void> {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "modes-page-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)), cacheDir, logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [{ name: "modes-page", configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/modes-page-test")) return next();
        vite.transformIndexHtml("/modes-page-test", fixture).then(body => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
      });
    } }],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    const page: Page = await browser.newPage({ viewport: { width: 1220, height: 850 } });
    page.setDefaultTimeout(12000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.stack ?? e.message));
    await page.route("**/api/**", api);
    await page.goto(server.resolvedUrls!.local[0]! + "modes-page-test?at=" + encodeURIComponent(at));
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

test("模式回测：提交后读到「正在回测」前按钮不放开；这次其实跑起来了就不留「回测没开始」，真没开始才留", { skip: !chrome, timeout: 90000 }, async () => {
  const settings = { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };
  const run = (run_id: string, status: string) => ({ run_id, mode_id: "mine", mode_version: 2, name: spec.name, status,
    started_at: new Date().toISOString(), finished_at: status === "running" ? null : new Date().toISOString(), settings,
    stats: null, capital: null, range: null, trading_days: null, data_as_of: null, refused: null, error: null, notes: [] });
  // 服务端现在的样子：这个模式最近一次回测；提交回测怎么回；读取要不要先卡住；面板在不在补
  // lost = 服务端收到了、跑起来了（最近一次回测变成它），回应没送到；holdOne = 只卡住下一次读取，放行时回的是卡住那一刻的旧状态
  const state: { last: unknown; submit: { status: number; body: unknown; lost?: unknown }; hold: Promise<void> | null; holdOne: Promise<void> | null; updating: unknown } =
    { last: null, submit: { status: 200, body: { run_id: "r1", status: "running" } }, hold: null, holdOne: null, updating: null };
  let submits = 0, heldReads = 0;
  const current = () => viewOf(mine({ last_run: state.last, run_count: state.last ? 1 : 0 }), state.updating);
  const api = async (route: Route) => {
    const req = route.request();
    if (!req.url().endsWith("/view/tactics")) return route.fulfill({ json: {} });
    if (req.method() === "POST") {
      if (req.postDataJSON()?.action === "mode_run") {
        submits += 1;
        if (state.submit.lost) { state.last = state.submit.lost; return route.abort("connectionreset"); }
        return route.fulfill({ status: state.submit.status, json: state.submit.body });
      }
      return route.fulfill({ json: {} });
    }
    if (state.holdOne) {
      const wait = state.holdOne, stale = current();
      state.holdOne = null; heldReads += 1;
      await wait;
      // 这次读取多半已经被页面掐掉了：回不回得去都行
      return route.fulfill({ json: stale }).catch(() => undefined);
    }
    if (state.hold) { heldReads += 1; await state.hold; }
    return route.fulfill({ json: current() });
  };
  await withModesPage("/modes?m=mine&pane=history", api, async (page) => {
    const overview = page.locator(".md-overview");
    const runButton = page.getByRole("button", { name: "回测", exact: true });
    await runButton.waitFor();
    assert.equal(await runButton.isDisabled(), false);
    assert.match(await overview.innerText(), /还没回测过/);

    // 一、提交成了：读到新状态之前（这里把读取卡住）按钮一直是「提交中」、点不动，不会再发第二次
    let release!: () => void;
    state.hold = new Promise<void>(r => { release = r; });
    await runButton.click();
    const waiting = page.getByRole("button", { name: "提交中", exact: true });
    await waiting.waitFor();
    for (let i = 0; i < 40 && !heldReads; i++) await page.waitForTimeout(50);
    assert.ok(heldReads > 0, "提交的回应到了，页面正在读新状态");
    assert.equal(submits, 1);
    assert.equal(await waiting.isDisabled(), true, "读到新状态之前按钮不放开");
    assert.equal(await runButton.count(), 0);
    state.last = run("r1", "running");
    state.hold = null; release();
    const running = page.getByRole("button", { name: "回测中", exact: true });
    await running.waitFor();
    assert.equal(await running.isDisabled(), true);
    assert.equal(submits, 1, "从点下去到显示「回测中」只提交了一次");

    // 这次跑完（这里用「已取消」当终态：不用造统计）
    state.last = run("r1", "cancelled");
    await runButton.waitFor();
    assert.match(await overview.innerText(), /上次回测已取消/);

    // 二、提交被拒，说的是「正在回测」，而它确实在跑（别处点过、或上一次的回应丢了）：跑完后不留「回测没开始」
    state.submit = { status: 409, body: { error: "这个模式正在回测，等它跑完再来" } };
    state.last = run("r2", "running");
    await runButton.click();
    await running.waitFor();
    state.last = run("r2", "cancelled");
    await runButton.waitFor();
    assert.equal(submits, 2);
    assert.doesNotMatch(await overview.innerText(), /回测没开始/, "已经跑过的这次，不再说它没开始");

    // 三、真没开始（名额满了）：这句留着，可以再点
    state.submit = { status: 429, body: { error: "同时回测的任务太多，等一会儿再试" } };
    await runButton.click();
    await page.getByText("回测没开始：同时回测的任务太多，等一会儿再试").waitFor();
    assert.equal(await runButton.isDisabled(), false, "没开始的可以再点");
    assert.equal(submits, 3);

    // 四、页面上是旧状态（别处跑完过一次，这页还没读到），这次又真没开始：不能因为读回来「最近一次回测换了」就当它跑起来了、把这句清掉
    state.last = run("r3", "cancelled");
    state.submit = { status: 429, body: { error: "全站的回测名额这会儿都在用，等其中一个跑完（或取消一个）再来" } };
    await runButton.click();
    const full = page.getByText("回测没开始：全站的回测名额这会儿都在用，等其中一个跑完（或取消一个）再来");
    await full.waitFor();
    await page.waitForTimeout(400);
    assert.equal(await full.count(), 1, "读回来最近一次回测换了，这次也还是没开始");
    assert.equal(await runButton.isDisabled(), false);

    // 五、回应没收到（断网、超时），服务端其实已经跑起来了：读回来看到它在跑，不说没开始，跑完也不说
    state.submit = { status: 200, body: {}, lost: run("r4", "running") };
    await runButton.click();
    await running.waitFor();
    assert.equal(submits, 5);
    assert.doesNotMatch(await overview.innerText(), /回测没开始/);
    state.last = run("r4", "cancelled"); state.updating = UPDATING;
    await runButton.waitFor();
    assert.doesNotMatch(await overview.innerText(), /回测没开始/);

    // 六、提交之前发出、还在路上的那次读取（它看不到这次回测）不算数：不等它，它晚到了也不把页面翻回旧状态
    let letGo!: () => void;
    const before = heldReads;
    state.holdOne = new Promise<void>(r => { letGo = r; });
    for (let i = 0; i < 120 && heldReads === before; i++) await page.waitForTimeout(50);
    assert.equal(heldReads, before + 1, "有一次读取卡在路上");
    state.submit = { status: 200, body: { run_id: "r5", status: "running" } };
    state.last = run("r5", "running");
    await runButton.click();
    await running.waitFor();
    letGo();
    await page.waitForTimeout(400);
    assert.equal(await running.count(), 1, "旧的那次读取回来，页面还是「回测中」");
    state.last = run("r5", "cancelled");
    await runButton.waitFor();
    assert.equal(submits, 6);
  });
});

test("每日模拟：改了规则或记账设置、账本还没重算出来时写明还是原来那本，就地重记；重算出来这句就没了", { skip: !chrome, timeout: 90000 }, async () => {
  const book = (over: Record<string, unknown>) => ({ enabled: true, start: "2026-12-01", capital: 500000, commission_bps: 2.5, slippage_pct: 0.1, enabled_at: "2026-12-01T09:00:00.000Z",
    mode_version: 1, as_of: "2026-12-23", days: 17, equity: 200200, day_pnl: 100, total_pnl: 200, total_pnl_pct: 0.1, position_pct: 0, holdings: 0,
    updated_at: "2026-12-23T10:00:00.000Z", error: null, pending: null, notes: [], reset: null, updating: false, ...over });
  // 服务端现在的样子：账本摘要，和取当天账本时带不带「还是原来那本」
  const state: { book: Record<string, unknown>; outdated: unknown } = {
    book: book({ pending: "今天的分钟线、龙虎榜还在取，取完面板要把今天重算一遍；账本和次日计划等它结束再记" }),
    outdated: { mode_version: 1, settings: true },
  };
  const writes: string[] = [];
  const api = async (route: Route) => {
    const req = route.request();
    if (!req.url().endsWith("/view/tactics")) return route.fulfill({ json: {} });
    const action = req.method() === "POST" ? req.postDataJSON()?.action : null;
    if (action === "mode_book_get") {
      return route.fulfill({ json: { book: state.book, dates: [], date: null, sim: null, steps: [], step: null, calendar: [], full_dates: [],
        ...(state.outdated ? { outdated: state.outdated } : {}) } });
    }
    if (action === "mode_book_refresh") {
      writes.push(action);
      // 服务端收到后开始重记：摘要先标成正在记
      state.book = book({ updating: true });
      return route.fulfill({ json: { ok: true, view: viewOf(mine({ book: state.book })) } });
    }
    if (action) return route.fulfill({ json: {} });
    return route.fulfill({ json: viewOf(mine({ book: state.book })) });
  };
  await withModesPage("/modes?m=mine&pane=daily", api, async (page) => {
    const main = page.locator("#trading-mode");
    const note = page.getByText("下面这本账还是按第 1 版规则和改之前的资金、费率、开始记账日记的，模式已经改到第 2 版，新的还没算出来。");
    await note.waitFor();
    assert.match(await main.innerText(), /新的还没算出来。今天的分钟线、龙虎榜还在取/, "为什么还没算，接在同一句后面");
    const again = page.getByRole("button", { name: "记到最近交易日", exact: true }).first();
    assert.equal(await again.isDisabled(), false);

    // 就地重记：正在记的时候这句让位给「正在逐日记账」
    await again.click();
    await page.getByText("正在逐日记账，记完这里自动更新。").waitFor();
    assert.deepEqual(writes, ["mode_book_refresh"]);
    assert.equal(await note.count(), 0);

    // 重算出来了：账本是第 2 版的，服务端不再标，页面上也没有这句
    state.outdated = null;
    state.book = book({ mode_version: 2, updated_at: "2026-12-24T10:00:00.000Z" });
    await page.getByText("正在逐日记账，记完这里自动更新。").waitFor({ state: "detached" });
    assert.doesNotMatch(await main.innerText(), /还是按|新的还没算出来/);
  });
});
