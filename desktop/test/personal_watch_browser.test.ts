import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/chromium",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&fs.existsSync(p));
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
const h=React.createElement;
createRoot(document.getElementById("root")).render(h(BrowserRouter,null,h(QueryProvider,null,location.search.includes("strip")?h(PersonalStrip,{day:"2026-12-18"}):h(PersonalWatch))));
</script></html>`;

test("专属盯盘从示例、固定名单、双条件提醒到按日期回看", {skip:!chrome,timeout:100_000},async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"askill-watch-preview-"));
  const {chromium}=createRequire(new URL("../../orchestrator/package.json",import.meta.url))("playwright-core");
  const server=await createServer({root:fileURLToPath(new URL("../",import.meta.url)),cacheDir:tmp,logLevel:"error",
    server:{host:"127.0.0.1",port:25392,strictPort:false,hmr:false,open:false},plugins:[{name:"personal-watch-fixture",configureServer(vite){
      vite.middlewares.use((req,res,next)=>{
        if(req.url?.split("?")[0]!=="/watch-test")return next();
        vite.transformIndexHtml("/watch-test",fixture).then(html=>{res.setHeader("Content-Type","text/html");res.end(html);}).catch(next);
      });
    }}]});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({executablePath:chrome,headless:true,chromiumSandbox:true});
    const page=await browser.newPage({viewport:{width:1280,height:850}});
    const base=server.resolvedUrls!.local[0]!+"watch-test";
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    const date="2026-12-18";
    const time=(t:string)=>date+"T"+t+":00+08:00";
    const stocks=["600001","600002","600003"].map((code,i)=>({code,name:"样本"+(i+1)}));
    const shot=(t:string,met:boolean)=>({at:time(t),scanned_at:time(t),universe_date:"2026-12-17",met,
      sealed:met?1:2,sealed_codes:met?["600001"]:["600001","600004"],theme_total:12,theme_valid:12,up:met?2:1,
      stocks:stocks.map((s,i)=>({...s,price:i<=(met?1:0)?11:9,up:i<=(met?1:0),last_close:10,time:t+":00"}))});
    const plan={name:"昨日跟踪组",id:"abc",version:1,theme:"t",theme_name:"示例题材",codes:stocks.map(s=>s.code),min_sealed:1,min_up:2,created_at:time("09:00")};
    const data={today:date,date,dates:[date],themes:[{name:"示例题材",code:"t",members:12}],max_plans:10,max_codes:50,universe_date:"2026-12-17"};
    let saved=false;
    const actions:Record<string,unknown>[]=[];
    await page.route("**/api/**",route=>{
      const u=new URL(route.request().url());
      if(!u.pathname.endsWith("/personal_watch"))return route.fulfill({json:{}});
      if(u.searchParams.has("theme"))return route.fulfill({json:{stocks}});
      if(route.request().method()==="POST"){
        const action=route.request().postDataJSON();actions.push(action);saved=action.action==="save";
      }
      const first=shot("10:12",true),lost=shot("10:31",false),close=shot("15:03",false);
      if(u.searchParams.has("summary"))return route.fulfill({json:{today:"2026-12-21",date:u.searchParams.get("date"),rows:[
        {name:plan.name,id:plan.id,at:close.at,version:1,closed:true,first:first.at,lost:lost.at,met:false}
      ]}});
      return route.fulfill({json:{...data,plans:saved?[plan]:[],records:saved?[{date,plan,first,lost,latest:close,close,gaps:[],samples:48,changes:1,first_span_seconds:1140}]:[]}});
    });
    async function layout(tag:string,width:number) {
      await page.setViewportSize({width,height:860});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),tag+" at "+width);
      if(process.env.PERSONAL_SHOTS)await page.screenshot({path:path.join(process.env.PERSONAL_SHOTS,tag+"-"+width+".png"),fullPage:true});
    }
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    await page.goto(base);
    await button("首次满足 10:12").click();
    await page.getByText(/两个条件首次同时满足/).waitFor();
    await layout("example",320);
    await button("新建计划").click();
    await page.getByLabel("计划名称").fill(plan.name);
    await page.getByLabel("跟踪题材").selectOption("t");
    await button("题材成分").click();
    await button("加入这 3 只").click();
    await page.getByLabel(/名单中高于昨收至少/).fill("4");
    assert.ok(await button("开启专属盯盘").isDisabled());
    await page.getByLabel(/名单中高于昨收至少/).fill("2");
    await layout("editor",320);
    await layout("editor",1280);
    await button("开启专属盯盘").click();
    await page.getByText(/判定 15:03:00/).waitFor();
    assert.deepEqual(actions,[{action:"save",name:plan.name,theme:"t",codes:plan.codes,min_sealed:1,min_up:2}]);
    await page.goto(base+"?strip");
    const row=page.getByRole("link",{name:/昨日跟踪组.*10:12.*10:31/});
    assert.equal(await row.getAttribute("href"),"/watch/personal?day="+date+"&plan=abc&event=lost");
    await page.goto(base+"?plan=abc&day="+date+"&event=first");
    await page.getByText(/判定 10:12:00/).waitFor();
    await page.getByRole("button",{name:/首次失效/}).click();
    await page.getByText(/判定 10:31:00/).waitFor();
    await page.getByText(/首次满足到首次失效.*19 分/).waitFor();
    await page.getByText(/题材封板从 1 家增至 2 家.*从 2 只降至 1 只.*样本2不再高于昨收/).waitFor();
    for(const w of [1280,768,390,320])await layout("review",w);
    await page.goto(base);
    await button("调整条件").click();
    await button("取消").click();
    await button("停止跟踪").click();
    await button("确认停止").click();
    await button("新建我的观察计划").waitFor();
    assert.deepEqual(actions.at(-1),{action:"stop",id:"abc"});
    assert.deepEqual(errors,[]);
  } finally {await browser?.close();await server.close();fs.rmSync(tmp,{recursive:true,force:true});}
});
