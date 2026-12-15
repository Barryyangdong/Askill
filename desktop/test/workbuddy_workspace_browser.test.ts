import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const executablePath = [
  process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome",
  "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(file => file && fs.existsSync(file));

test("普通开页不启动模型，WorkBuddy 授权期间可以浏览，真实探测后在原标签保存", {
  skip: !executablePath, timeout: 120_000,
}, async _t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-workbuddy-ui-"));

  const server = await createServer({
    root, cacheDir, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });

  await server.listen();
  const origin = new URL(server.resolvedUrls!.local[0]!).origin;
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  
    page.setDefaultTimeout(15_000);
    const id = "58593b4b-8481-45b1-91a5-5d14309f6cc7";
    let ready = false, polls = 0, probes = 0;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname.endsWith("/handoff")) {
        assert.deepEqual(route.request().postDataJSON(), { action: "claim", id });
        polls++;
        return route.fulfill({ json: { state: ready ? "verified" : "waiting" } });
      }
      if (url.pathname === "/api/local-agents") return route.fulfill({ json: [{ provider: "cli-codebuddy", available: true }] });
      if (url.pathname === "/api/llm-probe") {
        probes++;
        assert.equal(ready, true);
        assert.equal(route.request().postDataJSON().llm.provider, "cli-codebuddy");
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    });
    await page.goto(origin + "/watch");
    await page.getByRole("heading", { name: "盯盘", level: 1, exact: true }).waitFor();
    assert.equal(polls, 0);
    assert.equal(probes, 0);
    await page.goto(origin + "/watch#workbuddy=" + id);
    await page.getByLabel("WorkBuddy 接入进度").waitFor();
    await page.locator('a[href="/settings"]').first().click();
    await page.getByRole("heading", { name: "接入 AI", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("vr-llm")), null);
    ready = true;
    await page.getByText(/WorkBuddy 已通过真实连接测试并保存/).waitFor();
    assert.equal(probes, 1);
    assert.equal(new URL(page.url()).pathname, "/settings");
    assert.equal(JSON.parse((await page.evaluate(() => localStorage.getItem("vr-llm")))!).source.provider, "cli-codebuddy");
    assert.equal(browser.contexts()[0].pages().length, 1);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
