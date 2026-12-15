import { BackgroundJobs } from "../src/background_jobs.ts";
import {startGuidedJob} from "../src/guided_background.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { detachRecords, recordPage } from "../src/guided_records.ts";
test("task details stay in this data directory, detached, paged and immutable",async()=>{
 const root=mkdtempSync(join(tmpdir(),"record-test-"));
 try{
  const id="abc-123";
  const raw={result:{ui_only:{records:{rows:Array.from({length:20},(_,i)=>({code:i<19?"XYZ":"A",date:"2026-01-02"}))}}}};
  await detachRecords(root,id,raw);
  assert.equal(JSON.stringify(raw).includes("XYZ"),false);
  assert.equal((await recordPage(root,id,{group:"rows",code:"xy",page:"2"}))?.rows[0]?.seq,17);
  assert.equal(await recordPage(root+"-other",id,{group:"rows"}),null);
  assert.equal(await recordPage(root,"../bad",{group:"rows"}),null);
  assert.equal((await recordPage(root,id,{group:"rows",start:"2026-01-03"}))?.total,0);
  await detachRecords(root,id,{result:{ui_only:{records:{rows:[]}}}});
  assert.equal((await recordPage(root,id,{group:"rows"}))?.total,20);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test("reopening a finished job reads the original rows, not the event payload",async()=>{
 const root=mkdtempSync(join(tmpdir(),"reopen-"));
 try{
  const jobs=new BackgroundJobs(root);
  const id=await startGuidedJob(jobs,"demo","session","one","Test",async(_signal,_phase,emit,taskId)=>{
   const out=await detachRecords(root,taskId,{ok:true,result:{ui_only:{records:{example:[{code:"XYZ",date:"2026-01-02"}]}}}});
   emit(out);
   return {status:"complete",message:"ok",report:"ok",tool_result:out};
  },()=>{});
  // 等任务跑完(本机版后台任务没有 settled(),按状态轮询)
  for(let i=0;i<200;i++){const j=await jobs.get(id);if(j&&!["running","cancelling"].includes(j.status))break;await new Promise(r=>setTimeout(r,10));}
  jobs.close();
  const reopened=new BackgroundJobs(root);
  const job=await reopened.get(id);
  assert.equal(job?.status,"completed");
  assert.doesNotMatch(JSON.stringify(job),/XYZ/);
  assert.equal((await recordPage(root,id,{group:"example"}))?.rows[0]?.code,"XYZ");
  reopened.close();
 }finally{rmSync(root,{recursive:true,force:true});}
});
