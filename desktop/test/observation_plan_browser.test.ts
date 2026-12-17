import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {createServer} from "vite";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && fs.existsSync(p));

test("观察代码校验、按保存 ID 定位与跨窗口正文冲突", {skip: !chrome, timeout: 120_000}, async t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-observation-ui-"));
  const server = await createServer({root, cacheDir: path.join(tmp, "vite"), logLevel: "error",
    server: {host: "127.0.0.1", port: 0, strictPort: false, hmr: false, open: false}, plugins: [{
      name: "observation-test-page",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          const target = req.url?.split("?")[0];
          if (target !== "/observations" && target !== "/research") return next();
          const module = target === "/research" ? "components/ui/ThesisPanel" : "pages/Observations";
          const component = target === "/research" ? "ThesisPanel" : "Observations";
          const html = '<!doctype html><div id="root"></div><script type="module">' +
            'import React from "react";import {createRoot} from "react-dom/client";import {BrowserRouter} from "react-router-dom";' +
            // 页面里的面板（如后台监测状态）走统一查询层：和应用根一样包上查询客户端
            'import {QueryProvider} from "/src/verticals/finance/lib/query/Provider.tsx";' +
            `import { ${component} as Page } from "/src/verticals/finance/${module}.tsx";` +
            'createRoot(document.getElementById("root")).render(React.createElement(QueryProvider,null,React.createElement(BrowserRouter,null,React.createElement(Page,{symbol:"600002"}))));</script>';
          vite.transformIndexHtml(target, html).then(body => {
            res.setHeader("Content-Type", "text/html"); res.end(body);
          }).catch(next);
        });
      },
    }]});
  const {chromium} = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let browser;
  try {
    browser = await chromium.launch({executablePath: chrome, headless: true, chromiumSandbox: true});
    await server.listen();
    const context = await browser.newContext();
    context.setDefaultTimeout(12_000);
    let revision = 0, failedRead = false, failedSave = false;
    const records: Record<string, unknown>[] = [];
    await context.route("**/api/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/ledger") {
        if (failedRead) { await route.fulfill({ status:503, json:{error:"unavailable",message:"读取失败"} }); return; }
        await route.fulfill({ json: { kinds: { criterion: { properties: {} } }, records: { criterion: records } } });
      } else if (url.pathname === "/api/ledger/criterion") {
        if (failedSave) { await route.fulfill({ status:503, json:{error:"unavailable",message:"未保存"} }); return; }
        const data = route.request().postDataJSON();
        const prev = records.find(r => r.id === data.id);
        if (prev && data.updated_at !== prev.updated_at) {
          await route.fulfill({ status: 400, json: { error: "version_conflict", message: "记录已变更" } }); return;
        }
        const saved = { ...data, id: prev?.id ?? "saved-record", updated_at: String(++revision) };
        if (prev) Object.assign(prev, saved); else records.push(saved);
        await route.fulfill({ json: saved });
      } else if (url.pathname === "/api/view/observation_checks" && route.request().method() === "POST") {
        const payload = route.request().postDataJSON();
        assert.deepEqual(payload, { action: "stop", id: "saved-record" });
        Object.assign(records[0]!, { status: "dropped", updated_at: String(++revision) });
        await route.fulfill({ json: records[0] });
      } else await route.fulfill({ json: {} });
    });
    context.on("page", page => page.on("pageerror", error => t.diagnostic(error.message)));
    const page = await context.newPage();
    const location = server.resolvedUrls!.local[0] + "observations";
    await page.goto(location + "?symbol=600001");
    const submit = page.getByRole("button", {name: "确认建立观察条件"});
    const symbol = page.getByLabel("股票代码");
    await page.clock.setFixedTime(new Date("2026-09-30T02:00:00Z"));
    await symbol.fill("600241");
    await page.getByRole("button", {name:"涨幅达到（≥）"}).click();
    await page.getByLabel("条件阈值").fill("3");
    await page.getByRole("button", {name:"触达后收盘核验"}).click();
    await page.getByRole("button", {name:"下个交易日"}).click();
    const date = page.getByLabel("复核日期");
    assert.equal(await date.inputValue(), "2026-10-08");
    await date.fill("2026-10-13");
    await page.getByLabel("观察什么").fill("核对第二只的读数");
    await page.getByText("如何收到提醒", {exact:true}).click();
    await page.getByText(/最近核对.*全部/).first().waitFor();
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await page.getByText("已恢复草稿").waitFor();
    assert.equal(await symbol.inputValue(), "600241");
    assert.equal(await page.getByLabel("条件阈值").inputValue(), "3");
    assert.equal(await date.inputValue(), "2026-10-13");
    failedSave = true;
    const failed = page.waitForResponse(r => r.url().endsWith("/api/ledger/criterion") && r.status() === 503);
    await submit.click();
    await failed;
    await page.reload();
    await page.getByText("已恢复草稿").waitFor();
    failedSave = false;
    await submit.click();
    await page.getByRole("link", {name:/查看刚保存/}).waitFor();
    assert.equal(records[0]?.symbol, "600241");
    assert.equal(records[0]?.statement, "核对第二只的读数");
    assert.equal(records[0]?.due, "2026-10-13");
    assert.deepEqual(records[0]?.rule, {metric:"pct", operator:"gte", value:3, mode:"close"});
    await page.reload();
    await symbol.waitFor();
    assert.equal(await page.getByLabel("观察什么").inputValue(), "");
    assert.equal(await symbol.inputValue(), "600001");
    records.length = 0;
    await page.setViewportSize({width:1280,height:850});
    await page.evaluate(() => sessionStorage.setItem("askill-draft:local:observation-new:600001::", "旧草稿 600241"));
    await page.reload();
    await page.getByText(/请重新核对股票和条件/).waitFor();
    assert.equal(await page.getByLabel("观察什么").inputValue(), "旧草稿 600241");
    assert.ok(await submit.isDisabled());
    await page.getByRole("button", {name:"我已核对股票和条件"}).click();
    await page.getByRole("button", {name:"放弃草稿",exact:true}).click();
    await page.getByRole("button", {name:"确认放弃草稿"}).click();
    assert.equal(await page.getByLabel("观察什么").inputValue(), "");
    await symbol.fill("???");
    await page.getByLabel("观察什么").fill("第一稿");
    await submit.click();
    await page.getByText("股票代码无效，请核对后再保存。").waitFor();
    assert.equal(await symbol.evaluate(el => el === document.activeElement), true);
    await symbol.fill("600002");
    await submit.click();
    await page.getByRole("link", {name: /查看刚保存/}).click();
    assert.equal(new URL(page.url()).searchParams.get("id"), "saved-record");
    const card = page.locator("#observation-saved-record");
    await card.getByText("600002", {exact: true}).waitFor();
    const other = await context.newPage();
    await other.goto(page.url());
    await other.getByText("第一稿", {exact: true}).waitFor();
    await other.getByRole("button", {name: "编辑正文"}).click();
    await other.getByLabel("编辑观察正文").fill("乙窗口草稿");
    await card.getByRole("button", {name: "编辑正文"}).click();
    await page.getByLabel("编辑观察正文").fill("甲窗口新稿");
    await page.getByRole("button", {name: "保存正文"}).click();
    await card.getByText("甲窗口新稿").waitFor();
    await other.getByRole("button", {name: "保存正文"}).click();
    await other.getByText("甲窗口新稿").waitFor();
    assert.equal(await other.getByLabel("编辑观察正文").inputValue(), "乙窗口草稿");
    await other.reload();
    await other.getByRole("button", {name: "已核对最新记录"}).waitFor();
    assert.equal(await other.getByLabel("编辑观察正文").inputValue(), "乙窗口草稿");
    assert.ok(await other.getByRole("button", {name: "保存正文"}).isDisabled());
    await other.getByRole("button", {name: "已核对最新记录"}).click();
    await other.getByRole("button", {name: "保存正文"}).click();
    await other.getByText("乙窗口草稿", {exact: true}).waitFor();
    await card.getByRole("button", {name: "停止观察"}).click();
    await card.getByText("已停止").waitFor();
    await card.getByText("乙窗口草稿").waitFor();
    failedRead = true;
    await page.goto(server.resolvedUrls!.local[0] + "research");
    await page.getByRole("button", {name: "重试读取"}).waitFor();
    assert.ok(await page.getByRole("button", {name: "写论点"}).isDisabled());
    assert.ok(await page.getByRole("button", {name: "加判据"}).isDisabled());
    failedRead = false;
    await page.getByRole("button", {name: "重试读取"}).click();
    await page.getByRole("button", {name: "加判据"}).click();
    await page.getByRole("button", {name: "保存", exact: true}).waitFor();
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
