// 个股抽屉的正文和图表库按需加载：在真浏览器里点股票，代码没到时抽屉先出来（能关、能去整页），正文和图后到；到过一次以后再点直接就是正文。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && fs.existsSync(p));

const PAGE = `<!doctype html><html data-theme="dark"><body><div id="root"></div><script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import "/src/index.css";
import { QueryProvider } from "/src/verticals/finance/lib/query/Provider.tsx";
import { AiPageProvider } from "/src/core/ai/pageContext.tsx";
import { StockDrawer } from "/src/verticals/finance/components/StockDrawer.tsx";
import { openStock } from "/src/verticals/finance/lib/stockDrawer.ts";
const h = React.createElement;
const stock = (code, name) => h("button", { type: "button", "data-stock-link": code, onClick: () => openStock(code, { name }) }, name);
// 记下「占位」出现过几次：第二次点开不该再有
window.waits = 0;
new MutationObserver(() => { if (document.querySelector('[data-stock-drawer] [aria-label="正在打开"]')) window.waits += 1; }).observe(document, { childList: true, subtree: true });
const Page = () => h(AiPageProvider, null, stock("600001", "样本甲"), stock("600002", "样本乙"), h(StockDrawer));
const router = createMemoryRouter([{ path: "*", element: h(Page) }]);
createRoot(document.getElementById("root")).render(h(QueryProvider, null, h(RouterProvider, { router })));
</script></body></html>`;

const bars = Array.from({ length: 70 }, (_, i) => {
  const date = new Date(Date.UTC(2026, 8, 1) + i * 86_400_000).toISOString().slice(0, 10);
  return { date, open: 10 + i / 10, high: 10.6 + i / 10, low: 9.8 + i / 10, close: 10.4 + i / 10, volume: 1000 + i };
});

test("点股票：抽屉先出来、正文后到、图最后到；再点别的股票直接就是正文", { skip: !chrome, timeout: 180_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-drawer-lazy-"));
  const server = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), cacheDir: path.join(tmp, "vite"), logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, open: false }, plugins: [{
      name: "drawer-test-page",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url?.split("?")[0] !== "/drawer-test") return next();
          vite.transformIndexHtml("/drawer-test", PAGE).then((body) => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
        });
      },
    }] });
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let browser;
  try {
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    await server.listen();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(30_000);
    // 走势区盘中默认「分时」、其余时间默认「日 K」；这里看的是日 K，把页面的时钟定在收盘后，免得交易时段跑就挂
    await page.clock.setFixedTime(new Date("2026-12-10T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/view/stock_daily") return route.fulfill({ json: { code: url.searchParams.get("symbol"), bars, source: "合成日线", fetched_at: new Date().toISOString(), gaps: [] } });
      return route.fulfill({ status: 503, json: { error: "unavailable", message: "测试接口暂不可用" } });
    });
    // 正文、图表库的代码先扣住，放行才给
    const gate = () => { let open = () => {}; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
    const body = gate(), charts = gate();
    await page.route("**/StockDrawerBody.tsx*", async (route) => { await body.wait; await route.continue(); });
    await page.route("**/echartsCore.ts*", async (route) => { await charts.wait; await route.continue(); });

    await page.goto(server.resolvedUrls!.local[0]! + "drawer-test");
    const drawer = page.locator("[data-stock-drawer]");
    await page.getByRole("button", { name: "样本甲" }).click();
    // 代码还没到：抽屉已经在，写着名称和代码，能关，页脚的研究入口、整页都能用
    await drawer.getByRole("heading", { name: "样本甲" }).waitFor();
    await drawer.getByText("600001", { exact: true }).waitFor();
    await drawer.getByRole("status", { name: "正在打开" }).waitFor();
    for (const name of ["多空辩论", "深度研究"]) assert.match(await drawer.getByRole("link", { name }).getAttribute("href") ?? "", /symbol=600001/);
    await drawer.getByRole("button", { name: "完整个股页" }).waitFor();
    await drawer.getByRole("button", { name: /关闭个股抽屉/ }).click();
    await drawer.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "样本甲" }).click();
    await drawer.getByRole("status", { name: "正在打开" }).waitFor();

    // 正文到了、图表库还没到：读数和图框先出来，画布还没有
    body.open();
    await drawer.getByRole("region", { name: "走势" }).getByText("17.30", { exact: true }).waitFor();
    assert.equal(await drawer.getByRole("status", { name: "正在打开" }).count(), 0);
    assert.equal(await drawer.locator("canvas").count(), 0);
    charts.open();
    await drawer.locator("canvas").first().waitFor();

    // 代码已经在手：点另一只，直接就是正文，不再出现占位
    const waits = await page.evaluate(() => (window as unknown as { waits: number }).waits);
    await page.getByRole("button", { name: "样本乙" }).click();
    await drawer.getByRole("heading", { name: "样本乙" }).waitFor();
    await drawer.locator("canvas").first().waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { waits: number }).waits), waits);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
