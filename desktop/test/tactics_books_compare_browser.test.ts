import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p => p && fs.existsSync(p));

const fixture = `<!doctype html><html lang="zh-CN" data-theme="paper"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<div id="root" style="max-width:650px;padding:12px;margin:auto" class="td-root"></div>
<script type="module">
import "/src/index.css";
import "/src/verticals/finance/tactics/tradingDesk.css";
import React from "react";
import {createRoot} from "react-dom/client";
import {QueryProvider} from "/src/verticals/finance/lib/query/Provider.tsx";
import {BookComparison} from "/src/verticals/finance/tactics/BookComparison.tsx";
const modes = ["原方案 · 五个名额","改版 · 三个名额","更新后的方案"].map((name,i) =>
 ({ id: String(i+1), name, version: 1, versions: i === 2 ? [] : [{ version:1, name,
    spec:{ max_holdings:i ? 3 : 5, max_per_theme:null, max_per_stock:2, pick_cap:8, default_tier:6,
      take_order:"by_order", strategies:[{enabled:true, lot:"equal"}] },
    rules:[{ section:"仓位档位", text:"固定 60%" }]
  }], book: { enabled:true } }));
function Panel() {
  const [open, toggle] = React.useState(true);
  const [detail, show] = React.useState("");
  return React.createElement(QueryProvider, null, React.createElement(BookComparison,{
    modes,current:modes[0],open,toggle:()=>toggle(!open),
    onOpen:(m,date)=>show(m.id+" "+date),hide:false
  }),React.createElement("output",null,detail));
}
createRoot(document.getElementById("root")).render(React.createElement(Panel));
</script></html>`;

const dates = ["2026-12-01","2026-12-02","2026-12-03"];
// reason 故意留着 2026-12-25 之前存下的写法（「6 成」）：页面读到时换成百分比
function response(date = dates[2]) {
  const side = { version:1, asOf:dates[2], start:dates[0], source:"留存 v1 · 按当时最新行情生成", metrics:{gain:0.4,drawdown:0.8}, reason:"仓位上限 6 成", screening:[] };
  const row = { code:"000001", name:"样例甲", left:"买入 · 开盘 · 100 股", right:"未成交 · 持股名额已满", different:true };
  const count = dates.indexOf(date)+1;
  return { date, dates, start:dates[0], count, warnings:[], left:side, right:{...side,metrics:{gain:0.2,drawdown:0.6}},
    comparedTrades:count, comparedPlans:count, changes:dates.slice(0,count).map(d=>({date:d,trades:1,candidates:1})),
    first:{date:dates[0],scope:"当日模拟流水",row}, prior:{note:"按当时留存的计划核对",rows:[row]},
    trades:[row], candidates:[
      {...row,code:"000002",name:"共同样例",left:"第 1 位",right:"第 1 位",different:false},
      {...row,code:"000003",name:"单边样例",left:"第 2 位",right:null},
    ] };
}

test("双账对照可切换日期和模式，回原账时带选中日期，窄屏不越界", {skip:!chrome, timeout:90000}, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-books-ui-"));
  const {chromium} = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  const server = await createServer({
    root:fileURLToPath(new URL("../", import.meta.url)),cacheDir,logLevel:"error",
    server:{host:"127.0.0.1",port:25393,strictPort:false,hmr:false,open:false},
    plugins:[{name:"books-ui-test",configureServer(vite) {
      vite.middlewares.use((req,res,next) => {
        if (req.url?.split("?")[0] !== "/books-test") return next();
        vite.transformIndexHtml("/books-test",fixture).then(body => {
          res.setHeader("Content-Type","text/html");res.end(body);
        }).catch(next);
      });
    }}],
  });
  let browser;
  try {
    await server.listen();
    const base = server.resolvedUrls!.local[0]! + "books-test";
    browser = await chromium.launch({ executablePath:chrome, headless:true, chromiumSandbox:true });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const requests = [], errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/api/**",route => {
      const req = route.request();
      if (!req.url().endsWith("/view/tactics")) return route.fulfill({ json:{} });
      const body = req.postDataJSON();
      requests.push(body);
      return route.fulfill({ json:response(body.date) });
    });
    await page.goto(base);
    await page.getByText("共同样例",{exact:false}).first().waitFor();
    const panel = page.getByRole("region",{name:"多模式持续验证"});
    await panel.getByText(/按名额等分/).waitFor();
    await panel.getByText("其中 1 只处理不同").waitFor();
    await panel.getByText("仓位上限 60%").first().waitFor();
    assert.equal(await panel.getByText(/\d ?成(?!交|本)/).count(), 0, "旧存档里的「几成」读出来换成百分比");
    for (const width of [1400, 390, 320]) {
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面越界 "+width);
      if (process.env.BOOKS_TEST_SHOTS) await panel.screenshot({path:path.join(process.env.BOOKS_TEST_SHOTS,"mode-books-"+width+".png")});
      await panel.getByRole("button",{name:"仅 A 1"}).click();
      assert.equal(await panel.getByText("共同样例",{exact:false}).count(),0);
      await panel.getByRole("button",{name:"共同 1"}).click();
      assert.equal(await panel.getByText("单边样例",{exact:false}).count(),0);
      await panel.getByRole("button",{name:"全部 2"}).click();
    }
    await panel.getByRole("combobox",{name:/B.*个人模式/}).selectOption("3");
    await panel.getByText(/缺少 B v1 的规则存档/).waitFor();
    await panel.getByRole("button",{name:"近 5 日"}).click();
    await panel.getByRole("combobox",{name:"对照交易日"}).selectOption(dates[1]);
    await panel.getByRole("button",{name:"查看 B 原账"}).click();
    assert.equal(await page.locator("output").innerText(), "3 "+dates[1]);
    assert.deepEqual(requests.at(-1),{action:"mode_books_compare",left:"1",right:"3",limit:5,date:dates[1]});
    await page.reload();
    await page.getByText("共同样例",{exact:false}).first().waitFor();
    assert.deepEqual(requests.at(-1),{action:"mode_books_compare",left:"1",right:"3",limit:5});
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(cacheDir, { recursive:true,force:true });
  }
});
