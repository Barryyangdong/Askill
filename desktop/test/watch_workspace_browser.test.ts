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
    const rows = [10,10,2.9,-0.8,-2.9,10,10,10,10,10,10,5.5,5,3.9,3.7,3.6,3.5,3.4,1.7,1.5,0.2,
      -0.4,-0.7,-1,-1.2,-1.4,-1.7,-1.9,-2.8,-3.1,-3.2,-5.3].map((pct,i) => ({
      code:String(600001+i), name:"样本"+String(i+1).padStart(2,"0"), boards:i<1?3:i<5?2:1, label:"样本", sector:"",
      pct, price:10, amount_yuan:null, quote_time:"20261009100000", today:true, at_limit:pct===10,
    }));
    const themes = Array.from({length:8},(_,i)=>({
      tag:"测试题材"+i, limit_up:2, limit_down:0, highest:12,
      stocks:[{code:"600001",name:"合成科技",boards:12,label:"12连板",pct:10.09,first_seal:"092500",broken_times:0},
        {code:"300002",name:"合成长名称样本",boards:1,label:"首板",pct:19.99,first_seal:"103500",broken_times:0}],
    }));
    const idle={data:null,reason:"暂无",stale:false,as_of:null};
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
        holdings:[],bigcap:null,turnover:null,ladder:phase==="morning"?{sample_date:sample,quote_date:review,highest:3,rows}:null,watchlist:stock?[{name:"合成股票",code:"002058",price:15,pct:1,amount_yuan:null,quote_time:"20261009100000",today:true}]:[],
      };
      else if(uri==="/view/shortline_watch_board" && phase==="morning") json={
        date:review,clock:"10:00:00",phase,trading_day:true,quote_day:review,session:true,poll_ms:60000,updating:false,
        breadth:idle,ranks:idle,vane:idle,source:"合成",themes:{...idle,reason:null,data:{
          date:review,prev_date:sample,total_limit_up:2,reason_covered:2,settled:false,priced:2,themes,
        }},
      };
      else if(uri.startsWith("/page/shortline")) {
        const args=body.blockArgs??{};
        const blocks=Object.entries(args).map(([id,value])=>({id,status:"ok",envelope:{extra:{result:{...fixture[id],date:(value as {date:string}).date}}}}));
        json={context:{review_date:review},blocks};
      } else if(uri==="/view/day_notices") {
        const day=url.searchParams.get("date")??"latest";
        announcements.push(day);
        json={day,items:Object.fromEntries(url.searchParams.get("codes")!.split(",").map(c=>[c,
          [{title:day===sample?"当日披露样本":"之后发布样本",url:"https://www.cninfo.com.cn/"+day}]])),pending:[],missing:[],archive_final:true};
      } else if(uri==="/tool/kline") {
        const prices=[12,98654], dates=[sample,review];
        json={ok:true,result:{symbol:body.input.symbol,market:"a_share",period:"day",adjust:body.input.adjust,
          source:"合成行情",fetched_at:"2026-10-10T05:00:00Z",ui_only:{series:{dates,open:prices,high:prices,low:prices,close:prices,change:[0,0],volume:[1,2],ma:{}}}}};
      } else if (uri==="/view/calendar") json={window:{from:sample,to:review,days:10},symbols:[],gaps:[],events:[],
        overdue:records.criterion.map(r=>({date:r.due,kind:"criterion",symbol:r.symbol,name:"合成股票",title:"裁决点到期",detail:[r.statement],source:"我的台账",fetched_at:null,ref:r.id}))};
      else if (uri==="/view/calendar_objects") json={records:records.criterion.filter(r=>r.id===url.searchParams.get("ids"))};
      else {status=503;json={error:"unavailable",message:"测试接口暂不可用"};}
      await route.fulfill({status,json});
    });
    await page.goto(base);
    // 盯盘只有看板：第一次取不到时数据状态条写「行情没取到」，页头「刷新」重取
    await page.getByText(/^行情没取到/).first().waitFor();
    const sidebar = page.getByLabel("产品侧栏");
    // 上游项目、抖音、GitHub 已从侧栏移到 设置 → 关于；侧栏底部只留收起按钮
    const upstream = sidebar.getByRole("link",{name:/上游项目.*新标签页打开/});
    assert.equal(await upstream.count(),0);
    assert.equal(await sidebar.getByRole("link",{name:"短线王 首页"}).getAttribute("href"),"/");
    await sidebar.getByRole("button",{name:"收起侧栏"}).click();
    await sidebar.getByRole("button",{name:"展开侧栏"}).waitFor();
    assert.equal(await upstream.count(),0);
    await sidebar.getByRole("button",{name:"展开侧栏"}).click();
    assert.equal(new URL(page.url()).pathname,"/watch");
    fail=false;
    await page.getByRole("button",{name:"刷新",exact:true}).click();
    // 状态只在页头的状态标里（默认版面不再放「交易阶段与报价」面板）
    const pools=page.getByRole("tablist",{name:"行情池"});
    const status=page.locator(".page-header .watch-status-chip");
    await status.filter({hasText:/^盘前/}).waitFor();
    await page.getByRole("button",{name:"添加自选",exact:true}).waitFor();
    await page.getByRole("button",{name:/查看公共样本/}).click();
    assert.equal(await pools.getByRole("tab",{name:"昨日梯队"}).getAttribute("aria-selected"),"true");
    await pools.getByRole("tab",{name:"自选",exact:true}).click();
    await page.getByRole("combobox",{name:"搜索添加自选股"}).fill("002058");
    await page.getByRole("button",{name:"添加自选",exact:true}).click();
    await page.getByRole("table",{name:"自选",exact:true}).getByText("合成股票").waitFor();
    await pools.getByRole("tab",{name:"大票"}).click();
    phase="morning";phaseLabel="上午连续竞价";
    await page.reload();
    await status.filter({hasText:/上午连续竞价/}).waitFor();
    assert.equal(await pools.getByRole("tab",{name:"大票"}).getAttribute("aria-selected"),"true");
    // 测量实际绘图区和文字边界，单看格子的宽度发现不了数字溢出。
    await page.setViewportSize({width:2560,height:1152});
    const ladder=page.locator('[data-panel="liveLadder"]');
    await ladder.locator(".live-ladder-axis").waitFor();
    const plotHeight=()=>ladder.evaluate(panel=>{
      const body=panel.querySelector(".watch-panel-body")!;
      const chart=panel.querySelector(".live-ladder")!;
      return {height:panel.querySelector(".live-ladder-axis")!.clientHeight,
        gap:body.getBoundingClientRect().bottom-chart.getBoundingClientRect().bottom};
    });
    const normal=await plotHeight();
    assert.ok(Math.abs(normal.gap)<2,JSON.stringify(normal));
    await ladder.getByRole("button",{name:"放大实时连板天梯"}).click();
    await page.locator('[data-panel="liveLadder"][data-expanded]').waitFor();
    const large=await plotHeight();
    assert.ok(large.height>normal.height && Math.abs(large.gap)<2,JSON.stringify(large));
    await page.keyboard.press("Escape");
    const panelThemes=page.locator('[data-panel="themes"]');
    for(const width of [2560,1440,390]){
      await page.setViewportSize({width,height:900});
      for(const n of [3,5,8]){
        await panelThemes.getByRole("button",{name:n+" 栏"}).click();
        await page.waitForFunction(count=>document.querySelectorAll('[data-panel="themes"] .watch-theme-col').length===count,n);
        const metrics=await panelThemes.locator(".watch-theme-col li").evaluateAll(items=>items.map(li=>{
          const range=document.createRange();
          const textBox=(selector:string)=>{
            range.selectNodeContents(li.querySelector(selector)!);
            return range.getBoundingClientRect();
          };
          const pct=textBox(".watch-theme-pct"), time=textBox(".watch-theme-time");
          const name=li.querySelector(".watch-theme-name")!;
          const rect=li.getBoundingClientRect();
          return {clipped:li.querySelector(".watch-theme-tag") && name.scrollWidth>name.clientWidth,
            gap:time.left-pct.right,edge:rect.right-time.right,top:rect.top};
        }));
        assert.equal(metrics.length,2*n);
        for(const m of metrics) assert.ok(!m.clipped && m.gap>=5 && m.edge>=4,JSON.stringify({width,n,m}));
        if(await panelThemes.locator(".watch-themes").evaluate(el=>el.clientWidth)>=200*n)
          assert.equal(new Set(metrics.map(m=>m.top)).size,2);
      }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>localStorage.removeItem("Askill-watch-pool"));
    phase="closed";phaseLabel="已收盘";
    await page.reload();
    await status.filter({hasText:/^已收盘/}).waitFor();
    assert.equal(await pools.getByRole("tab",{name:"自选",exact:true}).getAttribute("aria-selected"),"true");
    // 北京时间、刷新间隔这些完整读数在状态标点开的详情里
    await status.click();
    assert.match(await page.getByRole("dialog",{name:"盯盘状态"}).innerText(),/2026-10-09 10:00:00/);
    await page.keyboard.press("Escape");
    // 收盘后的复盘入口只留「收盘定稿」里的「开始复盘」一处(状态行不再重复)
    const closeReview=page.getByRole("link",{name:/开始复盘/});
    assert.equal(new URL((await closeReview.getAttribute("href"))!,base).searchParams.get("date"),review);
    phase="weekend";phaseLabel="周末休市";
    await page.reload();
    await status.filter({hasText:/^休市/}).waitFor();
    await page.getByRole("link",{name:/开始复盘/}).waitFor();

    stock=false;
    await page.goto(base+"workbench");
    await page.getByText("从一只股票开始").waitFor();
    assert.equal(await page.locator('[data-panel="chart"]').count(),0);
    await page.goto(base+"shortline/themes?"+new URLSearchParams({date:review,sampleDate:sample,theme:"固态电池"}));
    await page.getByRole("button",{name:"打开紫竹高科的个股抽屉"}).click();
    // 点股票打开右侧个股抽屉；抽屉的「完整页面」带着样本日去个股页，还能返回这个题材
    await page.locator("[data-stock-drawer]").getByRole("button",{name:/^完整页面/}).click();
    await page.waitForURL("**/workbench?**");
    assert.equal(new URL(page.url()).searchParams.get("date"),sample);
    const panel=page.locator('[data-panel="chart"]');
    await panel.getByText("12.00",{exact:true}).first().waitFor();
    await page.getByRole("link",{name:/当日披露样本/}).waitFor();
    assert.deepEqual([...new Set(announcements)],[sample]);
    assert.doesNotMatch(await page.locator("main").innerText(),/98654|之后发布样本/);
    await page.getByRole("link",{name:"建立观察条件",exact:true}).click();
    await page.waitForURL("**/observations?**");
    await page.getByLabel("观察什么").fill("核对历史样本的观察条件").catch(async (error:Error) => {
      throw new Error(`${error.message}\n${navigation.slice(-2).join("\n")}\n${(await page.locator("body").innerText()).slice(-1400)}\n${[...errors,...consoleErrors.slice(-3)].join("\n")}`);
    });
    await page.getByRole("button",{name:"确认建立观察条件"}).click();
    await page.getByRole("link",{name:/查看刚保存/}).waitFor();
    await page.getByRole("link",{name:/返回题材/}).click();
    await page.waitForURL("**/shortline/themes?**");
    const returned=new URL(page.url()).searchParams;
    assert.equal(returned.get("sampleDate"),sample);
    assert.equal(returned.get("theme"),"固态电池");
    assert.equal(returned.get("date"),review);
    await page.getByRole("button",{name:"打开紫竹高科的个股抽屉"}).waitFor();

    await page.setViewportSize({width:390,height:844});
    await page.goto(base+"workbench?symbol=002058&date="+sample);
    await page.getByRole("link",{name:/当日披露样本/}).waitFor();
    const positions=await page.locator("[data-panel]").evaluateAll(panels=>Object.fromEntries(panels.map(p=>[(p as HTMLElement).dataset.panel,p.getBoundingClientRect().top])));
    assert.ok(positions.chart! < positions.events! && positions.events! < positions.plan!);
    assert.ok(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.goto(base+"journal?date="+review+"&returnTo="+encodeURIComponent("/shortline/weekreview?date="+review));
    await page.getByRole("tablist",{name:"交易日志的栏目"}).getByRole("tab",{name:"按计划了吗"}).click();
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
    // 盘中个股页默认分时，按北京时间钟点变：切到 K 线再核对，不随跑测试的时刻变
    await page.getByRole("group",{name:"图表"}).getByRole("button",{name:"K 线",exact:true}).click();
    await page.locator('[data-panel="chart"]').getByText("98654.00",{exact:true}).first().waitFor();
    assert.equal(await page.getByRole("button",{name:"加入自选",exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole("button",{name:"写论点",exact:true}).count(),0);
    ledgerError = false;
    await recovery.getByRole("button",{name:"重试台账"}).click();
    await recovery.waitFor({state:"hidden"});
    // 个股页记住上次看的那只：不带代码再进来，落到 002058 的走势
    await page.goto(base+"workbench");
    await page.waitForURL("**/workbench?symbol=002058**");
    await page.getByRole("region",{name:"我的观察"}).waitFor();
    assert.deepEqual(consoleErrors.filter(message=>message.includes("Maximum update depth")),[]);
  } finally {
    await browser.close();
    await server.close();
    fs.rmSync(cache,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
