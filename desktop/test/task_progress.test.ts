import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

const finance = "/src/verticals/finance/";
const created = "2026-12-16T09:44:00Z";
const debate = { id: "job-a", key: "debate:600001", title: "历史辩论", created_at: created, status: "failed" };
const run = { run_id: "run-a", symbol: "600002", name: "本次研究", status: "running", started_at: created, stages_done: 2, stages_total: 6 };

/** 任务中心两份列表的查询键（深研那一份和个股页共用，键在 lib/query/personal.ts） */
async function listKeys(r: { load(path: string): Promise<any> }) {
  const { taskJobsKey } = await r.load(finance + "lib/taskLists.ts");
  const { taskRunsKey } = await r.load(finance + "lib/query/personal.ts");
  return { taskJobsKey, taskRunsKey };
}

test("任务中心优先展示进行中的研究，仅用已返回阶段数，打开对应研究", async () => {
  await withRenderer(async r => {
    const { Tasks } = await r.load(finance + "pages/Tasks.tsx");
    const { taskJobsKey, taskRunsKey } = await listKeys(r);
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
    const empty = textOf(show());
    assert.match(empty, /任务中心.*还没有任务.*要跑几分钟.*进度和结果回这里找.*深度研究.*多空辩论.*AI 回测/);
    assert.doesNotMatch(empty, /↗|历史回测|后台任务/);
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
    // 没做成的先给去重新发起的地方；什么都没写出来就不给「打开这一场」
    assert.match(failed, /href="\/debate\?symbol=600001[^"]*"[^>]*>去重新发起</);
    assert.doesNotMatch(textOf(failed), /打开辩论|打开这一场/);
    const wrote = detail({ error: "任务已中断", events: [{ seq: 1, event: { type: "state", state: { stages: [{ id: "bull", label: "多方", status: "done", text: "写完的一段" }] } } }] });
    assert.match(wrote, /href="\/debate\?[^"]*symbol=600001[^"]*job=job-a[^"]*"[^>]*>打开这一场</);
    assert.match(textOf(failed), /失败.*任务已中断.*没做成。可以重新发起。/);
    assert.doesNotMatch(textOf(failed), /中止任务/);
    const running = { status: "running", events: [{ seq: 1, event: { type: "state", state: {
      stages: [{ id: "bull", label: "多方", status: "done" }, { id: "bear", label: "空方", status: "running" }],
    } } }] };
    assert.match(textOf(detail(running)), /已完成 1 \/ 2 阶段.*正在写「空方」.*中止任务/);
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

test("没做完的任务写明做到哪、还能不能看、接下来怎么办", async () => {
  await withRenderer(async r => {
    const { Tasks, TaskDetail, TaskOverview } = await r.load(finance + "pages/Tasks.tsx");
    const { taskRows, runNote, jobNote } = await r.load(finance + "lib/taskResults.ts");
    const { taskJobsKey, taskRunsKey } = await listKeys(r);
    const { MemoryRouter } = await r.load("react-router-dom");
    const research = (status: string, done: number | null = 4) => ({ ...run, run_id: "run-" + status, status, stages_done: done, stages_total: done === null ? null : 6 });

    // 深度研究：各状态的含义照服务端的判定写，阶段数只用服务端给的
    assert.equal(runNote(research("incomplete")), "6 个阶段做完 4 个，报告能看，没做完的部分在研究里能看到。");
    assert.equal(runNote(research("failed", 2)), "没做成，6 个阶段做完 2 个，没有可看的报告。可以重新发起。");
    assert.equal(runNote(research("failed", null)), "没做成，没有可看的报告。可以重新发起。");
    assert.match(runNote(research("unvalidated")), /没通过最后的核对，不展示/);
    assert.match(runNote(research("stale")), /行情不是最新的/);
    for (const status of ["running", "finalizing", "complete", "cancelled"]) assert.equal(runNote(research(status)), null);

    // 辩论、回测
    assert.equal(jobNote({ ...debate, status: "failed" }), "没做成。可以重新发起。");
    assert.equal(jobNote({ ...debate, key: "guided:backtest:x", status: "failed" }), "没做成。可以回到 AI 回测重新发起。");
    assert.match(jobNote({ ...debate, status: "completed", outcome: "partial" }), /已经写出来的内容能看/);
    assert.match(jobNote({ ...debate, status: "completed", outcome: "needs_input" }), /回到原对话补上就能继续/);
    for (const status of ["running", "cancelled", "completed"]) assert.equal(jobNote({ ...debate, status }), null);

    // 数据过期不是「中断」；失败不再叫「未完成」（那是筛选的名字）
    const rows = taskRows([], [research("stale"), research("failed")]);
    assert.deepEqual(rows.map((row: { label: string }) => row.label).sort(), ["失败", "行情数据过期"]);

    // 列表里每条没做完的任务直接带这句话
    const client = r.queryClient();
    client.setQueryData(taskJobsKey, [{ ...debate, id: "job-p", title: "多空辩论 · 某公司", status: "completed", outcome: "partial" }]);
    client.setQueryData(taskRunsKey(), [research("incomplete"), research("failed", 2), research("complete", 6)]);
    const page = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks"] }, createElement(Tasks)), {}, { client }));
    assert.match(page, /全部.*进行中.*未完成.*3.*已完成/);
    assert.doesNotMatch(page, /待处理/);
    assert.match(page, /资料不完整.*6 个阶段做完 4 个，报告能看/);
    assert.match(page, /失败.*6 个阶段做完 2 个，没有可看的报告/);
    assert.match(page, /部分完成.*有阶段没做完，已经写出来的内容能看/);

    // 右侧概览：报告能看的给「打开研究报告」，不能看的不这么说
    const overview = (row: object, item: object) => textOf(r.html(() => createElement(MemoryRouter, null,
      createElement(TaskOverview, { row, run: item, open() {} })), {}));
    const [incomplete] = taskRows([], [research("incomplete")]);
    const [failedRun] = taskRows([], [research("failed", 2)]);
    assert.match(overview(incomplete, research("incomplete")), /报告能看.*打开研究报告/);
    assert.match(overview(failedRun, research("failed", 2)), /没有可看的报告.*查看这次研究/);
    assert.doesNotMatch(overview(failedRun, research("failed", 2)), /打开研究报告/);

    // 辩论部分完成：点名没做完的阶段
    const partial = { ...debate, status: "completed", outcome: "partial", events: [{ seq: 1, event: { type: "done", state: {
      stages: [{ id: "bull", label: "多方", status: "done" }, { id: "bear", label: "空方", status: "failed" }, { id: "referee", label: "综合判断", status: "pending" }],
    } } }] };
    const detail = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks?job=job-a"] },
      createElement(TaskDetail, { detail: partial, explicit: true, stale: false, refresh() {} })), {}));
    assert.match(detail, /部分完成.*没做完的阶段：空方、综合判断。已经写出来的内容在下面。/);

    // 还没有内容的阶段不留一条空的折叠行；有内容、有报错的才展开得开
    const stages = [{ id: "bull", label: "多方", status: "done", text: "多方的正文" }, { id: "bear", label: "空方", status: "failed", error: "这一段没写完" }, { id: "referee", label: "综合判断", status: "pending" }];
    const withBody = r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks?job=job-a"] },
      createElement(TaskDetail, { detail: { ...partial, events: [{ seq: 1, event: { type: "done", state: { stages } } }] }, explicit: true, stale: false, refresh() {} })), {});
    assert.match(withBody, /id="task-stage-bull"/);
    assert.match(withBody, /id="task-stage-bear"/);
    assert.doesNotMatch(withBody, /id="task-stage-referee"/);
    assert.match(textOf(withBody), /多方的正文.*这一段没写完/);
    // 任务已经结束：没轮到的那步写「没做」，不写「待开始」；没内容的格子点不开，也不指向一个不存在的地方
    assert.match(textOf(withBody), /02 · 未完成 空方 03 · 没做 综合判断/);
    assert.doesNotMatch(textOf(withBody), /待开始/);
    assert.match(withBody, /<button[^>]*data-state="pending"[^>]*disabled=""/);
    assert.doesNotMatch(withBody, /aria-controls="task-stage-referee"/);
    assert.match(withBody, /aria-controls="task-stage-bull"/);
    // 还在跑的照旧写「待开始」
    const going = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks?job=job-a"] },
      createElement(TaskDetail, { detail: { ...partial, status: "running", outcome: undefined, events: [{ seq: 1, event: { type: "state", state: { stages: [stages[0], { ...stages[1], status: "running", error: undefined }, stages[2]] } } }] }, explicit: true, stale: false, refresh() {} })), {}));
    assert.match(going, /02 · 进行中 空方 03 · 待开始 综合判断/);

    // 窄屏靠这个标记在列表和详情之间二选一：地址里点名了任务才算打开
    const board = (entry: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Tasks)), {}, { client });
    assert.match(board("/tasks?job=job-p"), /class="task-board" data-open=""/);
    assert.doesNotMatch(board("/tasks"), /data-open/);
    assert.match(textOf(board("/tasks?job=job-p")), /返回任务列表/);
  });
});

test("任务的名字写成「种类 · 股票名」：任务记录里只有代码，不能把一串数字摆给用户看", async () => {
  await withRenderer(async r => {
    const { jobTitle, taskRows } = await r.load(finance + "lib/taskResults.ts");
    const { Tasks } = await r.load(finance + "pages/Tasks.tsx");
    const { taskJobsKey, taskRunsKey } = await listKeys(r);
    const { MemoryRouter } = await r.load("react-router-dom");
    const nameOf = (code: string) => (code === "600001" ? "示例科技" : undefined);
    assert.equal(jobTitle({ key: "debate:600001", title: "600001" }, nameOf), "多空辩论 · 示例科技");
    assert.equal(jobTitle({ key: "debate:600002", title: "600002" }, nameOf), "多空辩论 · 600002", "名单里没有的先写代码");
    assert.equal(jobTitle({ key: "debate:600001", title: "600001" }), "多空辩论 · 600001");
    assert.equal(jobTitle({ key: "guided:backtest:a:b", title: "回测" }), "AI 回测", "刚开始还没有题目");
    assert.equal(jobTitle({ key: "guided:backtest:a:b", title: "突破 20 日均线" }), "AI 回测 · 突破 20 日均线");
    assert.equal(jobTitle({ key: "debate:600001", title: "多空辩论 · 示例科技" }), "多空辩论 · 示例科技", "已经写全的不重复加");
    assert.equal(taskRows([{ ...debate, title: "600001" }], [], nameOf)[0].title, "多空辩论 · 示例科技");

    // 列表和详情都不出光秃秃的代码
    const client = r.queryClient();
    client.setQueryData(taskJobsKey, [{ ...debate, title: "600001", status: "completed", outcome: "complete" }]);
    client.setQueryData(taskRunsKey(), []);
    const page = textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks"] }, createElement(Tasks)), {}, { client }));
    assert.match(page, /已完成.*多空辩论 · 600001/);
  });
});

test("点开任务的历史记录：从列表点开加一条，按返回键回到列表；直接打开的链接就地关掉", async () => {
  await withRenderer(async r => {
    const { taskHistory } = await r.load(finance + "lib/taskResults.ts");
    assert.deepEqual(taskHistory("", "job-a", false), { back: false, replace: false, fromList: true });
    assert.deepEqual(taskHistory("job-a", "job-b", true), { back: false, replace: true, fromList: true }, "任务之间切换不加历史");
    assert.deepEqual(taskHistory("job-a", "job-b", false), { back: false, replace: true, fromList: false });
    assert.equal(taskHistory("job-a", "", true).back, true, "从列表点开的，关掉就是退回去");
    assert.deepEqual(taskHistory("job-a", "", false), { back: false, replace: true, fromList: false });
  });
});

test("没做成的原因说人话：认得的几种换成说得清的话，其余照原话、去掉内部代号", async () => {
  await withRenderer(async r => {
    const { stageReason, unfinishedText } = await r.load(finance + "lib/taskResults.ts");
    const { TaskDetail } = await r.load(finance + "pages/Tasks.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    // 都是本机服务真写进任务记录的原话
    const restarted = "服务重启，任务已中断；已生成内容保留，未自动重复调用。";
    const citation = "引用了本轮资料包不存在的证据编号，已纠正一次仍未通过；本阶段正文不作为有效结论。";
    const noModel = "turn_failed:当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试。";
    const stages = [{ id: "bull", label: "多方立论", status: "done", text: "写完的一段" },
      { id: "bear_reply", label: "空方回应与修正", status: "failed", text: "", error: noModel },
      { id: "referee", label: "综合判断", status: "failed", text: "", error: citation }];
    const detail = (over: object) => textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/tasks?job=job-a"] },
      createElement(TaskDetail, { detail: { ...debate, title: "600001", events: [{ seq: 1, event: { type: "state", state: { stages } } }], ...over }, explicit: true, stale: false, refresh() {} })), {}));
    assert.equal(stageReason(citation), "写出来的内容没按规矩标明出处，程序没让它过");
    assert.equal(stageReason(noModel), "当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试。", "自己的机器自己接的 AI：怎么修照原话");
    assert.equal(stageReason("生成这一段的服务进程已中断，这一段没有写完"), "写到一半服务断了一下");
    assert.equal(unfinishedText([{ label: "空方质询", status: "failed", error: citation }, { label: "综合判断", status: "failed", error: citation }]),
      "空方质询（写出来的内容没按规矩标明出处，程序没让它过）、综合判断", "同一个原因只说一次");

    const partial = detail({ status: "completed", outcome: "partial" });
    assert.match(partial, /没做完的阶段：空方回应与修正（当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试）、综合判断（写出来的内容没按规矩标明出处，程序没让它过）。已经写出来的内容在下面。/);
    const failed = detail({ status: "failed", error: restarted });
    assert.ok(failed.includes(restarted), "任务停下来的原因照本机服务的原话");
    assert.match(failed, /没做成。可以重新发起。.*去重新发起/);
    const stopped = detail({ status: "cancelled", error: "任务已中止，已完成内容保留。", events: [{ seq: 1, event: { type: "state", state: {
      stages: [stages[0], { id: "referee", label: "综合判断", status: "cancelled", text: "", error: "用户已中止辩论" }] } } }] });
    assert.match(stopped, /任务已中止，已完成内容保留。/);
    assert.doesNotMatch(stopped, /用户已中止辩论|综合判断 · 已中止/, "跟着整场一起中止的那几步不留空折叠行");
    assert.doesNotMatch(partial + failed + stopped, /turn_failed|证据编号|进程/);
  });
});
