import test from "node:test";
import assert from "node:assert/strict";
import "../src/finance/register.ts";
import {evaluateRule, hitNote, observationStep} from "../src/finance/observation_rules.ts";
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

test("命中说明写成人话:条件是什么、读到多少、几点的行情,不把给程序看的原文摆给人",()=>{
  const now=new Date("2026-11-16T09:31:00+08:00");
  const note=(rule:Parameters<typeof hitNote>[0],q=quote)=>hitNote(rule,evaluateRule(rule,q,now,"2026-11-15"));
  const tail="；来源：腾讯行情快照。只确认该读数，不判断投资观点成立。";
  assert.equal(note({metric:"limit_up",operator:"gte",value:0},{...quote,price:12.34,limit_up:12.34}),`条件命中：触及涨停价 12.34 元（现价 12.34 元，行情时间 09:30:30）${tail}`);
  assert.equal(note({metric:"limit_down",operator:"lte",value:0},{...quote,price:9}),`条件命中：触及跌停价 9 元（现价 9 元，行情时间 09:30:30）${tail}`);
  assert.equal(note({metric:"price",operator:"gte",value:10}),`条件命中：现价涨到 10 元（现价 ${quote.price} 元，行情时间 09:30:30）${tail}`);
  assert.equal(note({metric:"pct",operator:"gte",value:3},{...quote,pct:5.2}),`条件命中：涨跌幅≥ 3%（涨跌幅 +5.2%，行情时间 09:30:30）${tail}`);
  assert.equal(note({metric:"pct",operator:"lte",value:-3},{...quote,pct:-4}),`条件命中：涨跌幅≤ -3%（涨跌幅 -4%，行情时间 09:30:30）${tail}`);
  assert.equal(note({metric:"amount_yuan",operator:"gte",value:300000000},{...quote,amount_yuan:321456789}),`条件命中：成交额≥ 3 亿元（成交额 3.2146 亿元，行情时间 09:30:30）${tail}`);
});

test("台账 schema 收 limit_up / limit_down,别的指标名照旧拒绝",()=>{
  const ctx={repoRoot:"",dataRoot:os.tmpdir(),python:"false",node:process.execPath} as ServiceContext;
  const rec=(metric:string)=>({type:"decision_point",statement:"触及涨停",rule:{metric,operator:"gte",value:0}});
  assert.equal(ledgerCheck(ctx,"criterion",rec("limit_up")),null);
  assert.equal(ledgerCheck(ctx,"criterion",rec("limit_down")),null);
  assert.notEqual(ledgerCheck(ctx,"criterion",rec("seal")),null);
});

test("触达 / 收盘核验 / 人工复核三种方式:盘中首次触达只记下、收盘窗口再核一次,过期行情和错过收盘都不判",()=>{
  const day="2026-11-16";
  const hit=(time:string)=>({status:"triggered",reason:"",value:11,quote_time:"20261116"+time});
  const miss=(time:string)=>({status:"waiting",reason:"",value:9,quote_time:"20261116"+time});
  const rule=(mode?:"once"|"close"|"manual")=>({...(mode?{mode}:{}),metric:"price" as const,operator:"gte" as const,value:10});
  assert.deepEqual(observationStep(rule(),undefined,hit("094200"),day),{stage:"once",hit:true});
  assert.deepEqual(observationStep(rule("close"),undefined,hit("094200"),day),{stage:"touch",hit:true});
  assert.deepEqual(observationStep(rule("manual"),undefined,hit("094200"),day),{stage:"touch",hit:true});
  // 已经触达过:盘中再命中不重复记
  assert.equal(observationStep(rule("close"),{quote_time:"20261116094200"},hit("100000"),day),undefined);
  // 收盘窗口(15:00–15:05):上午触达过的,收盘没满足也要给结论
  assert.deepEqual(observationStep(rule("close"),{quote_time:"20261116094200"},miss("150000"),day),{stage:"close",hit:false});
  // 没触达过、收盘才满足:直接按收盘核验
  assert.deepEqual(observationStep(rule("close"),undefined,hit("150100"),day),{stage:"close",hit:true});
  assert.equal(observationStep(rule("close"),undefined,miss("150100"),day),undefined);
  // 错过收盘窗口、别的日子的行情、读数缺失:不判
  assert.equal(observationStep(rule("close"),{quote_time:"20261116094200"},miss("150600"),day),undefined);
  assert.equal(observationStep(rule(),undefined,{...hit("094200"),quote_time:"20261113094200"},day),undefined);
  assert.equal(observationStep(rule(),undefined,{status:"unknown",reason:"现价缺失"},day),undefined);
});

test("涨幅和成交额达到含等号，边界两侧按原规则核对", () => {
  const now = new Date("2026-11-16T09:31:00+08:00");
  const created = "2026-11-16T09:30:00+08:00";
  for (const metric of ["pct", "amount_yuan"] as const) {
    const value = metric === "pct" ? 3 : 5000000;
    const rule = { metric, operator:"gte" as const, value };
    const results = [value - 0.01, value, value + 0.01].map(n =>
      evaluateRule(rule, { ...quote, [metric]: n }, now, created).status);
    assert.deepEqual(results, ["waiting", "triggered", "triggered"]);
  }
});
