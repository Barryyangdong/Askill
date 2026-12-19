import test from "node:test";
import assert from "node:assert/strict";
import {checkModeSettings,modeTracePage} from "../src/finance/tactic_modes.ts";

test("时点对照只允许指定轴，仍拒绝探索口径",()=>{
  const settings={range:{months:6}};
  for(const contrast of ["buy_clock","sell_clock","expiry_clock"]) {
    assert.equal(checkModeSettings({...settings,contrast}).contrast,contrast);
    assert.throws(()=>checkModeSettings({...settings,contrast,execution:"explore"}));
  }
  assert.throws(()=>checkModeSettings({...settings,contrast:"unknown"}));
});

test("临界落选记录只在请求时展示，按日期和去向查询不改普通样本",()=>{
  const row={name:"样本",strategy_name:"首板",code:"600001",event_date:"2026-04-10",status:"counted"};
  const cut={...row,code:"600002",status:"rank_cut",rank_top:3,rank_in_strategy:4};
  const report={samples:[row],rank_cut_rows:[cut]};
  assert.equal(modeTracePage(report,{}).total,1);
  const q={include_cuts:true,filter:"rank_cut",term:"600002"};
  assert.equal(modeTracePage(report,q).rows[0]?.rank_in_strategy,4);
  assert.equal(modeTracePage(report,{...q,changes:true}).total,0);
  assert.equal(modeTracePage(report,{...q,end:"2026-04-09"}).total,0);
  assert.equal(report.samples.length,1);
});
