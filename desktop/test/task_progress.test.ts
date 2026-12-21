import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

const finance = "/src/verticals/finance/";
const created = "2026-12-16T09:44:00Z";
const debate = { id: "job-a", key: "debate:600001", title: "历史辩论", created_at: created, status: "failed" };
const run = { run_id: "run-a", symbol: "600002", name: "本次研究", status: "running", started_at: created, stages_done: 2, stages_total: 6 };

test("任务中心优先展示进行中的研究，仅用已返回阶段数，打开对应研究", async () => {
  await withRenderer(async r => {
    const { Tasks } = await r.load(finance + "pages/Tasks.tsx");
    const { taskJobsKey, taskRunsKey } = await r.load(finance + "lib/taskLists.ts");
    const { MemoryRouter } = await r.load("react-router-dom");
    const client = r.queryClient();
    const show = () => r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks"] }, createElement(Tasks)), {}, { client });
    client.setQueryData(taskJobsKey, [debate]);
    client.setQueryData(taskRunsKey(), [run]);
    const html = show(), text = textOf(html);
    assert.match(text, /1 个进行中/);
    assert.match(text, /本次研究.*已完成 2 \/ 6 阶段.*历史辩论/);
    assert.match(text, /查看研究进度/);
    assert.match(html, /href="\/research\?[^"]*symbol=600002[^"]*run=run-a/);
    assert.match(html, /<progress value="2" max="6"/);
    client.setQueryData(taskRunsKey(), [{ ...run, stages_done: null, stages_total: null }]);
    assert.doesNotMatch(show(), /<progress|0 \/ 6|NaN/);
    client.setQueryData(taskJobsKey, []);
    client.setQueryData(taskRunsKey(), []);
    assert.match(textOf(show()), /暂无后台任务.*深度研究.*多空辩论.*历史回测/);
  });
});

test("任务详情区分补充参数、失败和运行阶段，回到对应的原任务", async () => {
  await withRenderer(async r => {
    const { TaskDetail } = await r.load(finance + "pages/Tasks.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const detail = (values: object, stale = false) => r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks?job=job-a"] },
      createElement(TaskDetail, { detail: { ...debate, ...values }, explicit: true, stale, refresh() {} })), {});
    const backtest = detail({ key: "guided:backtest:x:y", status: "completed", outcome: "needs_input" });
    assert.match(backtest, /href="\/backtest\?job=job-a/);
    assert.match(textOf(backtest), /等待补充参数.*继续补充参数/);
    assert.doesNotMatch(textOf(backtest), /中止任务|查看回测结果/);
    const failed = detail({ error: "任务已中断" });
    assert.match(failed, /href="\/debate\?[^"]*symbol=600001[^"]*job=job-a/);
    assert.match(textOf(failed), /未完成.*任务已中断/);
    assert.doesNotMatch(textOf(failed), /中止任务/);
    const running = { status: "running", events: [{ seq: 1, event: { type: "state", state: {
      stages: [{ id: "bull", label: "多方", status: "done" }, { id: "bear", label: "空方", status: "running" }],
    } } }] };
    assert.match(textOf(detail(running)), /已完成 1 \/ 2 阶段.*空方.*中止任务/);
    assert.match(detail(running, true), /<button[^>]*disabled[^>]*>中止任务/);
    assert.doesNotMatch(textOf(detail({ status: "cancelling" })), /中止任务/);
  });
});

test("增量更新保留各阶段最新预览和最终状态，跳过心跳和回测明细", async () => {
  await withRenderer(async r => {
    const { latestTaskEvents } = await r.load(finance + "pages/Tasks.tsx");
    const events = [
      { type: "state" }, { type: "preview", stage: "bull" }, { type: "preview", stage: "bear" },
      { type: "preview", stage: "bull" }, { type: "heartbeat" }, { type: "guided_data" }, { type: "done" },
    ].map((event, seq) => ({ event, seq }));
    const first = latestTaskEvents(events.slice(0, 3));
    assert.deepEqual(latestTaskEvents(first.concat(events.slice(3))).map((row: {seq:number}) => row.seq).sort(), [2, 3, 6]);
  });
});
