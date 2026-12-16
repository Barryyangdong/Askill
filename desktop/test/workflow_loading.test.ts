import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
test('任务首屏区分正在读取与空列表，深链接显示读取目标',async()=>{
 await withRenderer(async r=>{
  const {Tasks}=await r.load('/src/verticals/finance/pages/Tasks.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const html=r.html(()=>createElement(MemoryRouter,{initialEntries:['/tasks?job=example']},createElement(Tasks)),{});
  const text=textOf(html);
  assert.match(text,/正在读取任务列表/);
  assert.match(text,/正在读取所选任务/);
  assert.doesNotMatch(text,/还没有后台任务/);
  assert.match(text,/待处理/);
  assert.match(text,/数据源 正在读取/);
  assert.doesNotMatch(text,/今天没有故障|0 项最近失败/);
 });
});
test('刷新资料库链接仍通向该次研究，返回携带同一运行编号',async()=>{
 await withRenderer(async r=>{
  const {MyReports}=await r.load('/src/verticals/finance/pages/MyReports.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const {AiPageProvider}=await r.load('/src/core/ai/pageContext.tsx');
  for (const id of ['run-1','run-2']) {
   const html=r.html(()=>createElement(MemoryRouter,{initialEntries:['/my-reports?run='+id+'&symbol=600000']},createElement(AiPageProvider,{},createElement(MyReports))),{});
   const link=html.match(/href="([^"]+)"[^>]*>打开本次研究进度与结果/);
   assert.ok(link);
   const url=new URL(link[1].replaceAll('&amp;','&'),'https://test.invalid');
   assert.equal(url.pathname,'/research');assert.equal(url.searchParams.get('run'),id);
   assert.equal(url.searchParams.has('symbol'),false);
   assert.equal(new URL(url.searchParams.get('returnTo')!,'https://test.invalid').searchParams.get('run'),id);
  }
 });
});
