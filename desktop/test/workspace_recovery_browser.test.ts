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

test("从真实路由恢复台账、用键盘收起助手、打开原日历记录时遵守隐私模式", {
  skip: !executablePath, timeout: 120_000,
}, async t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-recovery-ui-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    root, cacheDir, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  t.after(() => server.close());
  await server.listen();
  const origin = new URL(server.resolvedUrls!.local[0]!).origin;
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let available = false;
  let reads = 0;
  await page.route("**/*", async (route: import("playwright-core").Route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/ledger") {
      reads++;
      if (available) return route.fulfill({ json: { records: { note: [], watch: [] }, labels: { enums: {} }, kinds: {} } });
    }
    if (url.pathname === "/api/view/calendar_objects") return route.fulfill({ json: { records: [
      { id: "criterion-demo", statement: "成本价 23.45 元，持有 300 股", status: "pending", due: "2026-11-27" },
    ] } });
    return route.fulfill({ status: 503, json: { error: "unavailable", message: "测试服务暂不可用" } });
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "盯盘", level: 1, exact: true }).waitFor();
  await page.getByRole("button", { name: "重试台账" }).waitFor();
  assert.equal(reads, 1);
  await page.goto(origin + "/notes");
  await page.getByRole("button", { name: "重试台账" }).waitFor();
  assert.equal(await page.getByRole("tab", { name: "研究记录", exact: true }).count(), 0);
  available = true;
  await page.getByRole("button", { name: "重试台账" }).click();
  await page.getByRole("tab", { name: "研究记录", exact: true, selected: true }).waitFor();
  await page.goto(origin + "/settings");
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole("button", { name: "重新检测", exact: true }).waitFor();
  assert.equal(await page.getByText("本机状态未取得", { exact: true }).count(), 3);
  assert.equal(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth), true);
  // 顶栏工具菜单进入非模态侧栏，Esc 收起后焦点应回到原入口。
  await page.setViewportSize({ width: 1440, height: 900 });
  const trigger = page.getByRole("button", {name: "AI 工具", exact: true});
  await trigger.click();
  const tools = page.getByRole("dialog", {name: "AI 工具", exact: true});
  await tools.getByRole("button", {name: /^(问当前页|AI 对话)/}).click();
  await tools.waitFor({state: "hidden"});
  const dialog = page.locator("#ai-dock");
  await dialog.waitFor();
  // 非模态：焦点进侧栏（没接 AI 时落在「接入 AI」上），但不圈住焦点，Tab 可以回到页面
  await page.waitForFunction(() => document.getElementById("ai-dock")?.contains(document.activeElement));
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "接入 AI");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate((el: HTMLElement) => el === document.activeElement), true);
  await page.setViewportSize(viewport);
  await page.getByRole("tab", { name: "数据与更新", exact: true }).click();
  await page.getByText("美股官方数据（选填）", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "通知", exact: true }).click();
  await page.getByRole("heading", { name: "通知设置" }).waitFor();
  await page.getByRole("link", { name: "查看收件箱" }).click();
  await page.getByRole("heading", { name: "提醒", exact: true }).waitFor();
  await page.goto(origin + "/calendar?kind=criterion&object=criterion-demo&due=2026-11-27");
  const record = page.getByText(/成本价 23\.45 元，持有 300 股/);
  await record.waitFor();
  // 手机顶栏只留标题、交易日和搜索：隐私、主题、密度收进导航抽屉底部（或按 . 键）
  await page.getByRole("button", { name: "打开导航" }).click();
  await page.getByRole("button", { name: "打开隐私模式" }).click();
  await page.keyboard.press("Escape");
  await record.waitFor({ state: "hidden" });
  assert.match(await page.locator("main").innerText(), /成本价 •••• 元，持有 •••• 股/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
