import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p => p && fs.existsSync(p));

test("研究阶段、报告引用与多空共用证据可反复展开、定位和切换", {skip: !chrome, timeout: 70_000}, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-workflow-ui-"));
  const server = await createServer({ root, cacheDir: path.join(tmp, "vite"), logLevel: "error",
    server: {host: "127.0.0.1", port: 0, hmr: false, open: false}, plugins: [{
      name: "workflow-fixtures",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url !== "/workflow") return next();
          const html = String.raw`<!doctype html><div id="root"></div><script type="module">
            import React from "react";
            import { createRoot } from "react-dom/client";
            import { ResearchProgress } from "/src/verticals/finance/components/ResearchProgress.tsx";
            import { ResearchReport } from "/src/verticals/finance/components/ResearchReport.tsx";
            import { DebateResult } from "/src/verticals/finance/components/debate/DebateResult.tsx";
            import { buildDebateView } from "/src/verticals/finance/lib/debateModel.ts";
            const h = React.createElement;
            const view = buildDebateView({ symbol:"000001", stages:[], outcome:"completed", evidence:{"ev-t":{field:"pb",value:"1.2"}} });
            view.pro = [{title:"甲方论点",basis:"估值",status:"stands",ev:["ev-t"]}];
            view.con = [{title:"乙方论点",basis:"估值",status:"refuted",ev:["ev-t"]}, {title:"第三项",basis:"独立论证",status:"revised",ev:[]}];
            createRoot(document.getElementById("root")).render(h(React.Fragment,null,
              h(ResearchProgress,{run:{status:"complete",stages:[{stage:"profile",status:"complete",attempts:2}],
                last_events:[{stage:"profile",type:"validator",ts:"2026-12-11T04:12:01Z",payload:"内部内容"}]},
                labels:{profile:"公司画像"},statuses:{complete:"完成"}}),
              h(ResearchReport,{result:{run_id:"example",availability:"ready",report:"## 画像\n\n[ev-t] [calc-t]",
                appendix:"| id | 来源 |\n| --- | --- |\n| ev-t | 核实出处 |\n| calc-t | ev-t |"}}),
              h(DebateResult,{view})));
            </script>`;
          vite.transformIndexHtml("/workflow", html).then(body => {
            res.setHeader("Content-Type", "text/html"); res.end(body);
          }).catch(next);
        });
      },
    }] });
  const {chromium} = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let browser;
  try {
    browser = await chromium.launch({executablePath: chrome, headless:true, chromiumSandbox:true});
    await server.listen();
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (err: Error) => errors.push(err.message));
    await page.goto(server.resolvedUrls!.local[0] + "workflow");
    assert.deepEqual(errors, []);
    await page.getByRole("button",{name:/公司画像/}).click();
    await page.getByText("尝试 2 次").waitFor();
    await page.getByText("运行校验").waitFor();
    assert.equal(await page.getByText("内部内容").count(),0);
    await page.getByText("本节引用").click();
    await page.getByRole("button",{name:"calc-t"}).click();
    await page.getByText("核实出处").waitFor();
    assert.ok(await page.locator("tr:focus").textContent().then((s:string) => s.includes("calc-t")));
    await page.getByText("返回正文").click();
    assert.equal(await page.locator("button:focus").textContent(),"calc-t");
    await page.getByRole("button",{name:/被驳倒 · 多方/}).click();
    assert.equal(await page.locator(".dbt-point").count(),1);
    await page.getByRole("button",{name:/市净率/}).first().click();
    assert.equal(await page.locator(".dbt-point").count(),2);
    await page.getByRole("button",{name:/全部论点/}).click();
    assert.equal(await page.locator(".dbt-point").count(),3);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(tmp, { recursive:true, force:true });
  }
});
