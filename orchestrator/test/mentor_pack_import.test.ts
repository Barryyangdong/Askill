import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createApiServer } from "../src/api.ts";

test("新人物从标准包 HTTP 导入，追加和重试保留原案例与已保存的学习记录", async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-import-"));
  const repoRoot=fileURLToPath(new URL("../../",import.meta.url));
  const token=randomUUID();
  const server=createApiServer({repoRoot,dataRoot:root,python:"python",node:process.execPath},{token,cookieLogin:false});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const base="http://127.0.0.1:"+address.port+"/mentors/";
  function request(route:string,input?:unknown) {
    return fetch(base+route,{method:input?"POST":"GET",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      ...(input!==undefined ? {body:JSON.stringify(input)} : {})});
  }
  const source="https://example.org/topic/1#r13";
  const quote={source:"原文",date:"2019-01-02 14:30",text:"观察公开的收盘条件",url:source};
  const id="sample-"+randomUUID();
  const item={id:"case-1",date:"2019-01-02",nextDate:"2019-01-03",prompt:"如何核对次日条件？",
    market:{pct:0.4,d5:1,d20:2},holdingCount:null,positionPct:null,
    reveal:{action:"unknown",summary:"样例只披露了观察条件。",sources:["测试记录"]}};
  const pack={formatVersion:1,id,name:"样例人物",version:"1",summary:"资料",quotes:[quote],cases:[item],methods:[
    {id:"check",title:"观察收盘",principle:"核对依据",trigger:"收盘",limits:"样本有限",quoteDate:quote.date,quoteUrl:source}],
    dialogues:[{date:quote.date,url:source,questionAuthor:"读者",answerAuthor:"样例人物",question:"依据是什么？",answer:quote.text}],
    records:[{kind:"image",date:quote.date,text:"OCR "+ "资料".repeat(50000),source:"本人配图",url:source}]};
  const schema=await (await request("pack-schema")).json();
  assert.ok(schema.properties.methods && schema.properties.dialogues && schema.properties.sourceExercises);
  const install=await request("import-pack",pack);
  assert.equal(install.status,200,await install.text());
  const get=async(route:string)=>(await request(route)).json();
  const profile=await get(id);
  assert.deepEqual(profile.methods[0].exampleIds,[]);
  assert.equal(profile.sourceExercises[0].quoteUrl,source);
  assert.equal(profile.archiveResources.dialogues,"/api/mentors/"+id+"/dialogues");
  assert.equal((await get(id+"/dialogues"))[0].answer,quote.text);
  assert.equal((await get(id+"/records"))[0].kind,"image");
  assert.equal(profile.cases[0].reveal,undefined);
  const submission=await request(id+"/attempt",{caseId:item.id,choice:"unknown",reason:"观察条件",condition:"盘面变化"});
  assert.equal(submission.status,200);
  assert.equal((await submission.json()).reveal.summary,item.reveal.summary);
  const repeated=await request("import-pack",pack);
  assert.equal(repeated.status,200);
  const more={...pack,version:"2",quotes:[quote,{...quote,date:"2019-01-03",url:source+"b"}]};
  assert.equal((await request("import-pack",more)).status,200);
  assert.equal((await get(id)).attempts.length,1);
  for(const rejected of [{...more,version:"3",cases:[]},{...more,id:"tuixue"},{...more,version:"3",methods:[{...pack.methods[0],quoteUrl:"https://example.org/missing"}]}]) {
    assert.notEqual((await request("import-pack",rejected)).status,200);
  }
  assert.equal((await get(id)).version,"2");
  assert.equal((await get(id)).cases.length,1);
});
