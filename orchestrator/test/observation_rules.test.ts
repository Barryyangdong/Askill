import test from "node:test";
import assert from "node:assert/strict";
import "../src/finance/register.ts";
import {evaluateRule, hitNote} from "../src/finance/observation_rules.ts";
import os from "node:os";
import {ledgerCheck, type ServiceContext} from "../src/service.ts";
const quote={name:"公开样例",price:10,pct:2,amount_yuan:5000000,limit_up:11,limit_down:9,quote_time:"20261116093030"};
test("conditions only evaluate fresh post-creation readings; missing never becomes zero",()=>{
  const rule={metric:"price" as const,operator:"gte" as const,value:10};
  const now=new Date("2026-11-16T09:31:00+08:00");
  assert.equal(evaluateRule(rule,quote,now,"2026-11-16T09:30:00+08:00").status,"triggered");
  assert.equal(evaluateRule(rule,quote,now,"2026-11-16T09:30:45+08:00").status,"unknown");
  assert.equal(evaluateRule(rule,{...quote,price:null},now,"2026-11-15").status,"unknown");
  assert.equal(evaluateRule(rule,quote,new Date("2026-11-16T10:00:00+08:00"),"2026-11-15").status,"unknown");
  assert.equal(evaluateRule({...rule,value:11},quote,now,"2026-11-15").status,"waiting");
});

test("触及涨停 / 跌停:按涨跌停价判定,不看 value;价格或涨跌停价缺失 = 无法判断",()=>{
  const now=new Date("2026-11-16T09:31:00+08:00");
  const up={metric:"limit_up" as const,operator:"gte" as const,value:0};
  const down={metric:"limit_down" as const,operator:"lte" as const,value:0};
  assert.equal(evaluateRule(up,quote,now,"2026-11-15").status,"waiting");
  assert.equal(evaluateRule(up,{...quote,price:11},now,"2026-11-15").status,"triggered");
  // 浮点读数差半分以内也算触及;value 写多少都不影响
  assert.equal(evaluateRule({...up,value:999},{...quote,price:10.996},now,"2026-11-15").status,"triggered");
  assert.equal(evaluateRule(up,{...quote,price:10.99},now,"2026-11-15").status,"waiting");
  assert.equal(evaluateRule(down,quote,now,"2026-11-15").status,"waiting");
  assert.equal(evaluateRule(down,{...quote,price:9.004},now,"2026-11-15").status,"triggered");
  assert.equal(evaluateRule(down,{...quote,price:9.01},now,"2026-11-15").status,"waiting");
  assert.deepEqual(evaluateRule(up,{...quote,limit_up:null},now,"2026-11-15"),{status:"unknown",reason:"涨停价缺失"});
  assert.deepEqual(evaluateRule(down,{...quote,limit_down:null},now,"2026-11-15"),{status:"unknown",reason:"跌停价缺失"});
  assert.deepEqual(evaluateRule(down,{...quote,price:null},now,"2026-11-15"),{status:"unknown",reason:"现价缺失"});
  // 行情过期照旧不判
  assert.equal(evaluateRule(up,{...quote,price:11},new Date("2026-11-16T10:00:00+08:00"),"2026-11-15").status,"unknown");
});

test("命中说明:涨跌停写成中文读数,保留「只确认读数」那句;其余指标沿用原文",()=>{
  const now=new Date("2026-11-16T09:31:00+08:00");
  const up={metric:"limit_up" as const,operator:"gte" as const,value:0};
  const r=evaluateRule(up,{...quote,price:12.34,limit_up:12.34},now,"2026-11-15");
  assert.equal(hitNote(up,r),"条件命中：触及涨停价 12.34（现价 12.34，行情时间 09:30:30）；来源：腾讯行情快照。只确认该读数，不判断投资观点成立。");
  const down={metric:"limit_down" as const,operator:"lte" as const,value:0};
  assert.match(hitNote(down,evaluateRule(down,{...quote,price:9},now,"2026-11-15")),/^条件命中：触及跌停价 9（现价 9，/);
  const price={metric:"price" as const,operator:"gte" as const,value:10};
  assert.equal(hitNote(price,evaluateRule(price,quote,now,"2026-11-15")),`条件命中：${JSON.stringify(evaluateRule(price,quote,now,"2026-11-15"))}；来源：腾讯行情快照。只确认该读数，不判断投资观点成立。`);
});

test("台账 schema 收 limit_up / limit_down,别的指标名照旧拒绝",()=>{
  const ctx={repoRoot:"",dataRoot:os.tmpdir(),python:"false",node:process.execPath} as ServiceContext;
  const rec=(metric:string)=>({type:"decision_point",statement:"触及涨停",rule:{metric,operator:"gte",value:0}});
  assert.equal(ledgerCheck(ctx,"criterion",rec("limit_up")),null);
  assert.equal(ledgerCheck(ctx,"criterion",rec("limit_down")),null);
  assert.notEqual(ledgerCheck(ctx,"criterion",rec("seal")),null);
});
