import assert from "node:assert/strict";
import test from "node:test";
import { visibleDistributions, visibleHoldings, visiblePlayerList, type VisiblePlayer } from "../src/verticals/finance/lib/playerVisibleStandings.ts";

test("公开榜按字段的实际披露人数统计，未知和零值分别处理", () => {
  const base: VisiblePlayer = {id:"1",name:"甲",dayReturn:null,totalReturn:null,rank:1,exposure:null,holdingsState:"partial",symbols:["600001"]};
  const rows = [
    base, {...base,id:"2",name:"乙",dayReturn:-.05,exposure:0,holdingsState:"empty",symbols:[]},
    {...base,id:"3",name:"丙",dayReturn:0,exposure:.3},
    {...base,id:"4",name:"丁",dayReturn:.05,exposure:.7},
    {...base,id:"5",name:"戊",dayReturn:-.01,exposure:1},
    {...base,id:"6",name:"己",dayReturn:.01,exposure:1.2},
  ];
  assert.deepEqual(visibleDistributions(rows).map(d => d.counts),[[1,1,1,1,1],[1,1,1,1,1]]);
  assert.deepEqual(visiblePlayerList(rows,"","dayReturn").map(r=>r.id),["4","6","3","5","2","1"]);
  assert.deepEqual(visiblePlayerList(rows," 甲 ","rank").map(r=>r.id),["1"]);
  assert.equal(visibleHoldings(base),"部分可见 · 600001");
  assert.equal(visibleHoldings(rows[1]),"明确空仓");
  assert.equal(visibleHoldings({...base,symbols:[],holdingsState:"unknown"}),"未披露或不可见");
});
