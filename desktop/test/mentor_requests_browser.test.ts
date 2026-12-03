import test, {before,after,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {build,preview} from "vite";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && fs.existsSync(p));

const root=fileURLToPath(new URL("../",import.meta.url));
let assets:string|undefined;
let server:Awaited<ReturnType<typeof preview>>|undefined;
let origin:string;
before(async()=>{
  if (!chrome) return;
  assets=fs.mkdtempSync(path.join(os.tmpdir(),"askill-mentor-browser-"));
  // Exercise the real SPA without copying the archive or starting a dev watcher.
  await build({root,publicDir:false,logLevel:"error",build:{outDir:assets,copyPublicDir:false,minify:false,reportCompressedSize:false}});
  server=await preview({root,publicDir:false,logLevel:"error",build:{outDir:assets},
    preview:{host:"127.0.0.1",port:0,strictPort:false,open:false}});
  const address=server.httpServer.address();
  assert(address && typeof address==="object");
  origin="http://127.0.0.1:"+address.port;
});
after(async()=>{
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise<void>((resolve,reject)=>server!.httpServer.close(error=>error?reject(error):resolve()));
  }
  if (assets) fs.rmSync(assets,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});
// 2026-12 游资板块重构：「观点跟踪」「收盘复盘」两个视图不再挂在页面上（组件保留），这三条走页面的回归先停用；
// 新结构的页面行为见 mentor_hall.test.ts、mentor_journal.test.ts。两个视图若重新接回页面，把 RETIRED 改回 !chrome。
const RETIRED = "观点跟踪 / 收盘复盘已从游资板块下线";
async function mentorBrowser(t: TestContext, viewport?: {width:number;height:number}) {
  const {chromium} = createRequire(new URL("../../orchestrator/package.json",import.meta.url))("playwright-core");
  const browser = await chromium.launch({executablePath:chrome,headless:true,chromiumSandbox:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport});
  page.on("pageerror",(error:Error)=>t.diagnostic("页面异常："+error.message));
  await page.route("**/*", (route:import("playwright-core").Route)=>{
    const url = new URL(route.request().url());
    if (url.origin!==origin) return route.abort();
    if (url.pathname==="/api/ledger") return route.fulfill({json:{records:{note:[],watch:[]},labels:{enums:{}},kinds:{}}});
    if (url.pathname==="/api/notify") return route.fulfill({json:{inbox:{unread:0}}});
    if (url.pathname.startsWith("/api/")) return route.fulfill({status:503,json:{error:"unavailable",message:"未提供的测试资料"}});
    return route.continue();
  });
  return {page,origin};
}

test("已接入模型的长篇当下观点滚到底后，侧栏仍在视口内", {skip: RETIRED, timeout: 120_000}, async t => {
  const {page,origin}=await mentorBrowser(t,{width:1200,height:600});
  await page.addInitScript(() => {
    localStorage.setItem("vr-llm", JSON.stringify({schemaVersion:2, source:{provider:"cli-codebuddy", model:"codebuddy", baseURL:"", apiKey:""}}));
  });
  const mentor = {id:"sample", name:"示例人物"};
  const date = "2026-11-27";
  const frame = {id:"close", date, asOf:date+"T15:00:00+08:00", slot:"收盘", facts:[], gaps:[]};
  const watches = [
    {id:"first",mentorId:mentor.id,mentorName:mentor.name,theme:"人物甲的观察"},
    {id:"second",mentorId:"other",mentorName:"对照人物",theme:"人物乙的观察"},
  ].map(watch => ({...watch,date,frameId:frame.id,viewId:"archive",asOf:frame.asOf,role:"题材",play:"核对承接",
    trigger:"延续",cancel:"转弱",status:"待确认",reason:"等待后续截面"}));
  const view = {id:"archive", mentorId:mentor.id, mentorName:mentor.name, mode:"ai", headline:"盘面判断",
    summary:"我会跟踪前排和后排能否形成呼应。".repeat(200), directions:[], evidence:[], evidenceIds:[]};
  await page.route(/\/api\/mentors(?:$|\/)/, route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/mentors") return route.fulfill({json:{mentors:[mentor]}});
    if (pathname === "/api/mentors/sample/viewpoint") return route.fulfill({json:{date, frame, frames:[frame], view, history:[], watches, gaps:[]}});
    return route.fulfill({status:503, json:{error:"unavailable",message:"测试服务暂不可用"}});
  });
  await page.goto(new URL("/distillation?view=desk&mentor=sample&frame=close&version=archive", origin).href, {waitUntil:"commit"});
  const question = page.getByRole("textbox", {name:"关于此人物和截面的问题"});
  await question.waitFor({state:"attached",timeout:20000}).catch(async error=>{
    throw new Error("观点表单未出现。页面内容："+(await page.locator("body").innerText()).slice(0,1200),{cause:error});
  });
  assert(await page.evaluate(() => document.scrollingElement!.scrollHeight <= innerHeight + 1));
  const sidebar = page.getByRole("complementary", {name:"产品侧栏"});
  const firstTop = (await sidebar.boundingBox())!.y;
  await page.mouse.move(800,450);
  await page.mouse.wheel(0,8000);
  await page.waitForFunction(() => {
    const main = document.querySelector("main")!;
    return main.scrollTop > 100 && main.scrollTop + main.clientHeight >= main.scrollHeight - 1;
  });
  await page.mouse.wheel(0,8000);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.scrollY),0);
  assert.equal((await sidebar.boundingBox())!.y,firstTop);
  const field = await question.boundingBox();
  assert(field && field.y >= 0 && field.y + field.height <= 600);
  await t.test("刷新保持历史截面与版本，观察默认限于当前人物", async () => {
    const originalUrl = page.url();
    const time = page.getByRole("button", {name:/11月27日 · 收盘/});
    await time.click();
    const refresh = page.getByRole("button",{name:"刷新当前数据"});
    await refresh.focus();
    await page.keyboard.press("Escape");
    assert.equal(await time.getAttribute("aria-expanded"),"false");
    await time.click();
    const request = page.waitForRequest(req => req.url().endsWith("/sample/viewpoint"));
    await refresh.click();
    const payload = (await request).postDataJSON();
    assert.equal(payload.frameId,frame.id);
    assert.equal(payload.viewId,"archive");
    assert.equal(page.url(),originalUrl);
    const navigation = page.getByRole("navigation",{name:"观点内容"});
    await navigation.getByRole("button",{name:"我的观察"}).click();
    await page.getByRole("heading",{name:/人物甲的观察/}).waitFor();
    const other = page.getByRole("heading",{name:/人物乙的观察/});
    assert.equal(await other.count(),0);
    await page.getByLabel("观察范围").selectOption("all");
    await other.waitFor();
    await navigation.getByRole("button",{name:"同盘对照"}).click();
    await page.getByLabel("对照人物",{exact:true}).waitFor();
    await navigation.getByRole("button",{name:"我的观察"}).click();
    assert.equal(await page.getByLabel("观察范围").inputValue(),"all");
    await navigation.getByRole("button",{name:"出击方向"}).click();
    await page.getByRole("heading",{name:"盘面判断"}).waitFor();
    assert.equal(await navigation.getByRole("button",{name:"出击方向",pressed:true}).count(),1);
    assert.equal(page.url(),originalUrl);
  });
});

test("收盘复盘初次生成、核验失败和重试成功时均保留可读的判断及对应依据", {skip: RETIRED, timeout:120_000}, async t=>{
  const {page,origin}=await mentorBrowser(t);
  await page.addInitScript(()=>localStorage.setItem('vr-llm',JSON.stringify({schemaVersion:2,source:{provider:'cli-codebuddy',model:'codebuddy',baseURL:'',apiKey:''}})));
  const date='2026-11-27',id='sample';
  const evidence=[{id:'tape',kind:'market',date,title:'首板晋级',text:'此前首板的股票中有一部分继续封住。',source:'本地行情'},
    {id:'method',kind:'behavior',date:'2018-06-01',title:'接力方法',text:'判断换手后的承接。',source:'公开资料'}];
  const claim=(text:string)=>({title:'判断',text,evidenceIds:['method','tape']});
  const verdict={judgment:claim('有接力，分歧仍在。'),focus:claim('接下来看昨天封板的股票。'),reversal:claim('如果前排补跌，就要下调对接力的判断。')};
  const first=Promise.withResolvers<void>();
  let runs=0;
  await page.route('**/api/mentors',route=>route.fulfill({json:{mentors:[{id,name:'示例人物'}]}}));
  await page.route('**/api/mentors/sample/*',async route=>{
    const action=new URL(route.request().url()).pathname.split('/').pop();
    if(action==='insight') return route.fulfill({json:{mentorId:id,mentorName:'示例人物',date,basis:'closed',asOf:date+'T08:00:00Z',
      status:'ready',headline:'当日行情',summary:'',reasoning:verdict.judgment,closeVerdict:verdict,evidence,gaps:[],conditions:[],savedMetrics:[]}});
    if(action==='synthesis'){
      if(++runs===1){await first.promise;return route.fulfill({json:{mode:'local',text:verdict.judgment.text,evidenceIds:['method','tape'],note:'方向段引用的行情与该方法不匹配。'}});}
      return route.fulfill({json:{mode:'ai',text:'我看到接力仍有分歧。\n\n我先看昨日首板。\n\n要是前排补跌，我就调低预期。',evidence,evidenceIds:['tape','method']}});
    }
    return route.fulfill({json:[]});
  });
  try {
    await page.goto(origin+'/distillation?mentor=sample&view=insight&date='+date);
    const card=page.locator('.mentor-verdict');
    await card.getByText(verdict.judgment.text,{exact:true}).waitFor();
    assert.equal(await card.locator('.mentor-close-reading > section').count(),3);
    await card.getByText('查看收盘判断依据').click();
    await card.getByRole('button',{name:/首板晋级/}).click();
    await card.getByText(evidence[0].text,{exact:true}).waitFor();
    first.resolve();
    await card.getByText('AI 稿未采用 · 查看原因').click();
    await card.getByText('方向段引用的行情与该方法不匹配。').waitFor();
    assert(await card.getByText(verdict.reversal.text,{exact:true}).isVisible());
    await card.getByRole('button',{name:'重试 AI 研判'}).click();
    await card.getByText('我先看昨日首板。',{exact:true}).waitFor();
    assert.equal(await card.locator('.mentor-close-reading > section').count(),3);
    assert.equal(await card.getByText(verdict.focus.text,{exact:true}).count(),0);
    assert.equal(runs,2);
  } finally {first.resolve();}
});

test("人物切换隔离迟到的回复，依据变更后保留草稿，刷新失败后能恢复", {skip: RETIRED, timeout: 120_000}, async t => {
  const {page,origin}=await mentorBrowser(t);
  const late = Promise.withResolvers<void>();
  const oldReplyDelivered = Promise.withResolvers<void>();
  try {
    const date = "2026-11-26";
    let version = 1, failRead = false, conditionCount = 0;
    const bases: string[] = [];
    const names: Record<string, string> = {a: "人物甲", b: "人物乙"};
    await page.route("**/api/mentors", route => route.fulfill({json: {mentors: Object.entries(names).map(([id, name]) => ({id, name}))}}));
    await page.route("**/api/mentors/*/*", async route => {
      const [, , , id, action] = new URL(route.request().url()).pathname.split("/");
      const {basis, question} = route.request().postDataJSON();
      if (action === "insight") {
        if (failRead) {await route.fulfill({status: 503, json: {error: "unavailable", message: "测试服务内部故障"}}); return;}
        await route.fulfill({json: {mentorId: id, mentorName: names[id], date, basis: "v" + version,
          status: "partial", headline: names[id] + "收盘事实", summary: "", evidence: [], gaps: [], savedMetrics: [],
          conditions: [{metric: "limit_up_count", direction: "up", reason: "观察涨停家数"}]}});
        return;
      }
      if (action === "condition") conditionCount++;
      if (action === "ask") bases.push(basis);
      if (basis !== "v" + version) {
        await route.fulfill({status: 409, json: {error: "stale_mentor_basis", message: "依据已更新"}}); return;
      }
      const response = {json: {mode: "local", text: names[id] + "的检索结果", evidenceIds: []}};
      if (question === "等待旧回复") {
        await late.promise;
        // The old request can already have been aborted by the browser.
        await route.fulfill(response).catch(() => {});
        oldReplyDelivered.resolve();
      } else await route.fulfill(response);
    });
    const url = origin + "/distillation";
    await page.goto(url + "?view=insight&mentor=missing");
    await page.getByText("找不到链接中的人物，请重新选择。").waitFor({timeout:20000}).catch(async error=>{
      throw new Error("人物列表未就绪。页面内容："+(await page.locator("body").innerText()).slice(0,1200),{cause:error});
    });
    async function pickPerson(name: string) {
      await page.getByRole("button", {name: "选择研判人物"}).click();
      await page.getByRole("button", {name, exact:true}).click();
    }
    async function refreshReport() {
      await page.locator(".mentor-time-trigger").click();
      await page.getByRole("button", {name:"刷新当前数据"}).click();
    }
    await pickPerson("人物甲");
    const input = page.getByLabel("关于 " + date + " 的问题");
    const send = page.getByRole("button", {name: "发送追问"});
    await input.fill("保留这条追问");
    version++;
    await send.click();
    await page.getByText("研判依据已更新，请核对最新资料后再提交。").waitFor();
    assert.equal(await input.inputValue(), "保留这条追问");
    assert.deepEqual(bases, ["v1"]);
    await send.click();
    await page.getByText("人物甲的检索结果").waitFor();
    assert.deepEqual(bases, ["v1", "v2"]);
    version++;
    const conditionRefresh = page.waitForResponse(r => r.url().endsWith("/insight"));
    await page.getByRole("button", {name: "加入验证"}).click();
    await conditionRefresh;
    await input.waitFor();
    assert.equal(conditionCount, 1);
    await input.fill("等待旧回复");
    const pending = page.waitForRequest(r => r.url().endsWith("/ask"));
    await send.click();
    await pending;
    await pickPerson("人物乙");
    await page.getByRole("heading", {name: "人物乙收盘事实"}).waitFor();
    late.resolve();
    await oldReplyDelivered.promise;
    assert.equal(await input.inputValue(), "");
    await input.fill("核对新人物");
    await send.click();
    await page.getByText("人物乙的检索结果").waitFor();
    assert.equal(await page.getByText("人物甲的检索结果").count(), 0);
    failRead = true;
    await refreshReport();
    await page.getByRole("alert").filter({hasText: "请稍后重试"}).waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(await page.getByText("人物乙收盘事实").count(), 0);
    failRead = false;
    await refreshReport();
    await page.getByRole("heading", {name: "人物乙收盘事实"}).waitFor();
  } finally {
    late.resolve();
  }
});
