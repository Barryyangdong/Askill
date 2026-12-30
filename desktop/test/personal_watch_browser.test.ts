// 专属盯盘在真浏览器里走一遍：没有规则时看说明和示例 → 三步新建 → 看这一天的经过、点回某一刻 → 调整、停止；
// 盯盘页上的那一条能点回那一刻；别的页面上规则刚满足时弹一张提示，看过就不再弹；同时开着两个标签页时两边都弹，一边关掉另一边跟着收起。
// 接口全部在浏览器里拦下来给假数据。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/chromium",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p => p && fs.existsSync(p));
const fixture = `<!doctype html><html lang="zh-CN" data-theme="paper"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<div id="root" style="padding:12px"></div>
<script type="module">
import "/src/index.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryProvider } from "/src/verticals/finance/lib/query/Provider.tsx";
import { PersonalWatch } from "/src/verticals/finance/pages/PersonalWatch.tsx";
import { PersonalStrip } from "/src/verticals/finance/shortline/personal/PersonalStrip.tsx";
import { PersonalAlerts } from "/src/verticals/finance/shortline/personal/PersonalAlerts.tsx";
const h=React.createElement;
const body=location.search.includes("strip")?h(PersonalStrip,{day:"2026-12-18"}):location.search.includes("alerts")?h(PersonalAlerts):h(PersonalWatch);
createRoot(document.getElementById("root")).render(h(BrowserRouter,null,h(QueryProvider,null,body)));
</script></html>`;

test("专属盯盘：没有规则时先看说明和示例，三步建一条规则，回看这一天、点回某一刻，调整和停止；别的页面上刚满足时提示，看过不再弹，两个标签页都弹", { skip: !chrome, timeout: 120_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-watch-preview-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), cacheDir: tmp, logLevel: "error",
    server: { host: "127.0.0.1", port: 25392, strictPort: false, hmr: false, open: false }, plugins: [{ name: "personal-watch-fixture", configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/watch-test") return next();
        vite.transformIndexHtml("/watch-test", fixture).then(html => { res.setHeader("Content-Type", "text/html"); res.end(html); }).catch(next);
      });
    } }] });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const page = await context.newPage();
    const base = server.resolvedUrls!.local[0]! + "watch-test";
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(9000);
    const date = "2026-12-18";
    const time = (t: string) => date + "T" + t + ":00+08:00";
    const stocks = ["600001", "600002", "600003"].map((code, i) => ({ code, name: "样本" + (i + 1) }));
    const shot = (t: string, met: boolean) => ({ at: time(t), scanned_at: time(t), universe_date: "2026-12-17", met,
      sealed: met ? 1 : 2, sealed_codes: met ? ["600001"] : ["600001", "600004"], theme_total: 12, theme_valid: 12, up: met ? 2 : 1, reason: null,
      stocks: stocks.map((s, i) => ({ ...s, price: i <= (met ? 1 : 0) ? 11 : 9, up: i <= (met ? 1 : 0), sealed: false, last_close: 10, time: t + ":00", source: null, reason: null })) });
    const plan = { name: "昨日跟踪组", id: "abc", version: 1, previous: null, theme: "t", theme_name: "示例题材", codes: stocks.map(s => s.code), min_sealed: 1, min_up: 2, bar: "pct3",
      created_at: time("09:00"), stopped_at: null };
    const data = { today: date, date, dates: [date], live: {}, live_fresh: false, names: { "600001": "样本1", "600004": "样本4" }, notice: null, max_plans: 10, max_codes: 50, universe_date: "2026-12-17" };
    let saved = false;
    /** 手机上那一段用：再多几条规则，题材名有长有短 */
    let more: (typeof plan)[] = [], added: (typeof plan)[] = [];
    const actions: Record<string, unknown>[] = [];
    type Mocked = { request(): { url(): string; method(): string; postDataJSON(): unknown }; fulfill(o: { json: unknown }): Promise<void> };
    const mock = (route: Mocked) => {
      const u = new URL(route.request().url());
      if (!u.pathname.endsWith("/personal_watch")) return route.fulfill({ json: {} });
      const first = shot("10:12", true), lost = shot("10:31", false), close = shot("15:03", false);
      if (u.searchParams.has("catalog")) return route.fulfill({ json: { date: "2026-12-17", as_of: time("15:00"), themes: [
        { code: "u", name: "另一个题材", members: 40, sealed: 0 }, { code: "t", name: "示例题材", members: 12, sealed: 2 }] } });
      if (u.searchParams.has("theme")) return route.fulfill({ json: { theme: "t", name: "示例题材", date: "2026-12-17", stocks } });
      if (u.searchParams.has("summary")) {
        const row = { name: plan.name, id: plan.id, version: 1, theme_name: plan.theme_name, total: 3, min_sealed: 1, min_up: 2, bar: "pct3", sealed: 2, up: 1 };
        // 带日期的是盯盘页上回看那一天；不带的是全站提醒在取：给一件刚发生的事
        return route.fulfill({ json: u.searchParams.get("date")
          ? { today: "2026-12-21", date, rows: [{ ...row, at: close.at, closed: true, first: first.at, lost: lost.at, changed: { at: lost.at, met: false }, met: false },
            { ...row, id: "old", name: "调整前的那版", at: first.at, closed: false, stopped: true, first: first.at, lost: null, met: true }] }
          : { today: date, date, rows: [{ ...row, at: time("10:12"), closed: false, first: first.at, lost: null, met: true,
            events: [{ kind: "first", at: new Date(Date.now() - 4000).toISOString(), met: true, sealed: 1, up: 2 }] }] } });
      }
      if (route.request().method() === "POST") {
        const action = route.request().postDataJSON() as Record<string, unknown>;
        actions.push(action);
        if (action.action === "probe") return route.fulfill({ json: { snapshot: first, overlap: [], names: {} } });
        if (action.action === "names") return route.fulfill({ json: { names: {} } });
        saved = action.action === "save";
        if (saved && more.length) added = [{ ...plan, id: "new", name: String(action.name) }];
      }
      const mine = saved ? [...added, plan, ...more] : [];
      return route.fulfill({ json: { ...data, plans: mine, records: mine.map(plan => ({ date, plan, first, lost, latest: close, close, transitions: [lost], gaps: [], samples: 48, changes: 2, first_span_seconds: 1140 })) } });
    };
    await page.route("**/api/**", mock);
    async function layout(tag: string, width: number) {
      await page.setViewportSize({ width, height: 860 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), tag + " at " + width);
      if (process.env.PERSONAL_SHOTS) await page.screenshot({ path: path.join(process.env.PERSONAL_SHOTS, tag + "-" + width + ".png"), fullPage: true });
    }
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });

    // 还没有规则：说清这是干什么的，示例里的四个时刻点得动
    // 第一次打开要等开发服务器把依赖备好，机器忙的时候不止几秒：单独放宽
    await page.goto(base, { timeout: 60_000 });
    await page.getByRole("heading", { name: "题材起来了，我的票跟上没有？" }).waitFor();
    await button(/10:31\s*不再满足/).click();
    await page.getByText(/题材在走，你的票没跟/).waitFor();
    await layout("intro", 320);

    // 三步新建：一屏一件事，每一步只有一个主按钮
    await button("新建规则").click();
    await page.getByRole("heading", { name: "盯哪个题材？" }).waitFor();
    assert.ok(await button("下一步").isDisabled());
    await page.getByRole("group", { name: "题材", exact: true }).getByRole("button", { name: /示例题材/ }).click();
    await layout("step1", 320);
    await button("下一步").click();
    await page.getByRole("heading", { name: "盯哪些票？" }).waitFor();
    assert.ok(await button("下一步").isDisabled());
    await button("全部加入（3 只）").click();
    await page.getByText("3 / 50 只").waitFor();
    await layout("step2", 320);
    await button("下一步").click();
    await page.getByRole("heading", { name: "两个数同时达到就提醒" }).waitFor();
    await button("题材涨停家数减一").click();
    await button("题材涨停家数减一").click();
    assert.ok(await button("题材涨停家数减一").isDisabled());
    await page.getByRole("group", { name: "名单里的票怎样算跟上" }).getByRole("button", { name: "涨 3% 以上" }).click();
    await button("名单只数加一").click();
    await page.getByLabel("给这条规则起个名字").fill(plan.name);
    await page.getByText("示例题材涨停达到 1 家，同时名单里至少 2 / 3 只涨 3% 以上时提醒").waitFor();
    await layout("step3", 320);
    await layout("step3", 1280);
    await button("开始盯盘").click();

    // 保存后直接看到这条规则今天的样子
    await page.getByText("12-18 收盘").waitFor();
    assert.deepEqual(actions.filter(a => a.action === "save"), [{ action: "save", name: plan.name, theme: "t", codes: plan.codes, min_sealed: 1, min_up: 2, bar: "pct3" }]);
    assert.match(await page.locator(".pw-verdict").innerText(), /收盘未满足/);
    await page.getByText(/今天核对了 48 轮，首次满足维持了 19 分钟，满足和不满足之间变了 2 次/).waitFor();

    // 盯盘页上的那一条：点了回到不再满足的那一刻
    await page.goto(base + "?strip");
    const row = page.getByRole("link", { name: /昨日跟踪组.*10:12.*10:31/ });
    assert.equal(await row.getAttribute("href"), "/watch/personal?day=" + date + "&plan=abc&event=lost");
    // 收盘前就停掉的那一版写「已停止」，不把停之前的「已满足」当成结论
    assert.match(await page.getByRole("link", { name: /调整前的那版/ }).innerText(), /调整前的那版\s*已停止/);
    assert.doesNotMatch(await page.getByRole("link", { name: /调整前的那版/ }).innerText(), /已满足/);

    // 从提醒点进来：先看首次满足那一刻，再点到不再满足，说清差在哪
    await page.goto(base + "?plan=abc&day=" + date + "&event=first");
    await page.getByText("10:12:00 那一刻").waitFor();
    assert.match(await page.locator(".pw-verdict").innerText(), /首次满足/);
    await button(/10:31\s*不再满足/).click();
    await page.getByText("10:31:00 那一刻").waitFor();
    await page.getByText(/和首次满足时（10:12）比：题材涨停 1 → 2 家，名单里涨 3% 以上的 2 → 1 只。样本2不再涨 3% 以上。/).waitFor();
    for (const w of [1280, 768, 390, 320]) await layout("board", w);
    await button("回到最后").click();
    await page.getByText("12-18 收盘").waitFor();

    // 手机上名单在上、内容在下。从一条规则的提醒点进来、在名单里点了哪条，内容都到眼前；几条合成一条的提醒停在名单上
    more = ["短", "名字很长很长的机器人执行器概念题材", "二", "三", "四"].map((theme_name, i) => ({ ...plan, id: "m" + i, name: "另一条" + (i + 1), theme_name }));
    await page.setViewportSize({ width: 390, height: 640 });
    const titleTop = async (name: string) => (await page.getByRole("heading", { name, exact: true }).boundingBox())!.y;
    const inSight = async (name: string, what: string) => { const y = await titleTop(name); assert.ok(y >= 0 && y < 200, `${what}：标题在 ${y}`); };
    const rules = page.getByRole("group", { name: "我的规则" });
    await page.goto(base + "?plan=m4&day=" + date + "&event=first");
    await page.getByText("10:12:00 那一刻").waitFor();
    await inSight("另一条5", "从提醒点进来");
    await page.goto(base + "?plan=m4&day=" + date);
    await page.getByText("12-18 收盘").waitFor();
    assert.equal(await rules.getByRole("button", { name: /另一条5/ }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.ok(await titleTop("另一条5") > 400);
    for (let again = 0; again < 2; again++) {
      await rules.getByRole("button", { name: /另一条2/ }).click();
      await page.waitForFunction(() => scrollY > 0);
      await inSight("另一条2", "点名单里的一条");
      await page.evaluate(() => scrollTo(0, 0));
    }
    // 题材名再长，右边那两个数也在框里；两栏时不挪动页面
    for (const width of [320, 390, 1280]) {
      await layout("rules", width);
      assert.deepEqual(await rules.getByRole("button").evaluateAll(list => list.filter(b => [...b.querySelectorAll("span")].some(s => s.getBoundingClientRect().right > b.getBoundingClientRect().right)).map(b => b.textContent)), [], "at " + width);
    }
    await rules.getByRole("button", { name: /另一条3/ }).click();
    await page.getByRole("heading", { name: "另一条3", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => scrollY), 0);
    // 手机上又建了一条：保存完直接看到它
    await page.setViewportSize({ width: 390, height: 640 });
    await button("新建规则").click();
    await page.getByRole("group", { name: "题材", exact: true }).getByRole("button", { name: /示例题材/ }).click();
    await button("下一步").click();
    await button("全部加入（3 只）").click();
    await button("下一步").click();
    await page.getByLabel("给这条规则起个名字").fill("刚建的这条");
    await button("开始盯盘").click();
    await page.getByRole("heading", { name: "刚建的这条", exact: true }).waitFor();
    await page.waitForTimeout(300);
    await inSight("刚建的这条", "刚保存完");
    more = []; added = [];
    await page.setViewportSize({ width: 1280, height: 850 });

    // 开满了：平时不挂提示，点「新建规则」才说怎么换，看完能关掉
    data.max_plans = 1;
    await page.goto(base);
    await page.getByText("在盯 1 / 1 条").waitFor();
    const full = page.getByText("同时能开 1 条，已经开满了。");
    assert.equal(await full.count(), 0);
    await button("新建规则").click();
    assert.match(await full.innerText(), /要盯别的，点「调整」换题材和名单，或者停掉一条再新建；停掉的规则，以前的记录还能看。/);
    await layout("full", 320);
    await button("先不建了").click();
    assert.equal(await full.count(), 0);
    // 从复盘带着名单过来、又开满了：说明自己出来；停掉这条，名单还在，接着新建
    await page.evaluate(() => history.replaceState({ usr: { watchDraft: { name: "昨日首板", origin: "2026-12-17 复盘名单",
      stocks: [{ code: "600002", name: "样本2" }, { code: "600003", name: "样本3" }] } }, key: "draft", idx: 0 }, ""));
    await page.reload();
    await full.waitFor();
    assert.match(await full.innerText(), /停掉一条，就接着用刚带来的 2 只新建；/);
    await button("停止").click();
    await button("确认停止").click();
    await page.getByRole("heading", { name: "盯哪个题材？" }).waitFor();
    await page.getByRole("group", { name: "题材", exact: true }).getByRole("button", { name: /示例题材/ }).click();
    await button("下一步").click();
    await page.getByText("2 / 50 只").waitFor();
    data.max_plans = 10; saved = true;

    // 调整能取消；停止要再确认一次
    await page.goto(base);
    await button("调整").click();
    await page.getByRole("heading", { name: "调整规则" }).waitFor();
    assert.equal(await button("保存").count(), 1);
    await button("取消").click();
    await button("停止").click();
    await page.getByText("停掉后不再提醒，已有的记录会留着。").waitFor();
    await button("确认停止").click();
    await button("新建规则").waitFor();
    assert.deepEqual(actions.at(-1), { action: "stop", id: "abc" });

    // 在别的页面上：规则刚满足，弹一张提示；点了去看那条规则的那一刻；同一件事不弹第二次
    await page.goto(base + "?alerts");
    const card = page.getByRole("status", { name: "专属盯盘提醒" });
    await card.waitFor();
    assert.match(await card.innerText(), /昨日跟踪组 · 条件满足\s+示例题材涨停 1 家，名单 2 \/ 3 只涨 3% 以上/);
    await layout("alert", 320);
    await card.getByRole("button", { name: "去看看" }).click();
    await page.waitForURL(/\/watch\/personal\?plan=abc&event=first$/);
    await page.goto(base + "?alerts");
    await page.waitForTimeout(1500);
    assert.equal(await card.count(), 0);

    // 同时开着两个标签页：两边都弹（眼前那个一定看得到）；在一边关掉，另一边跟着收起，刷新后也不再弹
    const step = async <T>(what: string, run: Promise<T>): Promise<T> => { try { return await run; } catch (e) { throw new Error(what + "：" + (e as Error).message); } };
    await page.evaluate(() => localStorage.removeItem("Askill-pw-alerted"));
    await page.goto(base + "?alerts");
    await step("第一个标签页弹出提示", card.waitFor());
    const other = await context.newPage();
    other.on("pageerror", e => errors.push(e.message));
    other.setDefaultTimeout(9000);
    await other.route("**/api/**", mock);
    await step("打开第二个标签页", other.goto(base + "?alerts"));
    const second = other.getByRole("status", { name: "专属盯盘提醒" });
    await step("第二个标签页也弹出提示", second.waitFor());
    assert.equal(await card.count(), 1);
    await step("在第二个标签页关掉", second.getByRole("button", { name: "关掉这条提醒" }).click());
    await step("第二个标签页的提示收起", second.waitFor({ state: "detached" }));
    await step("第一个标签页的提示跟着收起", card.waitFor({ state: "detached" }));
    await other.goto(base + "?alerts");
    await other.waitForTimeout(1500);
    assert.equal(await second.count(), 0);
    await other.close();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    // 关服务时要是还有没回来的打包请求，esbuild 的常驻子进程会留着，测试通过了进程也退不掉：这里明确停掉它
    await createRequire(import.meta.url)("esbuild").stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
