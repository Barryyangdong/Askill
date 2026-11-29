import assert from 'node:assert/strict';
import test from 'node:test';
import { readPlayerTable, playerTablePayload } from '../src/verticals/finance/lib/playerTable.ts';
import { combinePlayerPages } from '../src/verticals/finance/lib/playerTablePages.ts';
import { discardPlayerTableDraft, listPlayerTableDrafts, onPlayerTableDraftCommitted,
  readPlayerTableDraft, savePlayerTableDraft } from '../src/verticals/finance/lib/playerTableDrafts.ts';

test('表格保留官网披露和主动报单两种状态',()=>{
  const table=readPlayerTable('编号\t选手\t报单状态\n1\t甲\t榜单已披露\n2\t乙\tpublished\n3\t丙\t已报单');
  const result=playerTablePayload(table,{id:0,name:1,state:2},{matchId:'m',matchName:'赛事',divisionId:'all',divisionName:'全场',date:'2025-01-07',previousTradeDate:'',rankComplete:false});
  assert.deepEqual(result.players.map(p=>p.state),['published','published','reported']);
});

test('资格失效锁定所有草稿，同场重新核验后继续第四页，按预览版本清理',()=>{
  const member={userId:'10',checkedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+600000).toISOString(),
    expired:false,matches:[{matchId:'m',name:'赛事',spmatchSeq:'88'}]};
  const expired={...member,expiresAt:new Date(0).toISOString()};
  const meta={matchId:'m',matchName:'赛事',divisionId:'a',divisionName:'甲组',date:'2025-01-07',previousTradeDate:'',rankComplete:false};
  const mapping={name:0,id:1};
  const raw=(i:number)=>'昵称\t参赛编号\n选手'+i+'\t'+i;
  const page=(i:number)=>playerTablePayload(readPlayerTable(raw(i)),mapping,meta);
  const staged=[1,2,3].map(page).reduce(combinePlayerPages);
  const table=readPlayerTable(raw(4));
  const draft={meta,mapping,staged,stagedSequence:'88',pageSequence:'88',stagedMaskedRank:true,raw:raw(4),table,lastColumns:table.columns};
  savePlayerTableDraft(member,'a1',draft);
  savePlayerTableDraft(member,'b1',{...draft,staged:null,meta:{...meta,divisionId:'b',divisionName:'乙组'}});
  savePlayerTableDraft(member,'a2',{...draft,staged:null,meta:{...meta,date:'2025-01-08'}});
  for(const locked of [expired,{...member,expired:true},{...member,userId:'11'},{...member,matches:[]},
    {...member,matches:[{matchId:'other',name:'其他'}]},{...member,matches:[{...member.matches[0],spmatchSeq:'99'}]}]){
    assert.deepEqual(listPlayerTableDrafts(locked),[]);
    assert.equal(readPlayerTableDraft(locked,'m','a1'),undefined);
    savePlayerTableDraft(locked,'a1',{...draft,raw:'unverified'});
    discardPlayerTableDraft(locked,'m','a1');
  }
  const renewed={...member,checkedAt:new Date(Date.now()+1).toISOString()};
  assert.deepEqual(listPlayerTableDrafts(renewed).map(d=>[d.divisionId,d.date]),
    [['a','2025-01-07'],['b','2025-01-07'],['a','2025-01-08']]);
  assert.equal(readPlayerTableDraft(renewed,'other','a1'),undefined);
  const restored=readPlayerTableDraft(renewed,'m','a1')!;
  assert.deepEqual(restored,draft);
  const merged=combinePlayerPages(restored.staged,playerTablePayload(restored.table!,restored.mapping,restored.meta));
  assert.deepEqual(merged.players.map(p=>p.id),['1','2','3','4']);
  const commitOld=onPlayerTableDraftCommitted(renewed,'m','a1');
  savePlayerTableDraft(renewed,'a1',{...draft,raw:raw(5),table:undefined});
  commitOld(merged);
  assert.equal(readPlayerTableDraft(renewed,'m','a1')?.raw,raw(5));
  const commitNew=onPlayerTableDraftCommitted(renewed,'m','a1');
  commitNew({...merged,date:'2025-01-08'});
  assert.ok(readPlayerTableDraft(renewed,'m','a1'));
  commitNew(merged);
  assert.deepEqual(listPlayerTableDrafts(renewed).map(d=>d.id),['b1','a2']);
  for(const d of listPlayerTableDrafts(renewed)) discardPlayerTableDraft(renewed,'m',d.id);
});
