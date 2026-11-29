import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {createServer} from "vite";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p=>p && fs.existsSync(p));
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/shortline-2026-10-09.json",import.meta.url),"utf8"));

test("真实根路由的四种时段、首次失败重试、行情池、历史题材返回和手机工作台", {skip:!chrome,timeout:180000}, async () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(),"askill-watch-browser-"));
  const {chromium} = createRequire(new URL("../../orchestrator/package.json",import.meta.url))("playwright-core");
  const browser = await chromium.launch({executablePath:chrome,headless:true,chromiumSandbox:true});
  const server = await createServer({root:fileURLToPath(new URL("../",import.meta.url)),cacheDir:cache,
    logLevel:"error",server:{host:"127.0.0.1",port:0,hmr:false,open:false}});
  try {
    await server.listen();
    const base = server.resolvedUrls!.local[0]!;
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(12000);
    const errors:string[] = [];
    page.on("pageerror",e=>errors.push(e.message));
    const consoleErrors:string[] = [];
    page.on("console",m=>{if(m.type()==="error" && !m.text().startsWith("Failed to load resource")) consoleErrors.push(m.text());});
    const navigation:string[] = [];
    page.on("framenavigated",frame=>{if(frame === page.mainFrame()) navigation.push(frame.url());});
    let fail = true, phase = "pre_open", phaseLabel = "盘前", stock = false;
    let ledgerError = false;
    const sample = "2026-10-08", review = fixture.date;
    const prefs = new Map<string,unknown>();
    const announcements:string[]=[];
    await page.route("**/api/**",async route=>{
      const request = route.request();
      const url = new URL(request.url());
      const uri = url.pathname.slice(4);
      const body = request.postDataJSON() ?? {};
      const records = {watch:stock?[{id:"watch-A",symbol:"002058"}]:[],criterion:["A","B"].map(id=>({
        id:"due-"+id, symbol:"002058", status:"pending", due:sample, statement:"条件"+id,
      }))};
      let json:unknown, status=200;
      if(uri === "/ledger" && !ledgerError) json={records,issues:{},kinds:{criterion:{properties:{workspace_source:{}}}},labels:{fields:{},enums:{}}};
      else if(uri === "/view/watchlist" && body.action === "add" && body.symbols.join(",") === "002058") {
        stock=true;
        json={added:1,records:[{id:"watch-A",symbol:"002058"}]};
      }
      else if(uri === "/view/observation_checks") json={};
      else if(uri === "/ledger/criterion") json={...body,id:"condition-C"};
      else if(uri.startsWith("/preferences/")) {
        if(request.method()==="POST") prefs.set(uri,body.value);
        json={value:prefs.get(uri)??null,revision:prefs.has(uri)?1:0};
      } else if(uri==="/view/shortline_watch" && !fail) json={
        date:phase==="weekend"?"2026-10-10":review,quote_day:review,clock:"10:00:00",phase,phase_label:phaseLabel,detecting:phase==="morning",
        trading_day:phase!=="weekend",poll_ms:60000,alerts:[],notes:[],source:"合成行情",rules:{surge_pct:1.5,window_min:3,cooldown_min:5},
        holdings:[],bigcap:null,turnover:null,ladder:null,watchlist:stock?[{name:"合成股票",code:"002058",price:15,pct:1,amount_yuan:null,quote_time:"20261009100000",today:true}]:[],
      };
      else if(uri.startsWith("/page/shortline")) {
        const args=body.blockArgs??{};
        const blocks=Object.entries(args).map(([id,value])=>({id,status:"ok",envelope:{extra:{result:{...fixture[id],date:(value as {date:string}).date}}}}));
        json={context:{review_date:review},blocks};
      } else if(uri==="/fetch" && body.endpoint==="cninfo_announcements") {
        announcements.push(body.args?.day??"latest");
        json={envelope:{status:"ok",evidence:[sample,review].map(d=>({field:"announcement_title",period:d,value:d===sample?"当日披露样本":"之后发布样本",
          note:"url=https://www.cninfo.com.cn/" + d}))}};
      } else if(uri==="/tool/kline") {
        const prices=[12,98654], dates=[sample,review];
        json={ok:true,result:{symbol:body.input.symbol,market:"a_share",period:"day",adjust:body.input.adjust,
          source:"合成行情",fetched_at:"2026-10-10T05:00:00Z",ui_only:{series:{dates,open:prices,high:prices,low:prices,close:prices,change:[0,0],volume:[1,2],ma:{}}}}};
      } else if (uri==="/view/calendar_objects") json={records:records.criterion.filter(r=>r.id===url.searchParams.get("ids"))};
      else {status=503;json={error:"unavailable",message:"测试接口暂不可用"};}
      await route.fulfill({status,json});
    });
    await page.goto(base);
    await page.getByRole("button",{name:"立即重试"}).waitFor();
    const sidebar = page.getByLabel("产品侧栏");
    const upstream = sidebar.getByRole("link",{name:/上游项目.*新标签页打开/});
    assert.equal(await upstream.count(),1);
    assert.equal(await upstream.innerText(),"上游项目");
    assert.equal(await upstream.getAttribute("href"),"https://phoenixtree.ai/");
    assert.equal(await upstream.getAttribute("target"),"_blank");
    assert.deepEqual(new Set((await upstream.getAttribute("rel"))!.split(/\s+/)),new Set(["noopener","noreferrer"]));
    assert.equal(await sidebar.getByRole("link",{name:"短线王 首页"}).getAttribute("href"),"/");
    await sidebar.getByRole("button",{name:"收起侧栏"}).click();
    await upstream.waitFor();
    assert.equal(await upstream.count(),1);
    await sidebar.getByRole("button",{name:"展开侧栏"}).click();
    assert.equal(new URL(page.url()).pathname,"/watch");
    fail=false;
    await page.getByRole("button",{name:"立即重试"}).click();
    const status=page.getByLabel("交易阶段与报价时间");
    const pools=page.getByRole("group",{name:"行情池"});
    await status.getByText("盘前",{exact:true}).waitFor();
    await page.getByRole("button",{name:"添加自选",exact:true}).waitFor();
    await page.getByRole("button",{name:/查看公共样本/}).click();
    assert.equal(await pools.getByRole("button",{name:"昨日梯队"}).getAttribute("aria-pressed"),"true");
    await pools.getByRole("button",{name:"自选",exact:true}).click();
    await page.getByRole("combobox",{name:"搜索添加自选股"}).fill("002058");
    await page.getByRole("button",{name:"添加自选",exact:true}).click();
    await page.getByRole("table",{name:"自选",exact:true}).getByText("合成股票").waitFor();
    await pools.getByRole("button",{name:"成交额"}).click();
    phase="morning";phaseLabel="上午连续竞价";
    await page.reload();
    await status.getByText(/上午连续竞价/).waitFor();
    assert.equal(await pools.getByRole("button",{name:"成交额"}).getAttribute("aria-pressed"),"true");
    await page.evaluate(()=>localStorage.removeItem("Askill-watch-pool"));
    phase="closed";phaseLabel="已收盘";
    await page.reload();
    await status.getByText("已收盘",{exact:true}).waitFor();
    assert.equal(await pools.getByRole("button",{name:"自选",exact:true}).getAttribute("aria-pressed"),"true");
    assert.match(await status.innerText(),/2026-10-09 10:00:00/);
    const closeReview=page.getByRole("link",{name:/查看本交易日复盘/});
    assert.equal(new URL((await closeReview.getAttribute("href"))!,base).searchParams.get("date"),review);
    phase="weekend";phaseLabel="周末休市";
    await page.reload();
    await status.getByText("周末休市",{exact:true}).waitFor();
    await page.getByRole("link",{name:/查看上一交易日复盘/}).waitFor();

    stock=false;
    await page.goto(base+"workbench");
    await page.getByText("请搜索股票以打开走势图、公告和观察条件。").waitFor();
    assert.equal(await page.locator('[data-panel="chart"]').count(),0);
    await page.goto(base+"shortline/themes?"+new URLSearchParams({date:review,sampleDate:sample,theme:"固态电池"}));
    await page.getByRole("button",{name:"查看紫竹高科详情"}).click();
    await page.getByRole("link",{name:/个股工作台 ↗/}).click();
    await page.waitForURL("**/workbench?**");
    assert.equal(new URL(page.url()).searchParams.get("date"),sample);
    const panel=page.locator('[data-panel="chart"]');
    await panel.getByText("12.00",{exact:true}).first().waitFor();
    await page.getByRole("link",{name:/当日披露样本/}).waitFor();
    assert.deepEqual([...new Set(announcements)],[sample]);
    assert.doesNotMatch(await page.locator("main").innerText(),/98654|之后发布样本/);
    await page.getByRole("link",{name:"建立观察计划",exact:true}).click();
    await page.waitForURL("**/observations?**");
    await page.getByLabel("观察什么").fill("核对历史样本的观察条件").catch(async (error:Error) => {
      throw new Error(`${error.message}\n${navigation.slice(-2).join("\n")}\n${(await page.locator("body").innerText()).slice(-1400)}\n${[...errors,...consoleErrors.slice(-3)].join("\n")}`);
    });
    await page.getByRole("button",{name:"确认建立观察条件"}).click();
    await page.getByRole("link",{name:/查看刚保存的计划/}).waitFor();
    await page.getByRole("link",{name:/返回题材/}).click();
    await page.waitForURL("**/shortline/themes?**");
    const returned=new URL(page.url()).searchParams;
    assert.equal(returned.get("sampleDate"),sample);
    assert.equal(returned.get("theme"),"固态电池");
    assert.equal(returned.get("date"),review);
    await page.getByRole("button",{name:"查看紫竹高科详情"}).waitFor();

    await page.setViewportSize({width:390,height:844});
    await page.goto(base+"workbench?symbol=002058&date="+sample);
    await page.getByRole("link",{name:/当日披露样本/}).waitFor();
    const positions=await page.locator("[data-panel]").evaluateAll(panels=>Object.fromEntries(panels.map(p=>[(p as HTMLElement).dataset.panel,p.getBoundingClientRect().top])));
    assert.ok(positions.chart! < positions.events! && positions.events! < positions.plan!);
    assert.equal(await page.getByLabel("当前联动组").isVisible(),false);
    await page.getByText("编辑布局",{exact:true}).focus();
    await page.keyboard.press("Enter");
    await page.getByLabel("当前联动组").waitFor();
    assert.ok(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.goto(base+"journal?date="+review+"&returnTo="+encodeURIComponent("/shortline/weekreview?date="+review));
    await page.getByRole("group",{name:"交易日志的分页"}).getByRole("button",{name:"风险与纪律"}).click();
    assert.equal(new URL(page.url()).searchParams.get("returnTo"),"/shortline/weekreview?date="+review);
    await page.goto(base+"companion");
    for(const id of ["A","B"]){
      await page.getByRole("link",{name:new RegExp("条件"+id)}).click();
      await page.waitForURL("**/calendar?**");
      assert.equal(new URL(page.url()).searchParams.get("object"),"due-"+id);
      await page.getByLabel("提醒关联对象").getByText(new RegExp("条件"+id)).waitFor();
      await page.goBack();
    }
    assert.deepEqual(errors,[]);
    ledgerError = true;
    await page.goto(base+"workbench?symbol=002058");
    await page.getByRole("button",{name:"重试自选"}).waitFor();
    const recovery = page.getByRole("alert").filter({hasText:"个人台账读取失败"});
    await recovery.getByText("scripts\\start.cmd",{exact:true}).waitFor();
    await recovery.getByText("./scripts/start",{exact:true}).waitFor();
    await page.locator('[data-panel="chart"]').getByText("98654.00",{exact:true}).first().waitFor();
    assert.equal(await page.getByRole("button",{name:"加入自选",exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole("button",{name:"写论点",exact:true}).count(),0);
    ledgerError = false;
    await recovery.getByRole("button",{name:"重试台账"}).click();
    await recovery.waitFor({state:"hidden"});
    prefs.set("/preferences/workbench",{symbol:"000001",panels:[
      {id:"events",span:4,height:310},{id:"chart",span:8,locked:"000001"},{id:"compare",span:6,hidden:true},
    ]});
    await page.goto(base+"workbench?symbol=002058");
    await page.getByRole("region",{name:"所选股票走势"}).waitFor();
    await page.getByRole("region",{name:"行情图表"}).getByRole("heading",{name:/000001/}).waitFor();
    await page.getByText("编辑布局",{exact:true}).click();
    assert.equal(await page.getByLabel("公告与事件高度").inputValue(),"310");
    await page.getByRole("button",{name:"恢复默认布局"}).click();
    await page.getByRole("region",{name:"观察与验证"}).waitFor();
    assert.deepEqual(consoleErrors.filter(message=>message.includes("Maximum update depth")),[]);
  } finally {
    await browser.close();
    await server.close();
    fs.rmSync(cache,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
