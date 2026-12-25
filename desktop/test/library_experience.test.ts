import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
test('资料正文依据真实页码分段，引用页缺失明确提示',async()=>{
 await withRenderer(async r=>{
  const {reportPages,ReportText}=await r.load('/src/verticals/finance/components/ReportText.tsx');
  assert.deepEqual(reportPages('前言\n--- 第 1 页 ---\n第一页\n--- 第 3 页 ---\n第三页'),[{page:null,text:'前言\n'},{page:'1',text:'第一页'},{page:'3',text:'第三页'}]);
  const text=textOf(r.html(ReportText,{text:'--- 第 1 页 ---\n正文',page:'2'}));
  assert.match(text,/预览中没有第 2 页标记/);
  assert.deepEqual(reportPages('无分页正文'),[{page:null,text:'无分页正文'}]);
 });
});
test('资料与研究记录首屏显示读取状态而不是错误空态',async()=>{
 await withRenderer(async r=>{
  const {MemoryRouter}=await r.load('react-router-dom');
  const {AiPageProvider}=await r.load('/src/core/ai/pageContext.tsx');
  const {MyReports}=await r.load('/src/verticals/finance/pages/MyReports.tsx');
  const report=textOf(r.html(()=>createElement(MemoryRouter,{},createElement(AiPageProvider,{},createElement(MyReports))),{}));
  assert.match(report,/正在读取本地资料库/);assert.doesNotMatch(report,/还没有归档的研报/);
  const {Notes}=await r.load('/src/verticals/finance/pages/Notes.tsx');
  const notes=textOf(r.html(()=>createElement(MemoryRouter,{},createElement(AiPageProvider,{},createElement(Notes))),{}));
  assert.match(notes,/正在同步研究记录/);assert.doesNotMatch(notes,/还没有记录。在/);
 });
});
test('研究记录一条都没有时：写明记录从哪来，去处是真会产生记录的多空辩论',async()=>{
 await withRenderer(async r=>{
  const {MemoryRouter}=await r.load('react-router-dom');
  const {NotesEmpty}=await r.load('/src/verticals/finance/pages/Notes.tsx');
  const html=r.html(()=>createElement(MemoryRouter,{},createElement(NotesEmpty)),{});
  assert.match(textOf(html),/还没有研究记录 多空辩论做完会自动存到这里；AI 回答、资讯解读下面点「存进研究记录」的也在这里。.*做一场多空辩论/);
  assert.match(html,/<a[^>]*href="\/debate"[^>]*>做一场多空辩论<\/a>/);
  assert.doesNotMatch(textOf(html),/浏览产业链|→/);
 });
});
