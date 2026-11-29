import assert from "node:assert/strict";
import fs from "node:fs";
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {mentorRoute} from "../src/finance/mentors.ts";
import {snapshotKey,writeSnapshot} from "../src/snapshot.ts";
import {removeTestTemp} from "./helpers/temp_cleanup.ts";

const repoRoot=fileURLToPath(new URL("../../",import.meta.url));
const publicEdition=JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge/mentors/tgb-154034.json"),"utf8")).version.startsWith("public-methods-");

test("公开版通过正式收盘路由推演两位人物的方法，拒绝伪造原话、仓位和数字",{
  skip:publicEdition ? false : "此验收使用 Git 公开发行版的人物归纳档",
},async t=>{
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),"vra-public-mentor-close-"));
  t.after(()=>removeTestTemp(dataRoot));
  const ctx={dataRoot,repoRoot,python:"python",node:process.execPath};
  const date="2026-11-27";
  function snapshot(endpoint:string,extra:Record<string,unknown>,rows:Record<string,unknown>[]) {
    writeSnapshot(dataRoot,snapshotKey(endpoint,"",{date}),{endpoint,symbol:""},{
      fetched_at:date+"T16:00:00+08:00",envelope:{status:"ok",extra:{date,...extra},evidence:rows.map(r=>({...r,period:date}))},
    },()=>true);
  }
  snapshot("cn_shortline_daily",{settled:true},[
    {field:"money_effect_median_ret",value:2},{field:"promotion_rate",record_key:"1进2",value:0.2},
    {field:"broken_rate",value:0.1},{field:"ladder_highest",value:3},
  ]);
  snapshot("cn_shortline_themes",{settled:true},[{field:"topic_limit_up",record_key:"机器人",value:12}]);
  snapshot("cn_market_breadth_history",{exchange_close_dates:{SH:date,SZ:date,BJ:date}},["SH","SZ","BJ"].flatMap(ex=>
    ["market_up_count","market_down_count","market_flat_count"].map(field=>({field,value:5,record_key:"exchange|"+ex,source:"tdx"}))));
  const prompts:string[]=[];
  const provider=createServer(async(req,res)=>{
    let body="";
    for await(const part of req) body+=part;
    const payload=JSON.parse(body);
    const prompt=payload.messages.map((m:{content:string})=>m.content).join("\n");
    prompts.push(prompt);
    const refs=(section:string)=>prompt.match(new RegExp(section+" 的观察切口：[^\\n]*\\n能支持这一段的来源：([^\\n]+)"))?.[1].match(/[PM]\d+/g) ?? [];
    const zhao=prompt.includes("赵老哥");
    const draft={
      judgment:{text:"昨日强股隔日仍有溢价，能否持续还得核对今天跟上的队伍",sources:refs("judgment")},
      focus:{text:zhao?"先核对昨天封板的股票今天还有没有接力，再看同组能否跟上":"先比较前排与同组跟随，只靠领涨股封住还难以确认板块持续",sources:refs("focus")},
      reversal:{trigger:"下个交易日前排掉队且跟随股持续回落",changedView:"就下调对板块持续接力的判断",sources:refs("reversal")},
    };
    if(payload.model==="quote") draft.focus.text="他曾说“明天一定继续涨停”";
    if(payload.model==="position") draft.focus.text="我今天已经买入了同一板块的股票";
    if(payload.model==="number") draft.focus.text="昨日涨停股今日涨幅中位数为99.33%";
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(draft)}}]}));
  });
  await new Promise<void>(resolve=>provider.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise<void>(resolve=>provider.close(()=>resolve())));
  const url="http://127.0.0.1:"+(provider.address() as AddressInfo).port+"/v1";
  const endpoint=(mentor:string,action:string,body:Record<string,unknown>)=>mentorRoute(ctx,"POST",[mentor,action],async()=>body).then(v=>JSON.parse(JSON.stringify(v)));
  const llm=(model:string)=>({provider:"custom",model,baseURL:url,apiKey:"test-local-model"});
  const focus=new Set<string>();
  for (const mentor of ["tgb-154034","tgb-1116585"]) {
    const view=await endpoint(mentor,"insight",{date});
    assert.equal(view.closeVoice,"editorial");
    const reply=await endpoint(mentor,"synthesis",{date,basis:view.basis,llm:llm("checked")});
    assert.equal(reply.mode,"ai",reply.note);
    assert.match(prompts.at(-1)!,/以观察者口吻/);
    for(const part of reply.text.split("\n\n")) {
      assert.match(part,/\[资料:[a-f0-9]{32}/);
      assert.doesNotMatch(part,/我|本人/);
    }
    assert.equal(reply.text.split("\n\n").length,3);
    focus.add(reply.text.split("\n\n")[1].replace(/\[资料:[^\]]+\]/g,""));
    assert.ok(reply.evidence.some((e:{id:string;url?:string})=>e.id.startsWith(mentor+"/playbook/") && e.url));
    const cached=await endpoint(mentor,"insight",{date,llm:llm("checked")});
    assert.deepEqual(cached.synthesis,reply);
    if(mentor==="tgb-154034") for(const model of ["quote","position","number"]) {
      const invalid=await endpoint(mentor,"synthesis",{date,basis:view.basis,llm:llm(model)});
      assert.equal(invalid.mode,"local");
      assert.equal(invalid.issue,"verification_failed");
    }
  }
  assert.equal(focus.size,2);
});
