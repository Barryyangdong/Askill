// AI 侧栏第一次用到才取代码：没打开时不取；⌘J 打开后焦点进输入框、关上还给原来的地方；页面放进来的文字不丢；刷新前就开着的不抢焦点。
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
import "/src/index.css";
import { AiPageProvider, useAiDraft, useAiPage } from "/src/core/ai/pageContext.tsx";
import { AiDockGate, AiDockTrigger, AiDockWaiting } from "/src/core/ai/AiDockEntry.tsx";
import { preloadable } from "/src/core/lib/preloadable.tsx";
const h = React.createElement;
const Dock = preloadable(() => import("/src/core/ai/AiDock.tsx").then((m) => () => h(m.AiDock, {
  configured: true, send: async () => "", copy: { trigger: "AI", panel: "助手", placeholder: "问这一页", notice: "说明" } })));
function Page() {
  useAiPage({ key: "p1", title: "样例页", context: "正文" });
  const draft = useAiDraft();
  return h(React.Fragment, null, h(AiDockTrigger, { label: "AI" }), h("button", { type: "button", onClick: () => draft("帮我看看这一段") }, "放文字"),
    h(AiDockGate, null, h(Dock, { fallback: h(AiDockWaiting), failed: h(AiDockWaiting, { failed: true }) })));
}
createRoot(document.getElementById("root")).render(h(AiPageProvider, null, h(Page)));
</script></body></html>`;

test("AI 侧栏用到才取：⌘J、按钮、页面放进来的文字都能打开它，焦点有去有回", { skip: !chrome, timeout: 180_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-dock-lazy-"));
  const server = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), cacheDir: path.join(tmp, "vite"), logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, open: false }, plugins: [{
      name: "dock-test-page",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url?.split("?")[0] !== "/dock-test") return next();
          vite.transformIndexHtml("/dock-test", PAGE).then((body) => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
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
    let asked = 0;
    await page.route("**/core/ai/AiDock.tsx*", async (route) => { asked += 1; await route.continue(); });
    const url = server.resolvedUrls!.local[0]! + "dock-test";
    const trigger = page.getByRole("button", { name: "AI", exact: true });
    const input = page.getByPlaceholder("问这一页");
    const focused = () => page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
    await page.goto(url);
    await trigger.waitFor();
    assert.equal(asked, 0, "没打开就不取侧栏的代码");
    await trigger.focus();
    await page.keyboard.press("ControlOrMeta+j");
    await input.waitFor();
    await focused();
    assert.equal(asked, 1);
    await page.keyboard.press("ControlOrMeta+j");
    await input.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.textContent === "AI");

    // 刷新前开着：照样开着，但不抢焦点
    await trigger.click();
    await input.waitFor();
    await page.reload();
    await input.waitFor();
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BODY");
    await page.getByRole("button", { name: "关闭 AI 侧栏" }).click();

    // 从没打开过时，页面放文字进来：侧栏打开、文字填好
    await page.reload();
    await page.getByRole("button", { name: "放文字" }).click();
    await input.waitFor();
    assert.equal(await input.inputValue(), "帮我看看这一段");
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
