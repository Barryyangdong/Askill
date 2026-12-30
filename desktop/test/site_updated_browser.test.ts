// 页面开着的时候更新了版本：点进还没下过的那一页，旧文件已经没了。认得出来就自己重开一次，不让人看到出错页；
// 断网、服务没起来的照常显示出错页，不来回刷新。真的打开打包好的页面看。
import assert from "node:assert/strict";
import test from "node:test";

import { ready, withBuiltSite } from "./helpers/built_site.ts";

const TITLE = "这个页面暂时无法显示";
const NEW_ENTRY = "/assets/index-NEWBUILD.js";
/** 出错页哪怕只闪一下也记下来 */
const watchForErrorPage = () => {
  new MutationObserver(() => { if (document.body?.innerText.includes("这个页面暂时无法显示")) console.log("看到出错页"); }).observe(document, { childList: true, subtree: true });
};
const isPage = (url: URL) => !url.pathname.startsWith("/api/") && !url.pathname.includes(".");
/** 这一页的脚本和样式：更新以后文件名一起换 */
const MENTORS = /\/assets\/Distillation-[^/]+\.(js|css)/;

interface Route { fulfill(o: object): Promise<void>; abort(): Promise<void> }

/** 开着复盘页，版本变成 change 那样以后点进游资 */
async function goToMentors(browser: any, base: string, change: (page: any) => Promise<void>) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 844 } })).newPage();
  page.setDefaultTimeout(30_000);
  await page.addInitScript(watchForErrorPage);
  await page.route("**/api/**", (route: Route) => route.fulfill({ status: 503, json: { error: "unavailable", message: "测试接口暂不可用" } }));
  await page.goto(`${base}/shortline`, { waitUntil: "domcontentloaded" });
  let opened = 0; let sawError = false;
  page.on("request", (r: { isNavigationRequest(): boolean }) => { if (r.isNavigationRequest()) opened += 1; });
  page.on("console", (m: { text(): string }) => { if (m.text() === "看到出错页") sawError = true; });
  const link = page.locator('a[href="/distillation"]').first();
  await link.waitFor();
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some((e) => /\/assets\/Distillation-/.test(e.name))), false, "点之前这一页的代码不该已经下过，不然试不出来");
  await change(page);
  await link.click();
  return { page, opened: () => opened, sawError: () => sawError };
}
/** 换过版本：网页指向新的入口，旧的那两个文件没了（本机的页面服务对没有的文件回网页，不回 404） */
const updated = async (page: any) => {
  const html = `<!doctype html><div id="root"></div><script type="module" src="${NEW_ENTRY}"></script>`;
  await page.route(isPage, (route: Route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  await page.route(`**${NEW_ENTRY}`, (route: Route) => route.fulfill({ contentType: "text/javascript; charset=utf-8", body: 'document.getElementById("root").textContent = "新版 " + location.pathname;' }));
  await page.route(MENTORS, (route: Route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
};

test("换过版本：自己重开到要去的那一页，出错页一下都不闪", { skip: !ready, timeout: 60_000 }, async () => {
  await withBuiltSite(async ({ base, browser }) => {
    const v = await goToMentors(browser, base, updated);
    await v.page.getByText("新版 /distillation").waitFor();
    assert.equal(v.opened(), 1, "只重开一次");
    assert.equal(v.sawError(), false);
  });
});

test("没换版本、断网、重开过还打不开：照常显示出错页，不来回刷新", { skip: !ready, timeout: 120_000 }, async () => {
  await withBuiltSite(async ({ base, browser }) => {
    const gone = (page: any) => page.route(MENTORS, (route: Route) => route.fulfill({ status: 404, body: "" }));
    const cases: [string, (page: any) => Promise<void>][] = [
      ["没换版本", gone],
      ["断网", async (page) => { await gone(page); await page.route(isPage, (route: Route) => route.abort()); }],
      ["这个新版本已经重开过一次", async (page) => { await updated(page); await page.evaluate((entry: string) => sessionStorage.setItem("askill-reopened-for", entry), NEW_ENTRY); }],
    ];
    for (const [name, change] of cases) {
      const v = await goToMentors(browser, base, change);
      await v.page.getByText(TITLE).first().waitFor();
      await v.page.waitForTimeout(500);
      assert.equal(v.opened(), 0, `${name}：没有重开`);
      await v.page.context().close();
    }
  });
});
