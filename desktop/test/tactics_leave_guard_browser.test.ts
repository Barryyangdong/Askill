// 草稿没保存时离开先问一句（LeaveGuard）：在真浏览器里点一遍 —— 换栏目被拦住、留下、放弃离开；同一页换参数不拦；没有改动不拦；
// 草稿面板被藏起来、上面还开着别的顶层弹层时，问话照样看得见、点得动。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p => p && fs.existsSync(p));

const fixture = `<!doctype html><html lang="zh-CN" data-theme="paper"><meta charset="utf-8">
<div id="root" style="margin:12px"></div>
<script type="module">
import "/src/index.css";
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter, RouterProvider, Link, useLocation} from "react-router-dom";
import {LeaveGuard} from "/src/verticals/finance/tactics/LeaveGuard.tsx";
const h = React.createElement;
function Modes() {
  const [dirty, setDirty] = useState(false);
  const [tucked, setTucked] = useState(false);
  const sheet = React.useRef(null);
  const loc = useLocation();
  return h("div", null,
    h("p", {id:"where"}, "在交易模式 " + loc.search),
    h("button", {onClick:() => setDirty(true)}, "改一下"),
    h("button", {onClick:() => setDirty(false)}, "保存"),
    h("button", {onClick:() => setTucked(true)}, "藏起草稿"),
    h("button", {onClick:() => sheet.current.showModal()}, "打开操作弹层"),
    h(Link, {to:"/modes?workspace=tactics"}, "去战法库"),
    h(Link, {to:"/shortline"}, "去复盘"),
    // 战法操作那种弹层：浏览器的顶层弹层，普通遮罩盖不过它
    h("dialog", {ref:sheet, "aria-label":"战法操作"}, h(Link, {to:"/shortline"}, "从弹层离开")),
    // 草稿面板：人在战法库挑战法时整块藏起来，问话就挂在这里面
    h("div", {style:{display: tucked ? "none" : "block"}}, h("p", null, "草稿面板"), h(LeaveGuard, {when:dirty, what:"模式草稿"})));
}
const router = createMemoryRouter([
  {path:"/modes", element:h(Modes)},
  {path:"/shortline", element:h("div", null, h("p", {id:"where"}, "在复盘"), h(Link, {to:"/modes"}, "回交易模式"))},
], {initialEntries:["/modes"]});
createRoot(document.getElementById("root")).render(h(RouterProvider, {router}));
</script></html>`;

test("草稿没保存：换栏目先问，留下接着改不动，不保存才离开；同页换参数和没有改动都不拦；面板藏起来或上面开着弹层也问得出来", { skip: !chrome, timeout: 90000 }, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "leave-guard-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)), cacheDir, logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [{ name: "leave-guard", configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== "/leave-test") return next();
        vite.transformIndexHtml("/leave-test", fixture).then(body => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
      });
    } }],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    page.setDefaultTimeout(12000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.stack ?? e.message));
    await page.goto(server.resolvedUrls!.local[0]! + "leave-test");
    const where = () => page.locator("#where").innerText();
    await page.getByText("在交易模式").waitFor();

    // 没有改动：直接走
    await page.getByRole("link", { name: "去复盘" }).click();
    await page.getByText("在复盘").waitFor();
    await page.getByRole("link", { name: "回交易模式" }).click();
    await page.getByText("在交易模式").waitFor();

    // 有改动：同一页换参数不拦（去战法库挑战法，草稿还在）
    await page.getByRole("button", { name: "改一下" }).click();
    await page.getByRole("link", { name: "去战法库" }).click();
    await page.getByText("在交易模式 ?workspace=tactics").waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);

    // 换栏目：先问一句，说清是什么没保存
    await page.getByRole("link", { name: "去复盘" }).click();
    const dialog = page.getByRole("dialog", { name: "还没保存" });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /模式草稿还没保存，离开这一页就没了。/);
    assert.match(await where(), /在交易模式/, "问的时候还没走");
    await dialog.getByRole("button", { name: "留下接着改" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.match(await where(), /在交易模式/);

    // 再点一次，选不保存：这才离开
    await page.getByRole("link", { name: "去复盘" }).click();
    await page.getByRole("dialog", { name: "还没保存" }).getByRole("button", { name: "不保存，离开" }).click();
    await page.getByText("在复盘").waitFor();

    // 保存以后不再拦
    await page.getByRole("link", { name: "回交易模式" }).click();
    await page.getByText("在交易模式").waitFor();
    await page.getByRole("button", { name: "改一下" }).click();
    await page.getByRole("button", { name: "保存" }).click();
    await page.getByRole("link", { name: "去复盘" }).click();
    await page.getByText("在复盘").waitFor();

    // 草稿面板被整块藏起来（人在战法库挑战法）：问话挂在页面顶层，照样看得见、点得动，不会像卡死
    await page.getByRole("link", { name: "回交易模式" }).click();
    await page.getByText("在交易模式").waitFor();
    await page.getByRole("button", { name: "改一下" }).click();
    await page.getByRole("button", { name: "藏起草稿" }).click();
    await page.getByText("草稿面板").waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "去复盘" }).click();
    const asked = page.getByRole("dialog", { name: "还没保存" });
    await asked.waitFor();
    assert.match(await asked.innerText(), /模式草稿还没保存，离开这一页就没了。/);
    await asked.getByRole("button", { name: "留下接着改" }).click();
    await asked.waitFor({ state: "detached" });
    assert.match(await where(), /在交易模式/);

    // 上面还开着一个顶层弹层：问话在它上面；Esc 算留下，只收起问话，原来的弹层还在
    await page.getByRole("button", { name: "打开操作弹层" }).click();
    const sheet = page.getByRole("dialog", { name: "战法操作" });
    await sheet.getByRole("link", { name: "从弹层离开" }).click();
    await asked.waitFor();
    await page.keyboard.press("Escape");
    await asked.waitFor({ state: "detached" });
    assert.match(await where(), /在交易模式/);
    assert.equal(await sheet.isVisible(), true);
    await sheet.getByRole("link", { name: "从弹层离开" }).click();
    await asked.getByRole("button", { name: "不保存，离开" }).click();
    await page.getByText("在复盘").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
