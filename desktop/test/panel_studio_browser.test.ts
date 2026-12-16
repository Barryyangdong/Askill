import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { defaultLockConfig } from "../src/verticals/finance/shortline/watch/lockdown.ts";
import { LOCAL_KEYS } from "../src/verticals/finance/shortline/watch/storage.ts";
import type { LayoutsView } from "../src/verticals/finance/shortline/watchTypes.ts";

const executablePath = [
  process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(file => file && fs.existsSync(file));
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/shortline-2026-10-09.json", import.meta.url), "utf8"));

/** 只替换网络边界。模版和偏好保存在测试进程里，重载时页面必须从接口读回。 */
function studioService(origin: string) {
  const layouts: LayoutsView = {
    schema: 2, cols: 24, default_id: "builtin", limits: { layouts: 20, items: 80, doc_bytes: 262144, name: 30 },
    layouts: [{ id: "builtin", name: "默认模版", builtin: true, version: 1, updated_at: null, doc: { items: [] } }],
  };
  const writes: string[] = [];
  const prefs = new Map<string, { revision: number; value: unknown }>();
  const route = async (r: import("playwright-core").Route) => {
    const req = r.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return r.abort();
    if (!url.pathname.startsWith("/api/")) return r.continue();
    const uri = url.pathname.slice(4);
    const body = req.postDataJSON() ?? {};
    const conflict = () => r.fulfill({ status: 409, json: { error: "conflict", message: "版本不符" } });
    if (uri === "/view/shortline_watch_layouts") {
      if (req.method() === "POST") {
        writes.push(body.action);
        const stored = layouts.layouts.find(l => l.id === body.id);
        if (body.action === "save" && body.id && !stored?.builtin) {
          if (body.version !== stored?.version) return conflict();
          const next = { id: body.id, name: body.name, builtin: false, version: (stored?.version ?? 0) + 1, updated_at: null, doc: body.doc };
          if (stored) Object.assign(stored, next);
          else layouts.layouts.push(next);
        } else if (body.action === "set_default" && stored) layouts.default_id = stored.id;
        else return conflict();
      }
      return r.fulfill({ json: layouts });
    }
    if (uri.startsWith("/preferences/")) {
      const entry = prefs.get(uri) ?? { revision: 0, value: null };
      if (req.method() === "POST") {
        if (entry.revision !== body.revision) return conflict();
        prefs.set(uri, { revision: entry.revision + 1, value: body.value });
      }
      return r.fulfill({ json: prefs.get(uri) ?? entry });
    }
    if (uri === "/ledger") return r.fulfill({ json: { records: { watch: [] }, issues: {}, kinds: {}, labels: { fields: {}, enums: {} } } });
    if (uri === "/view/shortline_watch_lock") return r.fulfill({ json: {
      config: defaultLockConfig(), state: { locked: false, pages: {} }, records: [], now: fixture.date + "T02:00:00Z",
    } });
    if (uri === "/view/shortline_watch") return r.fulfill({ json: {
      date: fixture.date, quote_day: fixture.date, clock: "10:00:00", phase: "morning", phase_label: "上午连续竞价",
      detecting: true, trading_day: true, poll_ms: 60000, alerts: [], notes: [], source: "合成行情",
      rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, holdings: [], watchlist: [], bigcap: null, turnover: null, ladder: null,
    } });
    if (uri.startsWith("/page/shortline")) {
      const blocks = Object.keys(body.blockArgs ?? { emotion: {} }).filter(id => fixture[id]).map(id =>
        ({ id, status: "ok", envelope: { extra: { result: fixture[id] } } }));
      return r.fulfill({ json: { context: { review_date: fixture.date }, blocks } });
    }
    return r.fulfill({ status: 503, json: { error: "unavailable", message: "测试接口暂不可用" } });
  };
  return { route, layouts, writes, review: () => prefs.get("/preferences/panel-order") };
}

test("盯盘与市场复盘自定义面板：拖动不挤位、跨屏置顶、窄屏指定位置、撤销和保存重载", {
  skip: !executablePath, timeout: 150_000,
}, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-panel-studio-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let server, browser;
  try {
    server = await createServer({
      root, cacheDir, logLevel: "error", server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, open: false },
      // Chrome 结束时仍可能发出预取，不能从 Vite 代理转给真实工作台。
      plugins: [{ name: "panel-studio-offline", configureServer(vite) {
        vite.middlewares.use("/api", (_req, res) => res.writeHead(503).end());
      } }],
    });
    await server.listen();
    const origin = new URL(server.resolvedUrls!.local[0]!).origin;
    const service = studioService(origin);
    browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.route("**/*", service.route);

    const dialog = page.getByRole("dialog", { name: / · 自定义面板$/ });
    const canvas = dialog.locator(".ps-canvas");
    const rows = dialog.locator(".ps-list .ps-row");
    const names = () => rows.locator(".ps-name span").allTextContents() as Promise<string[]>;
    const action = (name: string) => dialog.getByRole("button", { name, exact: true });
    const open = async (title: string) => {
      await page.getByRole("button", { name: "自定义面板", exact: true }).first().click();
      await page.getByRole("dialog", { name: title + " · 自定义面板", exact: true }).waitFor();
      await rows.first().waitFor();
    };
    const close = async (name: string) => {
      await action(name).click();
      await dialog.waitFor({ state: "hidden" });
    };
    const pinLast = async (order: string[]) => {
      const last = order.at(-1)!;
      const search = dialog.getByLabel("搜索面板", { exact: true });
      await search.fill(last);
      await action("置顶" + last).click();
      await search.clear();
      const pinned = [last, ...order.slice(0, -1)];
      assert.deepEqual(await names(), pinned, "从搜索结果一键置顶，原有面板保持相对顺序");
      return pinned;
    };
    const checkOverview = async (order: string[]) => {
      await action("全局排序").click();
      const cards = canvas.locator(".ps-overview .ps-preview-card");
      await cards.last().waitFor();
      assert.deepEqual(await cards.locator("strong").allTextContents(), order);
      // 首卡的左半边是插到它前面。两端都在视野内，整段手势无需滚动。
      assert.ok(await canvas.evaluate((el: HTMLElement) => el.scrollHeight <= el.clientHeight));
      await cards.last().dragTo(cards.first(), { targetPosition: { x: 12, y: 16 } });
      const expected = [order.at(-1), ...order.slice(0, -1)];
      assert.deepEqual(await names(), expected, "全局排序从最后一行拖到首位，清单同步");
      assert.deepEqual(await cards.locator("strong").allTextContents(), expected);
      await action("布局预览").click();
      assert.equal(await canvas.locator("[data-selected] strong").innerText(), order.at(-1));
      assert.deepEqual(await names(), expected);
      await action("撤销").click();
      assert.deepEqual(await names(), order, "切换视图不多占一次撤销");
    };

    await page.goto(origin + "/watch");
    await open("盯盘");
    const initial = await names();
    assert.ok(await dialog.locator(".ps-list").evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight));
    const tiles = canvas.locator(".watch-grid-item");
    const handle = tiles.first().locator("[data-drag-handle]").first();
    await handle.waitFor();
    const positions = () => tiles.evaluateAll((els: HTMLElement[]) => {
      const grid = els[0]!.parentElement!.getBoundingClientRect();
      return els.map(el => {
        const box = el.getBoundingClientRect();
        return [el.dataset.item, box.x - grid.x, box.y - grid.y, box.width, box.height];
      });
    });
    const before = await positions();
    const start = await handle.boundingBox();
    const target = await tiles.nth(1).boundingBox();
    const bounds = await canvas.boundingBox();
    assert.ok(start && target && bounds);
    const destination = canvas.locator(".watch-grid-float strong");
    const drag = async () => {
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height * .75, { steps: 8 });
      await destination.filter({ hasText: /第\s*(?:[2-9]|\d{2,})\s*位/ }).waitFor();
    };
    await drag();
    assert.deepEqual(await positions(), before, "拖过其他卡片只画落点，原卡片的坐标与大小不变");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 3);
    await page.waitForFunction(() => (document.querySelector(".ps-canvas")?.scrollTop ?? 0) > 80);
    assert.deepEqual(await positions(), before, "边缘自动滚动不改排版");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await canvas.evaluate((el: HTMLElement) => el.scrollTop), 0);
    assert.deepEqual(await names(), initial, "Esc 只取消当前手势");
    assert.ok(await action("撤销").isDisabled());
    await drag();
    const slot = Number((await destination.innerText()).match(/\d+/)![0]);
    await page.mouse.up();
    assert.equal((await names())[slot - 1], initial[0], "松手后实际名次与预告一致");
    await action("撤销").click();
    assert.deepEqual(await positions(), before, "一次撤销恢复完整网格");
    await checkOverview(initial);
    assert.deepEqual(await positions(), before);
    await rows.last().locator(".ps-hide").click();
    assert.deepEqual(await names(), initial.slice(0, -1));
    await action("面板库").click();
    await dialog.getByLabel("搜索面板", { exact: true }).fill(initial.at(-1)!);
    await action("添加" + initial.at(-1)).click();
    await dialog.getByRole("button", { name: /^已选面板/ }).click();
    const restored = await names();
    assert.ok(restored.includes(initial.at(-1)!));
    await action("一键精简").click();
    assert.ok((await names()).length < initial.length);
    const showDeck = dialog.getByRole("checkbox", { name: "显示首屏速览" });
    assert.equal(await showDeck.isChecked(), false);
    await action("撤销").click();
    assert.equal(await showDeck.isChecked(), true);
    assert.deepEqual(await names(), restored, "精简前的首屏显示和面板顺序一起恢复");
    await close("取消");
    assert.deepEqual(service.writes, [], "取消不创建副本");

    const lastId = before.at(-1)![0];
    const sourcePanel = page.locator(`[data-watch-panel="${lastId}"]`);
    await sourcePanel.getByRole("button", { name: /^编排/ }).click();
    await dialog.waitFor();
    assert.equal(await dialog.locator(".ps-identity strong").textContent(), initial.at(-1));
    assert.deepEqual(await names(), initial);
    const pinned = await pinLast(initial);
    await action("置底").click();
    assert.deepEqual(await names(), initial);
    await action("撤销").click();
    assert.deepEqual(await names(), pinned);
    await close("保存布局");
    await page.waitForFunction((id: string) => {
      const r = document.querySelector(`[data-watch-panel="${id}"]`)?.getBoundingClientRect();
      return r && r.top >= 0 && r.top < window.innerHeight;
    }, lastId);
    assert.deepEqual(service.writes, ["save", "set_default"]);
    const saved = service.layouts.layouts[1]!;
    assert.equal(saved.id, service.layouts.default_id);
    assert.equal(saved.doc.items.find(item => item.x === 0 && item.y === 0)?.i, before.at(-1)![0]);
    await page.evaluate((key: string) => localStorage.removeItem(key), LOCAL_KEYS.templates);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await open("盯盘");
    assert.deepEqual(await names(), pinned);
    await close("取消");
    assert.equal(await page.locator(".watch-capture .watch-grid-item").first().getAttribute("data-item"), before.at(-1)![0]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + "/shortline?date=" + fixture.date);
    await open("市场复盘");
    const review = await names();
    const lastPanel = await rows.last().getAttribute("data-sort-id");
    const revision = service.review()?.revision ?? 0;
    await checkOverview(review);
    await rows.last().locator(".ps-name").press("Home");
    assert.deepEqual(await names(), [review.at(-1), ...review.slice(0, -1)]);
    await action("撤销").click();
    assert.deepEqual(await names(), review);
    const arranged = await pinLast(review);
    await close("保存布局");
    assert.equal(service.review()?.revision, revision + 1);
    assert.equal(await page.locator(".feed-chapter [data-panel]").first().getAttribute("data-panel"), lastPanel);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await open("市场复盘");
    assert.deepEqual(await names(), arranged, "换窄屏后也从偏好读回相同布局");
    assert.ok(await dialog.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
    await rows.first().locator(".ps-name").click();
    const to = Math.floor(arranged.length / 2);
    await dialog.getByLabel("移到第几位").selectOption({ index: to });
    const moved = arranged.slice(1);
    moved.splice(to, 0, arranged[0]!);
    assert.deepEqual(await names(), moved);
    await action("撤销").click();
    assert.deepEqual(await names(), arranged);
    await action("重做").click();
    assert.deepEqual(await names(), moved);
    await close("取消");
    await open("市场复盘");
    assert.deepEqual(await names(), arranged);
    assert.equal(service.review()?.revision, revision + 1, "取消没有写入偏好");
    await close("取消");

    // 章节深链初始就滚出了页头，在目录上直接打开编辑器，无需先回顶。
    await page.goto(origin + "/shortline/history?date=" + fixture.date);
    await page.locator(".feed-bar[data-stuck]").getByRole("button", { name: "自定义面板" }).click();
    await page.getByRole("dialog", { name: "历史与统计 · 自定义面板" }).waitFor();
    await action("一键精简").click();
    await close("保存布局");
    await page.goto(origin + "/shortline/themes?date=" + fixture.date);
    await open("题材复盘");
    await action("一键精简").click();
    await close("保存布局");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
