import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer,textOf } from "./helpers/render.ts";
import { traceDiff, type Trace } from "../src/verticals/finance/shortline/watch/traceDiff.ts";

test("离开十分钟，途中离开与缺口能区分，截止之前看不到后续变化",async()=>{
  const trace:Trace={date:"2026-12-10",from:"10:20",time:"10:23",rows:[
    {time:"10:20",at:"10:20:21",stocks:[["000001","甲"],["000002","乙"]]},
    {time:"10:21",at:"10:21:04",stocks:[["000002","乙"]]},
    {time:"10:23",at:"10:23:05",stocks:[["000001","甲"],["000003","丙"]]},
  ]};
  const d=traceDiff(trace);
  assert.deepEqual(d.gaps,["10:22"]);
  assert.deepEqual(d.roster.map(x=>x.status),[1,2,3]);
  assert.equal(d.roster.at(-1)?.steps.at(-1)?.before,"10:21");
  assert.equal(traceDiff(trace,"10:21").roster.some(x=>x.code==="000003"),false);
  await withRenderer(async r=>{
    const { TraceSheet }=await r.load("/src/verticals/finance/shortline/watch/MarketTrace.tsx");
    const text=textOf(r.html(TraceSheet,{trace,jump() {}}));
    assert.match(text,/10:22.*中途变化 1.*甲.*上一时点 10:21.*定位 10:23/);
    const { CohortResult }=await r.load("/src/verticals/finance/shortline/CohortReview.tsx");
    const row={code:"000001",name:"甲",boards:1,high:true,phases:[null,null,null],next:2,outcome:"续板",ret:null};
    const html=r.html(CohortResult,{criterion:"original",result:{date:"2026-12-11",late:true,times:[],rows:[row,{...row,code:"000002",name:"乙",next:null,outcome:"炸板",ret:6.34}],more:[{name:"丙",code:"000003"}]}});
    assert.match(textOf(html),/事后补记.*原名单续板.*1 \/ 2.*乙.*炸板.*6.34%.*新增.*丙/);
  });
});

const file = "/src/verticals/finance/shortline/CohortReview.tsx";
const day = "2026-12-10";
const member = { name: "甲", code: "000001", boards: 2 };
const group = { id: "theme:样本", name: "样本", members: [member] };
const level = { ...group, id: "level:2", name: "2 板梯队" };
const archive = { date: day, groups: [group, level], items: [], available: true, previous: null, prior: [] };
const result = {
  date: "2026-12-11", times: ["09:26", null, "14:28"], late: null, more: null,
  rows: [
    { ...member, high: true, phases: [1.5, null, 10], next: 3, outcome: "续板", ret: null },
    { ...member, high: true, name: "乙", code: "000002", phases: [0, null, null], next: null, outcome: "炸板", ret: 1 },
    { ...member, high: false, name: "丙", code: "000003", boards: 1, phases: [null, null, null], next: null, outcome: "待核", ret: null },
  ],
};

test("涨停次日跟踪允许直接核对历史题材与板位，名单缺失时可改选，定稿前不能保存", () => withRenderer(async r => {
  const { CohortButton, ReviewGroups: Groups } = await r.load(file);
  const { MemoryRouter } = await r.load("react-router-dom");
  const ReviewGroups = (props:object) => createElement(MemoryRouter,null,createElement(Groups,props));
  assert.match(textOf(r.html(CohortButton, { day })), /涨停次日跟踪/);
  const render = (data: object, initial?: string, custom?: object) => {
    const client = r.queryClient();
    client.setQueryData(["shortline_cohorts", day], data);
    return textOf(r.html(ReviewGroups, { day, initial, custom, prior() {} }, { client }));
  };
  const text = render(archive);
  assert.match(text, /带到专属盯盘/);
  assert.match(text, /复盘日 2026-12-10.*题材或板位.*涨停 1 只.*不用先保存.*查看次日结果/);
  assert.match(text, /甲 000001 2 板.*观察理由.*锁定.*09:15 前.*09:15 起.*保存名单和理由/);
  assert.match(text, /题材新增涨停/);
  assert.doesNotMatch(render(archive, level.id), /题材新增涨停/);
  const absent = render(archive, "theme:已移除");
  assert.match(absent, /请选择其他分组.*该组没有定稿/);
  assert.doesNotMatch(absent, /保存名单和理由/);
  const pending = render({ ...archive, available: false, groups: [] });
  assert.match(pending, /等待复盘日的定稿天梯.*重新读取/);
  assert.doesNotMatch(pending, /保存名单和理由|查看次日结果/);
  const custom = { ...group, id: "custom:one", name: "自建名单", definition: [member.code, "000005"],
    members: [member, { name: "未涨停样本", code: "000005", boards: 0 }] };
  const managed = render(archive, custom.id, custom);
  assert.match(managed, /自建名单 · 1 只.*自建题材请先保存/);
  assert.doesNotMatch(managed, /未涨停样本|查看次日结果/);
  // 一屏一个主按钮：下一交易日收了盘，「查看次日结果」是主按钮；还没收盘，「保存名单和理由」才是
  const solid = (d: string) => {
    const client = r.queryClient();
    client.setQueryData(["shortline_cohorts", d], { ...archive, date: d });
    const html = r.html(ReviewGroups, { day: d, prior() {} }, { client });
    return [...html.matchAll(/<button[^>]*class="co-button"[^>]*>(.*?)<\/button>/g)].map(m => textOf(m[1]!));
  };
  assert.deepEqual(solid(day), ["查看次日结果"]);
  assert.deepEqual(solid("2999-12-31"), ["保存名单和理由"]);
}));

test("已保存的名单和理由不被后来的题材更新覆盖，等待次日定稿时保留核对入口", () => withRenderer(async r => {
  const { ReviewGroups: Groups } = await r.load(file);
  const { MemoryRouter } = await r.load("react-router-dom");
  const ReviewGroups = (props:object) => createElement(MemoryRouter,null,createElement(Groups,props));
  const client = r.queryClient();
  const saved = { ...group, criterion: "leader", reason: "核对最高板", written: "2026-12-10T13:15:00Z" };
  client.setQueryData(["shortline_cohorts", day], { ...archive, items: [saved],
    groups: [{ ...group, members: [{ ...member, name: "后来的样本" }] }] });
  const props = { day, initial: group.id, back() {}, prior() {} };
  const key = ["shortline_cohorts", day, group.id, saved.written];
  client.setQueryData(key, { ...archive, result: null });
  const pending = textOf(r.html(ReviewGroups, props, { client }));
  assert.match(pending, /带到专属盯盘/);
  assert.match(pending, /返回原复盘日.*已保存.*最高板晋级.*21:15.*核对最高板.*等待下一交易日.*重新核对.*甲/);
  assert.doesNotMatch(pending, /后来的样本|保存名单和理由/);
  client.setQueryData(key, { ...archive, result: { ...result, late: false } });
  assert.match(textOf(r.html(ReviewGroups, props, { client })), /收盘核对.*事前记录 · 已锁定/);
}));

test("逐股核对区分晋级、未晋级和待核，缺失时点不当作零，历史查看不算事前记录", () => withRenderer(async r => {
  const { CohortResult, cohortBuckets } = await r.load(file);
  const sets = cohortBuckets(result.rows);
  assert.deepEqual(sets.全部, result.rows);
  assert.deepEqual(sets.晋级, [result.rows[0]]);
  assert.deepEqual(sets.未晋级, [result.rows[1]]);
  assert.deepEqual(sets.待核, [result.rows[2]]);
  const text = textOf(r.html(CohortResult, { result, criterion: "original" }));
  assert.match(text, /历史对照 · 未保存观察.*原名单续板 1 \/ 3.*最高板晋级 1 \/ 2.*全部 3 晋级 1 未晋级 1 待核 1/);
  assert.match(text, /竞价 09:26 早盘 未留存 尾盘 14:28.*甲.*晋级至 3 板.*乙.*炸板.*丙.*待核/);
  assert.match(text, /待核表示收盘资料不全.*暂不能确认新增涨停数量/);
  assert.doesNotMatch(textOf(r.html(CohortResult, { result, criterion: "leader", level: true })), /题材新增|题材归因/);
}));
