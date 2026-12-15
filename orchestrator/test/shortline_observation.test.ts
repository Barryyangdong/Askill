import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { saveCohort, reviewCohorts } from "../src/finance/shortline/review_cohorts.ts";
import { snapshotKey, writeSnapshot } from "../src/snapshot.ts";
import type { ServiceContext } from "../src/service.ts";
const date="2026-12-10", day="2026-12-11", sig=new AbortController().signal;
const stock=(code:string,boards=1)=>({name:"公开样本"+code,code,boards,tags:["题材甲"]});
// 取数一律命中测试写好的快照;python 故意给个跑不起来的,真去取数就会失败
const ctxOf=():ServiceContext=>({repoRoot:fileURLToPath(new URL("../../",import.meta.url)),dataRoot:fs.mkdtempSync(path.join(os.tmpdir(),"cohorts-")),python:"python-disabled",node:process.execPath});

test("原名单固化与复现；事后补记不能改写事前记录；不齐的掉队名单保留待核",async()=>{
  const ctx=ctxOf(),other={...ctx,dataRoot:path.join(ctx.dataRoot,"other")};
  try {
    const endpoint="cn_shortline_board_ladder";
    const write=(root:string,d:string,prev_date:string,ss:ReturnType<typeof stock>[])=>writeSnapshot(root,snapshotKey(endpoint,"",{date:d}),{endpoint,symbol:""},
      {fetched_at:new Date().toISOString(),envelope:{status:"ok",extra:{result:{
        date:d,prev_date,settled:true,ladder:{available:true,reason_covered:ss.length,levels:[{boards:1,stocks:ss,fell:[{code:"000002",outcome:"炸板",ret:6.31}]}]}
      }}}},()=>true);
    for(const root of [ctx.dataRoot,other.dataRoot]){
      write(root,date,"2026-12-09",[stock("000001"),stock("000002"),stock("000003")]);
      write(root,day,date,[stock("000001",2),stock("000004")]);
    }
    const id="theme:题材甲", draft={action:"freeze",date,id,criterion:"original",reason:"原名单",written:"2000-01-01"};
    await saveCohort(ctx,draft,sig,new Date(day+"T09:14:59+08:00"));
    await assert.rejects(saveCohort(ctx,draft,sig),/不能覆盖/);
    const b=await saveCohort(other,draft,sig,new Date(day+"T09:15:00+08:00"));
    assert.equal(b.written,"2026-12-11T01:15:00.000Z");
    // 原名单固定之后,当天的天梯再变也不改记录
    write(ctx.dataRoot,date,"2026-12-09",[stock("000005")]);
    const first=await reviewCohorts(ctx,{date,id},sig);
    const late=await reviewCohorts(other,{date,id},sig);
    assert.ok("result" in first && first.result && "result" in late && late.result);
    assert.deepEqual([first.result.late,late.result.late],[false,true]);
    assert.deepEqual(first.result.rows.map(x=>x.outcome),["续板","炸板","待核"]);
    assert.deepEqual(first.result.more?.map(x=>x.code),["000004"]);
    assert.deepEqual(first.result.times,[null,null,null]);
    assert.equal(first.result.rows[1]?.ret,6.31);
  }finally{fs.rmSync(ctx.dataRoot,{recursive:true,force:true});}
});
