import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "vite";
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
import {queryClient} from "/src/verticals/finance/lib/query/client.ts";
import {tacticsViewQuery} from "/src/verticals/finance/lib/query/shared.ts";
// 侧栏已经取过一次
await queryClient.prefetchQuery(tacticsViewQuery());
const app = React.createElement(MemoryRouter, {initialEntries:["/modes"]}, React.createElement(ModesTab));
createRoot(document.getElementById("root")).render(React.createElement(QueryProvider, null, app));
</script></html>`;

test("模式和战法库切换保留版本、行情预览和未保存草稿，窄屏可从左栏选择模式", {skip: !chrome, timeout: 90000}, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "modes-ui-"));
  const { chromium } = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)), cacheDir, logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [{name: "modes-ui", configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== "/modes-test") return next();
        vite.transformIndexHtml("/modes-test", fixture).then(body => {
          res.setHeader("Content-Type", "text/html");
          res.end(body);
        }).catch(next);
      });
    }}],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
    const page = await browser.newPage({viewport:{width:1220,height:850}});
    page.setDefaultTimeout(12000);
    const writes: string[] = [], errors: string[] = [];
    let reads = 0;
    page.on("pageerror", e => errors.push(e.stack ?? e.message));
    const presets = templates.presets.map(p => ({...p, valid:true, rules_text:["【择股】" + p.tactic.name], last_run:null, run_count:0}));
    const spec = examples.presets.find(p => p.id === "wujiang_halfway")!.spec;
    const mode = { id:"rotation", problems:[], book:null, last_run:null, name:spec.name, version:2, versions:[{version:2, spec}], example:{key:"wujiang_halfway"},
      refs:spec.strategies.map((s,index) => ({...s.ref, index, name:presets.find(p => p.id === s.ref.id)!.tactic.name, enabled:true, state:"ok"})) };
    const oldRef = {kind:"preset", id:"archived-test"};
    const oldPreset = {...presets[0]!, ...oldRef, archived:true, tactic:{...presets[0]!.tactic, name:"旧版条件"}};
    const oldMode = {...mode, id:"old", name:"旧版组合", example:{key:"old"},
      refs:[{...oldRef, index:0, name:"旧版条件", enabled:true, state:"ok"}],
      versions:[{version:2, spec:{...spec, strategies:[{...spec.strategies[0]!, ref:oldRef}]}}]};
    const view = {presets:[...presets, oldPreset], examples:[mode, oldMode], modes:[], indicators:[], tactics:[], running:[], errors:[], panel:null};
    await page.route("**/api/**", route => {
      const req = route.request();
      if (req.method() === "GET" && req.url().endsWith("/view/tactics")) reads++;
      if (req.method() === "POST") writes.push(req.postDataJSON()?.action);
      return route.fulfill({json: req.url().endsWith("/view/tactics") ? view : {}});
    });
    await page.goto(server.resolvedUrls!.local[0]! + "modes-test");
    const byName = (name: string) => page.getByRole("button", {name, exact:true});
    const tiles = page.locator(".mc-tile");
    await tiles.first().waitFor();
    assert.equal(await tiles.count(), spec.strategies.length);
    assert.equal(reads, 1, "侧栏刚取过的直接用，打开模式页不再取一遍");
    const bands = page.locator(".mc-scene button");
    await bands.first().click();
    await tiles.first().click();
    await byName("在战法库查看").click();
    await page.locator(".tw-title").waitFor();
    assert.equal(await page.locator(".tw-title h2").innerText(), mode.refs[0]!.name);
    await page.locator(".mw-places button").first().click();
    await page.locator(".mc-detail").waitFor();
    await byName("关闭详情").click();
    assert.equal(await bands.first().getAttribute("aria-pressed"), "true");
    await page.locator(".mw-ms-filter button").last().click();
    const create = page.locator(".mw-header .mw-create");
    const createAt = (await create.boundingBox())!.x;
    await page.locator(".mw-ms-add").click();
    const input = page.locator(".td-name input");
    // 草稿开着时页头的「新建模式」留在原位、灰着：拿掉的话右边的说明按钮会滑到鼠标底下，说明浮层自己弹出来盖住草稿的关闭键
    await input.waitFor();
    assert.equal(await create.isDisabled(), true);
    assert.equal((await create.boundingBox())!.x, createAt);
    await input.fill("草稿甲");
    // 卡片里多了一行表现读数：每张卡片都要装得下自己的内容（清单有高度上限，行高被压住时读数会叠到下一行的名字上），装不下的靠清单自己滚
    const cramped = () => page.locator(".mc-pickgrid button").evaluateAll(cards => cards.filter(c => c.scrollHeight > c.clientHeight + 1).length);
    assert.ok(await page.locator(".mc-pickgrid .trd").count() > 0, "卡片上有表现读数");
    assert.equal(await cramped(), 0, "电脑上没有卡片的内容溢出");
    await page.locator(".mc-pickgrid button").first().click();
    const slider = page.getByRole("slider", {name:/每只计划投入/}).first();
    await slider.fill("13");
    const strategy = page.locator(".mc-pickgrid button").first();
    await strategy.click();
    await strategy.click();
    assert.equal(await slider.inputValue(), "13");
    await byName("战法库").click();
    await page.locator(".tw-item").nth(1).click();
    await byName("加入当前草稿").click();
    await byName("继续编辑").click();
    assert.equal(await input.inputValue(), "草稿甲");
    assert.equal(await page.locator(".td-member").count(), 2);
    assert.equal(await slider.inputValue(), "13");
    const choices = page.locator(".mc-pickgrid button");
    await choices.nth(2).click();
    const order = await page.locator(".td-member .td-link").allTextContents();
    assert.equal(order.length, 3);
    for (const n of [0, 1, 0, 1]) await choices.nth(n).click();
    assert.deepEqual(await page.locator(".td-member .td-link").allTextContents(), order);
    assert.equal(await slider.inputValue(), "13");
    await byName("关闭模式草稿").click();
    await byName("放弃改动").click();
    await page.setViewportSize({width:375,height:820});
    await page.locator(".mw-ms-trigger").click();
    await page.locator(".mw-ms-filter button").first().click();
    await page.locator(".mw-ms-choice").first().click();
    await tiles.first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator(".mw-ms-trigger").click();
    await page.locator(".mw-ms-choice").filter({hasText:"旧版组合"}).click();
    await tiles.filter({hasText:"旧版条件"}).click();
    await byName("在战法库查看").click();
    await page.locator(".mw-header .mw-create").click();
    await byName("战法库").click();
    await byName("加入当前草稿").click();
    await byName("继续编辑").click();
    await page.locator(".td-member").waitFor();
    assert.match(await input.inputValue(), /旧版条件/);
    // 手机上一列一条，读数不挤成几行
    assert.equal(await cramped(), 0, "手机上没有卡片的内容溢出");
    assert.equal(await page.locator(".mc-pickgrid").evaluate(g => getComputedStyle(g).gridTemplateColumns.split(" ").length), 1, "手机上清单是一列");
    assert.equal(await byName("保存模式").isEnabled(), true);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, {recursive:true, force:true});
  }
});
