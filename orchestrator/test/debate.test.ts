import assert from "node:assert/strict";
import { after, test } from "node:test";

import "../src/finance/register.ts";
import { DebateError, MAX_DEBATE_MESSAGE, advanceDebate, auditDebateNumbers, getDebate, maskDatesAndClock, renderDossier, resetDebates, startDebate, supplementDebate, type ChatFn } from "../src/debate.ts";
import { currentPlugin } from "../src/plugin.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ChatError, chatSend } from "../src/chat.ts";

let D = "";
/** 每个用例一个新的数据目录(场次文档存在这里),并忘掉本进程里的取消开关 */
const made: string[] = [];
const reset = () => { resetDebates(); D = fs.mkdtempSync(path.join(os.tmpdir(), "vra-debate-")); made.push(D); };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const until = async (ok: () => boolean) => { for (let i = 0; i < 1000 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), "等太久"); };
const ENV = (evidence: Record<string, unknown>[]) => ({ script: "t", evidence });
test('invalid references are corrected once, never fed to later stages as valid output',async()=>{
 reset();await startDebate({dataRoot:D,id:'bad-reference',symbol:'600825',depth:'1',envelopes:[ENV([{id:'ev-real',value:1}])],gaps:[]});
 let calls=0;
 const state=await advanceDebate({repoRoot:process.cwd(),dataRoot:D},{id:'bad-reference',stageId:'bull'},async()=>{calls++;return '虚构材料支持当前结论 [ev-invented]';});
 assert.equal(calls,2);assert.equal(state.stages[0]?.status,'failed');assert.equal(state.stages[0]?.text,'');
 assert.match(state.stages[0]?.error??'',/不存在的证据/);
});

test("shared supplement reaches both later roles without rewriting prior output",async()=>{
 reset();const id='supplement-shared';
 await startDebate({dataRoot:D,id,symbol:'600825',depth:'2',envelopes:[ENV([{id:'ev-original',value:1}])],gaps:[]});
 for(const stageId of ['bull','bear','bull_rebut','bear_rebut'])await advanceDebate({repoRoot:process.cwd(),dataRoot:D},{id,stageId},async()=> '原始陈述保持不变');
 const state=await supplementDebate(D,id,[ENV([{id:'ev-added',field:'excerpt',value:'追加公共证据独有片段'}])],['仅部分材料']);
 assert.equal(state.stages[0]!.text,'原始陈述保持不变');assert.equal(state.evidence_count,2);
 for(const stageId of ['bull_reply','bear_reply'])await advanceDebate({repoRoot:process.cwd(),dataRoot:D},{id,stageId},async message=>{assert.match(message,/追加公共证据独有片段/);return '依据追加片段修正观点';});
});

test("完整交锋：回应读到对方质询与自身原观点，综合者看到真实修正", async () => {
  reset();
  const id = "dialogue-correction";
  await startDebate({dataRoot:D, id, symbol: "600825", depth: "2", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [], previous: { text: "上次独有判断基线", at: "2026-11-15T10:00:00Z" } });
  const answers: Record<string, string> = { bull: "多方原观点：改善具有持续性", bear: "空方原观点：单期不足", bull_rebut: "多方问题：反证是什么", bear_rebut: "空方质询：累计改善是否掩盖单季亏损", bull_reply: "多方修正：撤回持续性主张", bear_reply: "空方回应：仍须核实单季口径", referee: "综合判断：累计改善成立，持续性证据不足" };
  const opts = { repoRoot:process.cwd(),dataRoot:D };
  await assert.rejects(advanceDebate(opts, { id, stageId: "bull_reply" }, async () => "不应调用"), /required stage/);
  for (const stage of (await getDebate(D,id))!.stages) {
    await advanceDebate(opts, { id, stageId: stage.id }, async message => {
      if (stage.id === "referee") assert.match(message, /上次独有判断基线/);
      else assert.doesNotMatch(message, /上次独有判断基线/);
      if (stage.id === "bull_reply") {
        assert.match(message, /多方原观点：改善具有持续性/);
        assert.match(message, /空方质询：累计改善是否掩盖单季亏损/);
      }
      if (stage.id === "referee") assert.match(message, /多方修正：撤回持续性主张/);
      return answers[stage.id]!;
    });
  }
  assert.equal((await getDebate(D,id))!.outcome, "completed");
});

test("来源配额避免长来源挤掉后续材料，省略的数字不进入复核", () => {
  const report = renderDossier([
    { script: "long", evidence: Array.from({ length: 300 }, (_, i) => ({ id: `ev-${i}`, field: "value", value: i, note: "长文本".repeat(90) })) },
    { script: "later", evidence: [{ id: "ev-last", field: "fact", value: 987654321, source: "official" }] },
  ]);
  assert.ok(report.truncated);
  assert.match(report.text, /ev-last/);
  assert.match(report.text, /来源:official/);
  assert.ok(report.values.includes(987654321));
  assert.equal(report.count, report.values.length);
  assert.ok(report.text.length < 36000);
});

test("独立陈述可以同时运行，依赖阶段必须等待；每段开始和完成立即发状态", async () => {
  reset();
  const id = "concurrent-visible";
  await startDebate({dataRoot:D, id, symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
  const states: string[] = [];
  const finish: Array<(text: string) => void> = [];
  const opts = { repoRoot:process.cwd(),dataRoot:D, onState: (s: any) => states.push(s.stages.map((x: any) => `${x.id}:${x.status}`).join(",")) };
  const chat: ChatFn = async (_m, session) => new Promise(resolve => { finish[session.endsWith("-bear") ? 1 : 0] = resolve; });
  const bull = advanceDebate(opts, { id, stageId: "bull" }, chat);
  const bear = advanceDebate(opts, { id, stageId: "bear" }, chat);
  await until(() => finish.filter(Boolean).length === 2);
  assert.match(states[1]!, /bull:running,bear:running/);
  await assert.rejects(advanceDebate(opts, { id, stageId: "referee" }, chat), /required stage/);
  await assert.rejects(advanceDebate(opts, { id, stageId: "bull" }, chat), /unavailable/);
  finish[1]!("现有资料不足以确认该观点。"); await bear;
  assert.equal((await getDebate(D,id))?.done, false);
  finish[0]!("现有资料存在支持与限制。"); await bull;
  const final = await advanceDebate(opts, { id, stageId: "referee" }, async () => "双方分歧需要后续事实验证。");
  assert.equal(final.outcome, "completed");
  assert.ok(final.stages.every(s => s.started_at && s.finished_at));
});

test("中文辩论草稿最多重试一次，失败正文不展示也不传给主持", async () => {
  reset();
  const id = "language-guard";
  await startDebate({dataRoot:D, id, symbol: "600519", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
  const draft = "We need to prepare the response. Let's craft the final answer. ".repeat(6);
  const sessions: string[] = [];
  const first = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id }, async (message, session) => {
    sessions.push(session);
    assert.match(message, /中文/);
    return sessions.length === 1 ? draft : "现有证据不足，暂不能判断。";
  });
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0], sessions[1]);
  assert.equal(first.stages[0]?.text, "现有证据不足，暂不能判断。");
  let attempts = 0;
  const shortDraft = "We need to prepare the response. Let's craft the final answer. 中文";
  const second = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id }, async () => { attempts++; return shortDraft; });
  assert.equal(attempts, 2);
  assert.equal(second.stages[1]?.status, "failed");
  assert.equal(second.stages[1]?.text, "");
  assert.match(second.stages[1]?.error ?? "", /正式中文/);
  await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id }, async (message) => {
    assert.ok(!message.includes(draft));
    assert.ok(!message.includes(shortDraft));
    return "资料不足，需补充核验；EPS、PE 等术语可保留。[ev-a]";
  });
});

test("中文辩论保留英文术语与大量证据引用，取消不触发格式重试", async () => {
  reset();
  const init = (id: string) => startDebate({dataRoot:D, id, symbol: "600519", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
  await init("language-ids");
  const valid = "资料不足，需核实 EPS 与 PE。" + " [ev-a]".repeat(40);
  let calls = 0;
  const ok = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id: "language-ids" }, async () => { calls++; return valid; });
  assert.equal(calls, 1);
  assert.equal(ok.stages[0]?.text, valid);
  await init("language-cancel");
  const ctrl = new AbortController();
  calls = 0;
  const cancelled = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D, signal: ctrl.signal }, { id: "language-cancel" }, async () => {
    calls++; ctrl.abort(); return "We need to prepare a response.";
  });
  assert.equal(calls, 1);
  assert.equal(cancelled.outcome, "cancelled");
  assert.ok(cancelled.stages.every(stage => !stage.text));
});

for (const agent of ["claude", "codebuddy"] as const) {
  test(`${agent} 经真实聊天路由跑完七阶段辩论，不混用来源`, async (t) => {
    reset();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-debate-local-"));
    t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
    const opts = { repoRoot: fileURLToPath(new URL("../../", import.meta.url)), dataRoot };
    const id = `local-${agent}`;
    await startDebate({dataRoot, id, symbol: "300308", sourceFingerprint: agent,
      envelopes: [ENV([{ id: "ev-test", field: "sample", value: 1 }])], gaps: ["合成测试，不代表真实行情"] });
    let count = 0;
    for (let i = 0; i < 7; i++) {
      const state = await advanceDebate(opts, { id, sourceFingerprint: agent }, async (message, session, signal) =>
        (await chatSend({ ...opts, signal, persistent: false, maxMessage: MAX_DEBATE_MESSAGE, localAgentRunner: async (actual, local) => {
          assert.equal(actual, agent);
          assert.equal(local.controlledMcp, undefined);
          assert.match(local.userPrompt, /合成测试/);
          count += 1;
          return `第 ${count} 段：证据不足，需继续核实。`;
        } }, { message, session, llm: { provider: `cli-${agent}` } })).reply);
      assert.equal(state.stages[i]!.status, "done");
    }
    assert.equal(count, 7);
    assert.equal((await getDebate(dataRoot,id))?.outcome, "completed");
  });
}

test("同名辩论不能覆盖在途状态，取消丢弃晚到结果并终止剩余阶段", async () => {
  reset();
  const req = { dataRoot: D, id: "d-cancel", symbol: "300308", envelopes: [ENV([{ id: "ev-a", field: "value", value: 1 }])], gaps: [] };
  await startDebate(req);
  const ctrl = new AbortController();
  let release!: (value: string) => void;
  let observed: AbortSignal | undefined;
  const run = advanceDebate({ repoRoot:process.cwd(),dataRoot:D, signal: ctrl.signal }, { id: req.id }, async (_m, _s, signal) => {
    observed = signal;
    return await new Promise<string>(resolve => { release = resolve; });
  });
  try {
    await until(() => observed !== undefined);
    await assert.rejects(startDebate(req), (e: unknown) => e instanceof DebateError && e.code === "debate_exists");
    assert.equal((await getDebate(D,req.id))?.stages[0]?.status, "running");
    assert.equal(observed!.aborted, false);
  } finally { ctrl.abort(); assert.equal(observed?.aborted, true, "请求的取消要传到模型调用"); release("这个晚到结果不得接受"); }
  const end = await run;
  assert.equal(end.done, true);
  assert.equal(end.outcome, "cancelled");
  assert.ok(end.stages.every(s => s.status === "cancelled" && !s.text));
  assert.deepEqual((await getDebate(D,req.id)), end);
  const unchanged = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id: req.id }, async () => { throw new Error("取消后不能再调模型"); });
  assert.deepEqual(unchanged, end);
});

test("辩论取消保留已完成阶段；提前取消不占用阶段", async () => {
  reset();
  const id = "d-partial-cancel";
  await startDebate({dataRoot:D, id, symbol: "300308", envelopes: [ENV([{ value: 1 }])], gaps: [] });
  await assert.rejects(advanceDebate({ repoRoot:process.cwd(),dataRoot:D, signal: AbortSignal.abort() }, { id }, async () => "不该调用"),
    (e: unknown) => e instanceof DebateError && e.code === "cancelled");
  assert.equal((await getDebate(D,id))?.stages[0]?.status, "pending");
  await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id }, async () => "已完成的内容");
  const ctrl = new AbortController();
  const end = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D, signal: ctrl.signal }, { id }, async (_m, _s, signal) => {
    assert.equal(signal?.aborted, false);
    ctrl.abort();
    assert.equal(signal?.aborted, true, "请求的取消要传到模型调用");
    throw new Error("模拟底层响应取消");
  });
  assert.equal(end.outcome, "cancelled");
  assert.equal(end.stages[0]?.status, "done");
  assert.equal(end.stages[0]?.text, "已完成的内容");
  assert.ok(end.stages.slice(1).every(s => s.status === "cancelled"));
});

test("底层停止未确认不得升级为已取消，余下阶段失败且不能继续调用模型", async () => {
  for (const completed of [0, 1]) {
    reset();
    const id = `shutdown-failed-${completed}`;
    const opts = { repoRoot:process.cwd(),dataRoot:D };
    await startDebate({dataRoot:D, id, symbol: "300308", envelopes: [ENV([{ value: 1 }])], gaps: [] });
    if (completed) await advanceDebate(opts, { id }, async () => "已经完成的正文");
    const ac = new AbortController();
    const end = await advanceDebate({ ...opts, signal: ac.signal }, { id }, async () => {
      ac.abort();
      throw new ChatError("agent_shutdown_failed", "未能确认本地 Agent 进程已退出");
    });
    assert.equal(end.outcome, "failed");
    assert.equal(end.done, true, "流程不再推进，不代表底层进程已经停止");
    assert.ok(end.stages.slice(completed).every(x => x.status === "failed" && x.error?.includes("agent_shutdown_failed")));
    if (completed) assert.equal(end.stages[0]?.text, "已经完成的正文");
    assert.deepEqual(await advanceDebate(opts, { id }, async () => { throw new Error("不能继续调用"); }), end);
  }
});

test("资料包:带上单位、资料期、证据 id 与读法护栏", () => {
  const { text, count } = renderDossier([
    ENV([{ id: "ev-1", field: "price", value: 100, unit: "元", period: "2026-08-26", note: "读法:全市场定价" }]),
  ]);
  assert.equal(count, 1);
  assert.match(text, /price = 100元 \(2026-08-26\) \[ev-1\]/);
  assert.match(text, /读法:全市场定价/, "护栏必须跟着数字一起进资料包 —— 只给数字不给读法 = 让双方各自脑补口径");
});

test("n/a 之类的类型标记不当单位贴在数字后面", () => {
  const { text } = renderDossier([ENV([{ id: "ev-2", field: "name", value: "某公司", unit: "text", period: "2026-08-26" }])]);
  assert.match(text, /name = 某公司 \(/, text);
});

test("🔴 资料包为空时拒绝开场 —— 没有共同事实的辩论只是两段作文", async () => {
  reset();
  await assert.rejects(
    startDebate({dataRoot:D, id: "d-empty", symbol: "300308", envelopes: [ENV([])], gaps: ["全挂了"] }),
    (e: unknown) => e instanceof DebateError && e.code === "no_dossier",
  );
});

test("开场后阶段按契约排好、全部 pending;gaps 原样带着", async () => {
  reset();
  const st = await startDebate({dataRoot:D,
    id: "d1",
    symbol: "300308",
    envelopes: [ENV([{ id: "ev-3", field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
    gaps: ["indicators_cn:取数失败"],
  });
  assert.equal(st.evidence_count, 1);
  assert.deepEqual(st.gaps, ["indicators_cn:取数失败"]);
  assert.deepEqual(
    st.stages.map((x) => x.status),
    st.stages.map(() => "pending"),
  );
  assert.equal(st.done, false);
  // 对外投影不带资料包原文
  assert.equal(((await getDebate(D,"d1")) as unknown as Record<string, unknown>).dossier, undefined);
});

test("🔴 一场辩论开始后不许中途换 AI 来源", async () => {
  reset();
  await startDebate({dataRoot:D,
    id: "d-source",
    symbol: "300308",
    envelopes: [ENV([{ id: "ev-source", field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
    gaps: [],
    sourceFingerprint: "source-a",
  });
  await assert.rejects(
    () => advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id: "d-source", sourceFingerprint: "source-b" }, async () => "不应执行"),
    (e: unknown) => e instanceof DebateError && e.code === "debate_source_changed",
  );
  assert.equal((await getDebate(D,"d-source"))?.stages[0]?.status, "pending", "换源被拒后不得占用或改写阶段");
  const continued = await advanceDebate(
    { repoRoot:process.cwd(),dataRoot:D },
    { id: "d-source", sourceFingerprint: "source-a" },
    async () => "多方论据…",
  );
  assert.equal(continued.stages[0]?.status, "done", "原 AI 来源仍能正常继续");
});

test("🔴 契约:sees 只能指向排在自己前面的阶段", () => {
  // 指向后面的阶段永远读不到内容,而产出照样是一篇像样的文章 —— 看不出这一环是瞎写的
  const stages = currentPlugin().debate!.stages;
  const seen: string[] = [];
  for (const st of stages) {
    for (const ref of st.sees) assert.ok(seen.includes(ref), `${st.id}.sees 指向了还没跑的 ${ref}`);
    seen.push(st.id);
  }
  // 多方陈述与空方陈述必须**互相看不见**:同时看得见就不是独立立论了
  const bull = stages.find((x) => x.id === "bull");
  const bear = stages.find((x) => x.id === "bear");
  assert.deepEqual(bull?.sees, [], "多方陈述阶段不该看到任何前置产出");
  assert.deepEqual(bear?.sees, [], "空方陈述阶段不该看到任何前置产出");
});

test("综合者必须看到全部六段立论、质询与回应", () => {
  const ref = currentPlugin().debate!.stages.find((x) => x.id === "referee");
  assert.deepEqual([...(ref?.sees ?? [])].sort(), ["bear", "bear_rebut", "bear_reply", "bull", "bull_rebut", "bull_reply"]);
});

/**
 * 🔴 并发推进同一场辩论必须被拒。
 * 触发场景:双击"下一阶段"、客户端自动重试、两个页面同时开着 ——
 * 两个请求都读到同一个 pending 阶段,**各打一次模型(双倍花费)**,
 * 后回来的覆盖先回来的,后续阶段看到哪一版取决于谁先完成。
 * ⚠️ 用真的并发跑(两个 promise 同时在飞),不是顺序调两次 —— 顺序调根本不会重现。
 */
test("同一场辩论不许被并发推进", async () => {
  reset();
  await startDebate({dataRoot:D,
    id: "d-race",
    symbol: "300308",
    envelopes: [ENV([{ id: "ev-9", field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
    gaps: [],
  });
  // chatSend 会去打真模型 —— 这里只要证明**第二个请求在第一个还没回来时被拒**,
  // 所以给一个必然失败但会 await 的环境即可:两个都进来的话,第二个不会是 debate_busy。
  const opts = { repoRoot:process.cwd(),dataRoot:D };
  // 🔴 注入假 chat:单测不该真去起引擎 —— 慢,而且在并发跑测试时会 EPIPE(实测)
  // 慢一点才撞得上:第一个还挂在 await 里时,第二个进来必须被拒
  const slow: ChatFn = () => new Promise((r) => setTimeout(() => r("多方论据…"), 120));
  const a = advanceDebate(opts, { id: "d-race" }, slow);
  const b = advanceDebate(opts, { id: "d-race" }, slow).then(
    () => "no-error",
    (e: unknown) => (e instanceof DebateError ? e.code : `other:${String(e)}`),
  );
  const [, second] = await Promise.all([a.catch(() => null), b]);
  assert.equal(second, "debate_busy", "第二个并发请求必须被拒,否则同一阶段会被打两次模型");
});

test("🔴 容量满时淘汰空闲的那场,但**在跑的**必须留下", async () => {
  reset();
  const mk = (id: string) =>
    startDebate({dataRoot:D,
      id,
      symbol: "300308",
      envelopes: [ENV([{ id: `ev-${id}`, field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
      gaps: [],
    });
  // 最旧的那场让它进入 running(chatSend 会失败,但在失败前它是 busy 的)
  await mk("d-busy");
  let entered = false;
  const slow: ChatFn = () => { entered = true; return new Promise((r) => setTimeout(() => r("…"), 200)); };
  const running = advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id: "d-busy" }, slow).catch(() => null);
  await until(() => entered);
  // 填到容量上限:必须真的填满,否则淘汰逻辑根本不会被触发 ——
  // ⚠️ 上一版这个测试只开了 2 场就断言"没被淘汰",**它测的根本不是淘汰**(变异掉守卫仍然绿)。
  for (let i = 0; i < 25; i++) await mk(`d-filler-${i}`);
  assert.ok((await getDebate(D,"d-busy")), "在跑的那一场被淘汰了 —— 调用回来会写进一个已经不在表里的对象");
  assert.equal((await getDebate(D,"d-filler-0")), null, "空闲的老场次应该被淘汰掉(不然容量上限形同虚设)");
  await running;
});

/**
 * 🔴 阶段失败后**不许留在 running**。
 * 触发场景:模型调用抛异常(鉴权挂了 / 超时)。若 `running` 没被收回,
 * 这一场从此每次 advance 都撞 `debate_busy` —— **自己把自己锁死**,而且看不出为什么。
 */
test("阶段失败后能继续推进下一个(不会卡在 running)", async () => {
  reset();
  await startDebate({dataRoot:D,
    id: "d-stuck",
    symbol: "300308",
    envelopes: [ENV([{ id: "ev-s", field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
    gaps: [],
  });
  const opts = { repoRoot:process.cwd(),dataRoot:D };
  // 🔴 注入假 chat:单测不该真去起引擎 —— 慢,而且在并发跑测试时会 EPIPE(实测)
  const boom: ChatFn = () => Promise.reject(new Error("测试用:模型不可用"));
  // 第一次:chatSend 会失败(测试环境没有可用模型)→ 该阶段标 failed
  const a = await advanceDebate(opts, { id: "d-stuck" }, boom);
  assert.equal(a.stages[0]!.status, "failed", JSON.stringify(a.stages[0]));
  assert.equal(a.stages.some((x) => x.status === "running"), false, "失败之后不能有阶段还挂在 running");
  // 第二次:必须能进到下一个阶段,而不是撞 debate_busy
  const b = await advanceDebate(opts, { id: "d-stuck" }, boom);
  assert.equal(b.stages[1]!.status, "failed", "第二个阶段应该被推进过(而不是整场卡死)");
});

/**
 * 🔴 `done` 只说"跑完了",不说"跑成了"。
 * 全部阶段都失败时 done 也是 true —— 界面只看 done 会把"五段全空"显示成"辩论正常完成"。
 */
test("全部失败时 outcome=failed,而 done 仍是 true", async () => {
  reset();
  await startDebate({dataRoot:D,
    id: "d-allfail",
    symbol: "300308",
    envelopes: [ENV([{ id: "ev-f", field: "price", value: 1, unit: "元", period: "2026-08-26" }])],
    gaps: [],
  });
  const opts = { repoRoot:process.cwd(),dataRoot:D };
  // 🔴 注入假 chat:单测不该真去起引擎 —— 慢,而且在并发跑测试时会 EPIPE(实测)
  const boom: ChatFn = () => Promise.reject(new Error("测试用:模型不可用"));
  let st = await advanceDebate(opts, { id: "d-allfail" }, boom);
  while (!st.done) st = await advanceDebate(opts, { id: "d-allfail" }, boom);
  assert.equal(st.done, true);
  assert.equal(st.outcome, "failed", "全挂了就必须说全挂了,不能因为 done=true 就当成功");
});

test("开场取资料包:端点只拿到一部分时,缺口带上端点自己的说明(在 extra.degraded 里,信封顶层没有)", async () => {
  reset();
  const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-debate-gap-"));
  try {
    fs.mkdirSync(path.join(repo, "datasources"));
    fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
    const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), String.raw`import json,sys
a=sys.argv; ep=a[a.index('--endpoint')+1]
print(json.dumps({'script':ep,'status':'partial','extra':{'degraded':'复权因子没取到'},'evidence':[{'id':'ev-'+ep,'field':'x','value':1,'raw_ref':'raw/x.json'}]})); sys.exit(2)
`);
    const { debateStart } = await import("../src/service.ts");
    const dataRoot = path.join(repo, ".local");
    fs.mkdirSync(dataRoot);
    const st = await debateStart({ repoRoot: repo, dataRoot, python: process.env.VRA_PYTHON ?? (process.platform === "win32" ? "python" : "python3"), node: process.execPath },
      { symbol: "300308", llm: { provider: "cli-claude" }, executionMode: "agent" });
    // 资料包里另有几个独立脚本端点(假仓库里没有,取数失败照记),只看走取数服务的那些
    const partial = st.gaps.filter((g) => g.includes(":partial"));
    assert.ok(partial.length > 0, st.gaps.join(" | "));
    assert.ok(partial.every((g) => /:partial — 复权因子没取到$/.test(g)), partial.join(" | "));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("数字复核把待核对的数字原文逐个带出来，资料包里有的不算", async () => {
  reset();
  await startDebate({dataRoot:D, id: "unsourced-list", symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", field: "pe_ttm", value: 12.5 }])], gaps: [] });
  const state = await advanceDebate({ repoRoot:process.cwd(),dataRoot:D }, { id: "unsourced-list", stageId: "bull" },
    async () => "市盈率 12.5 倍 [ev-a]，毛利率 37.8%，同比再增 37.8%。");
  const audit = state.stages.find(s => s.id === "bull")!.audit!;
  assert.equal(audit.loose, 2);
  assert.deepEqual(audit.unsourced, ["37.8%"], "同一个数字只列一次，资料包里的 12.5 不列");
});

test("两个进程：一处开场另一处接着推进；同一段同时推进只进一个；取消标记对面看得到；重开后旧回调不写进新场次", async () => {
  reset();
  const { cancelDebate, debateLimits } = await import("../src/debate.ts");
  const { userStore } = await import("../src/user_store.ts");
  const saved = debateLimits.cancelCheckMs;
  debateLimits.cancelCheckMs = 10;
  try {
    const id = "two-proc";
    await startDebate({ dataRoot: D, id, symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
    // 「另一个进程」:本进程里的东西全忘掉,只剩场次文档
    resetDebates();
    const opts = { repoRoot: process.cwd(), dataRoot: D };
    const one = await advanceDebate(opts, { id, stageId: "bull" }, async () => "现有资料存在支持与限制。[ev-a]");
    assert.equal(one.stages[0]?.status, "done");

    // 同一段同时推进:只有一个调到模型
    let calls = 0;
    const slow: ChatFn = () => { calls++; return new Promise((r) => setTimeout(() => r("资料不足，需继续核实。"), 50)); };
    const both = await Promise.allSettled([advanceDebate(opts, { id, stageId: "bear" }, slow), advanceDebate(opts, { id, stageId: "bear" }, slow)]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
    assert.ok(both.some((r) => r.status === "rejected" && r.reason instanceof DebateError && r.reason.code === "debate_busy"));
    assert.equal(calls, 1);

    // 取消标记:正在生成的那一段(本进程的开关已忘掉)看到标记就停,余下阶段一并中止
    let entered = false;
    const run = advanceDebate(opts, { id, stageId: "referee" }, (_m, _s, signal) => new Promise((_, reject) => {
      entered = true;
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    await until(() => entered);
    resetDebates();
    await cancelDebate(D, id);
    const end = await run;
    assert.equal(end.outcome, "cancelled");
    assert.equal((await getDebate(D, id))?.stages[2]?.status, "cancelled");

    // 代次:同一编号被清掉又重开,旧的那一段晚回来不写进新场次
    const id2 = "two-proc-gen";
    await startDebate({ dataRoot: D, id: id2, symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
    let finish!: (t: string) => void;
    const old = advanceDebate(opts, { id: id2, stageId: "bull" }, () => new Promise((r) => { finish = r; }));
    await until(() => finish !== undefined);
    await userStore(D).docs.remove("debate-session", id2);
    await startDebate({ dataRoot: D, id: id2, symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
    finish("旧会话晚到的结果。[ev-a]");
    assert.equal((await old).stages[0]?.status, "done", "这次请求自己拿得到结果");
    const fresh = await getDebate(D, id2);
    assert.equal(fresh?.stages[0]?.status, "pending", "新场次不被旧回调改写");
    assert.equal(fresh?.stages[0]?.text, "");
  } finally { debateLimits.cancelCheckMs = saved; }
});

test("换一个存储:场次照样开、推进、读得到,原数据目录下不落场次文件", async (t) => {
  reset();
  const { swapStore } = await import("./helpers/swap_store.ts");
  const other = swapStore(t, D);
  await startDebate({ dataRoot: D, id: "swapped", symbol: "600825", depth: "1", envelopes: [ENV([{ id: "ev-a", value: 1 }])], gaps: [] });
  const st = await advanceDebate({ repoRoot: process.cwd(), dataRoot: D }, { id: "swapped" }, async () => "现有资料存在支持与限制。[ev-a]");
  assert.equal(st.stages[0]?.status, "done");
  assert.equal((await getDebate(D, "swapped"))?.stages[0]?.text, "现有资料存在支持与限制。[ev-a]");
  assert.ok(!fs.existsSync(path.join(D, "debate-sessions")));
  assert.ok(fs.existsSync(path.join(other, "debate-sessions", "swapped.json")));
});

test("各环节请求开头是逐字节相同的整份资料包（准备时间整场固定），模型接口能按相同前缀命中缓存；每环节带最多写多少", async () => {
  reset();
  const id = "shared-prefix";
  await startDebate({dataRoot:D, id, symbol: "600825", depth: "2", envelopes: [ENV(Array.from({ length: 40 }, (_, i) => ({ id: `ev-${i}`, field: "f", value: i, note: "共同资料".repeat(10) })))], gaps: ["某一块没取到"] });
  const seen: { stage: string; message: string; maxTokens?: number }[] = [];
  for (const stage of (await getDebate(D,id))!.stages) {
    await new Promise((r) => setTimeout(r, 3));
    await advanceDebate({ repoRoot: process.cwd(), dataRoot: D }, { id, stageId: stage.id }, async (message, _s, _sig, _t, maxTokens) => {
      seen.push({ stage: stage.id, message, ...(maxTokens ? { maxTokens } : {}) });
      return `${stage.id} 的陈述 [ev-1]`;
    });
  }
  assert.equal(seen.length, 7);
  const end = seen[0]!.message.indexOf("【资料包结束】");
  assert.ok(end > 1000);
  for (let i = 1; i < seen.length; i++) {
    const [a, b] = [seen[i - 1]!.message, seen[i]!.message];
    let k = 0;
    while (k < a.length && a[k] === b[k]) k++;
    assert.ok(k > end, `${seen[i - 1]!.stage} → ${seen[i]!.stage} 的公共前缀（${k}）要盖住整份资料包（${end}）`);
  }
  // 前面的正文紧跟资料包:后一轮比前一轮多看到的几段接在后面,前一轮读过的正文也在公共前缀里
  const common = (a: string, b: string) => { let k = 0; while (k < a.length && a[k] === b[k]) k++; return k; };
  const msg = (stage: string) => seen.find((x) => x.stage === stage)!.message;
  const afterOpenings = msg("bull_reply").indexOf("bear 的陈述 [ev-1]") + "bear 的陈述 [ev-1]".length;
  assert.ok(common(msg("bear_rebut"), msg("bull_reply")) >= afterOpenings, "回应环节要和质询环节共用到两份立论为止");
  const afterRebuts = msg("referee").indexOf("bear_rebut 的陈述 [ev-1]") + "bear_rebut 的陈述 [ev-1]".length;
  assert.ok(common(msg("bear_reply"), msg("referee")) >= afterRebuts, "综合判断要和回应环节共用到两份质询为止");
  for (const x of seen) assert.ok(x.message.indexOf("【前面已经说过的】") < 0 || x.message.indexOf("【前面已经说过的】") < x.message.indexOf("【前序环节状态】"), `${x.stage}:前面的正文排在环节状态之前`);
  for (const x of seen) assert.ok((x.maxTokens ?? 0) >= (x.stage === "referee" ? 5000 : 2000), `${x.stage} 要带最多写多少`);
  assert.ok(seen.find((x) => x.stage === "referee")!.maxTokens! > seen[0]!.maxTokens!, "综合判断带结构化结论，给得更多");
});

// ---------------------------------------------------------------- 证据编号:程序能改的不重写,重写一次后只去掉假的
// 两种写错都是拿真实场次的原消息重放出来的:前缀写串(资料里 ev-…,交稿写成 ev-sl-…)、整段一个编号都没写。
const REFS = [ENV([
  { id: "ev-9982075da060", field: "volume_ratio", value: 0.74, unit: "倍", period: "2026-12-23" },
  { id: "ev-8131935b44bf", field: "turnover_rate", value: 8, unit: "%", period: "2026-12-23" },
  { id: "ev-sl-5a1c840f868f", field: "close", value: 44.56, unit: "元", period: "2026-12-23" },
])];
const openRefs = async (id: string) => { reset(); await startDebate({ dataRoot: D, id, symbol: "300346", depth: "1", envelopes: REFS, gaps: [] }); return { repoRoot: process.cwd(), dataRoot: D }; };

test("前缀写串的证据编号程序直接改回真编号:不重写,状态里记下改了几处", async () => {
  const opts = await openRefs("ref-repair");
  let calls = 0;
  const state = await advanceDebate(opts, { id: "ref-repair", stageId: "bull" }, async () => { calls++; return "量比 0.74 倍 [ev-sl-9982075da060]，换手 8% [ev-sl-8131935b44bf]，收 44.56 元 [ev-sl-5a1c840f868f]。"; });
  assert.equal(calls, 1, "程序能改对的不该让模型重写一遍");
  const bull = state.stages[0]!;
  assert.equal(bull.status, "done");
  assert.equal(bull.text, "量比 0.74 倍 [ev-9982075da060]，换手 8% [ev-8131935b44bf]，收 44.56 元 [ev-sl-5a1c840f868f]。");
  assert.deepEqual(bull.citations, { repaired: 2, dropped: 0 });
  // 改回真编号后,引用出处照常给页面
  assert.equal(state.evidence!["ev-9982075da060"]!.field, "volume_ratio");
  // 没动过编号的环节不带这一项
  const next = await advanceDebate(opts, { id: "ref-repair", stageId: "bear" }, async () => "换手 8% [ev-8131935b44bf]。");
  assert.equal(next.stages[1]!.citations, undefined);
});

test("重写一次后还留着个别假编号:去掉并标「出处未核实」,正文照用;重写提示点名是哪几个", async () => {
  const opts = await openRefs("ref-drop");
  const messages: string[] = [];
  const state = await advanceDebate(opts, { id: "ref-drop", stageId: "bull" }, async (message) => {
    messages.push(message);
    return messages.length === 1
      ? "量比 0.74 倍 [ev-made-up-1]。"
      : "量比 0.74 倍 [ev-9982075da060]，换手 8% [ev-8131935b44bf]，另有一条 [ev-made-up-2]。";
  });
  assert.equal(messages.length, 2);
  assert.match(messages[1]!, /没有通过检查：引用了本轮资料包不存在的证据编号（ev-made-up-1）/);
  assert.match(messages[1]!, /逐字照抄/);
  assert.ok(messages[1]!.startsWith(messages[0]!), "重写的请求是在原请求后面接着写,前面整段能命中缓存");
  const bull = state.stages[0]!;
  assert.equal(bull.status, "done");
  assert.equal(bull.text, "量比 0.74 倍 [ev-9982075da060]，换手 8% [ev-8131935b44bf]，另有一条 〔出处未核实〕。");
  assert.deepEqual(bull.citations, { repaired: 0, dropped: 1 });
  // 后面的环节看到的是去掉假编号之后的正文
  await advanceDebate(opts, { id: "ref-drop", stageId: "bear" }, async () => "换手 8% [ev-8131935b44bf]。");
  await advanceDebate(opts, { id: "ref-drop", stageId: "referee" }, async (message) => {
    assert.doesNotMatch(message, /ev-made-up/);
    assert.match(message, /〔出处未核实〕/);
    return "倾向：分歧 [ev-8131935b44bf]。";
  });
});

test("重写后假编号比真引用还多、或一条真的都没引用:这一段不用", async () => {
  const opts = await openRefs("ref-fail");
  const more = await advanceDebate(opts, { id: "ref-fail", stageId: "bull" }, async () => "甲 [ev-9982075da060]，乙 [ev-made-up-1]，丙 [ev-made-up-2]。");
  assert.equal(more.stages[0]!.status, "failed");
  assert.equal(more.stages[0]!.text, "");
  assert.match(more.stages[0]!.error ?? "", /不存在的证据编号/);
  const messages: string[] = [];
  const none = await advanceDebate(opts, { id: "ref-fail", stageId: "bear" }, async (message) => { messages.push(message); return "空方的详细陈述，没有写任何编号。".repeat(20); });
  assert.equal(messages.length, 2);
  assert.match(messages[1]!, /没有通过检查：正式正文没有引用本轮任何可核对证据/);
  assert.equal(none.stages[1]!.status, "failed");
  assert.match(none.stages[1]!.error ?? "", /没有引用本轮任何可核对证据/);
});

test("第一稿没写编号,重写后写上了:通过,只多调一次", async () => {
  const opts = await openRefs("ref-retry-ok");
  let calls = 0;
  const state = await advanceDebate(opts, { id: "ref-retry-ok", stageId: "bull" }, async () => (++calls === 1 ? "多方的详细陈述，没有写任何编号。".repeat(20) : "量比 0.74 倍 [ev-9982075da060]。"));
  assert.equal(calls, 2);
  assert.equal(state.stages[0]!.status, "done");
  assert.equal(state.stages[0]!.citations, undefined);
});

// ---------------------------------------------------------------- 数字核对:日期、时刻、方向词、引用的证据行、自己设的条件
test("月-日、整个日期、N 月 N 日、时刻遮掉不当数字(等长,位置不变);区间、负数、小数照旧", () => {
  for (const [text, left] of [
    ["12-24收跌", "收跌"],
    ["2026-12-24 09:42:41 封板", "封板"],
    ["12 月 22 日的 9.7 分", "的 9.7 分"],
    ["末封 14:52", "末封"],
    ["12-22、12-23 两天", "、两天"],
  ] as const) {
    const masked = maskDatesAndClock(text);
    assert.equal(masked.length, text.length, text);
    assert.equal(masked.replace(/ +/g, ""), left.replace(/ +/g, ""), text);
    assert.doesNotMatch(masked.replace("9.7", ""), /\d/, `${text} 里的日期时刻要遮干净`);
  }
  // 后面跟百分号或数量单位的是区间,跟等号、运算符的是算式,都不是日期;负数、小数不动
  for (const text of ["回撤 10-30%", "成交额 10-20 亿元", "封单 3-15 亿元", "区间 8-12 元", "家数 12-10=5 家", "11-25=-20", "12-10 ≈ 2", "净额 -12.5 亿元", "涨幅 7.34%"]) {
    assert.equal(maskDatesAndClock(text), text, text);
  }
  // 日期后面跟着的字碰巧和单位同一个字开头的,照样是日期(股票名「亿纬锂能」「家家悦」的头一个字)
  for (const text of ["12-23 家数回落", "12-23 元旦前", "12-23 万人空巷", "12-24 亿纬锂能涨停", "12-24 家家悦", "12-24 倍量上攻", "12-24 倍轻松涨停", "12-24 元力股份", "12-24 万科A", "12-24 亿联网络"]) assert.doesNotMatch(maskDatesAndClock(text), /\d/, text);
  // 日期后面跟一个带正号的涨幅:日期遮掉,涨幅留着;紧贴着的加号、两边都空着的加号才是算式
  assert.equal(maskDatesAndClock("12-24 +7.34%").trim(), "+7.34%");
  for (const text of ["12-10+5=7", "12-10 + 5 = 7", "8-12 元之间", "10-12 家涨停", "5-10 倍的区间", "5-10 倍 PE", "8-12 元区间", "10-20 亿的成交额", "10-15 家水平", "5-10 万的封单"]) assert.equal(maskDatesAndClock(text), text, text);
});

test("数字核对:裸写的整数减法照样重算,算错的记进算式错误;编出来的区间照样计数", () => {
  const wrong = auditDebateNumbers("家数 12-10=5 家，另一处 11-25=-20。", [], {});
  assert.deepEqual(wrong.badMath.map((b) => [b.raw, b.recomputed]), [["12-10=5", 2], ["11-25=-20", -14]], JSON.stringify(wrong));
  for (const text of ["成交额 10-20 亿元。", "封单 3-15 亿元。", "区间 8-12 元。"]) {
    assert.ok(auditDebateNumbers(text, [], {}).loose >= 1, `${text} 里的数不能整个不进统计`);
  }
  // 区间的后一个数不是负数:资料里是 7.31,正文写「5.13%-7.31%」要对得上(原来读成 -7.31,记成没出处)
  for (const [text, known] of [["振幅区间 5.13%-7.31%。", [5.13, 7.31]], ["估值 35.5-42.8 倍。", [35.5, 42.8]], ["股价 44.56 元-48.32 元之间。", [44.56, 48.32]]] as const) {
    const a = auditDebateNumbers(text, [...known], {});
    assert.deepEqual([a.total, a.loose], [2, 0], `${text} ${JSON.stringify(a)}`);
  }
  assert.deepEqual(auditDebateNumbers("成交额 10-20 亿元。", [], {}).unsourced, ["20亿"], "没出处的那个数也不带负号");
  // 真负数、连着减的算式不受影响
  assert.equal(auditDebateNumbers("净额 -12.5 亿元，涨幅从 5.2% 到 -3.1%。", [-12.5, 5.2, -3.1], {}).loose, 0);
  assert.deepEqual(auditDebateNumbers("家数 30-12-10=5 家。", [], {}).badMath.map((b) => [b.raw, b.recomputed]), [["30-12-10=5", 8]]);
  // 两头单位不一样的不是区间:「10.5元-2.5%」后面是个负的涨跌幅,照样按 -2.5 对
  assert.equal(auditDebateNumbers("收盘 10.5元-2.5%。", [10.5, -2.5], {}).loose, 0);
  assert.equal(auditDebateNumbers("收盘 10.5元-2.5%。", [10.5, 2.5], {}).loose, 1);
  // 「元」和「亿元」「万元」算同一类里各自的单位:44.56 元-48.32 元是区间,10 亿-20 亿元也是
  assert.deepEqual(auditDebateNumbers("成交额 10 亿-20 亿元。", [10, 20], {}).loose, 0);
  // 带单位的算式不拆:后一个数后面接着等号
  assert.deepEqual(auditDebateNumbers("占比 12%-10%=3%。", [12, 10], {}).badMath.map((b) => [b.raw, Number(b.recomputed.toFixed(6))]), [["12%-10%=3%", 2]]);
});

test("数字核对:日期时刻不计数;方向词按相反数对;引用的证据行里有的算对得上;自己设的条件单独记", () => {
  const dossier = [
    "- 涨跌幅 = -7.34% (2026-12-22) [ev-chg] 来源:行情",
    "- 题材排名 = 69 (2026-12-22) [ev-rank] 来源:题材树 — 当天共 86 个题材",
    "- 所属板块 = 百货 (2026-12-23) [ev-bk1] 来源:板块 — 当日涨跌=-1.72%",
    "- 所属板块 = 一般零售 (2026-12-23) [ev-bk2] 来源:板块 — 当日涨跌=-2.1%",
    "- 公告摘录 = 12-15 当日换手率 36.29% (2026-12-15) [ev-doc-1] 来源:公告",
    "- 换手率 = 17.1% (2026-12-24) [ev-turn] 来源:行情",
  ].join("\n");
  const hints = { dossier, negativeWords: ["跌", "降"], thresholdWords: ["跌破"] };
  const known = [-7.34, 69, 17.1];
  const audit = (text: string) => auditDebateNumbers(text, known, hints);
  const flat = (list: string[] | undefined) => (list ?? []).map((x) => x.replace(/\s/g, ""));

  // 日期和时刻:原来 12-22 会读出 -22、09:47 读出 47
  const dates = audit("12-22 收盘、12 月 22 日 09:47:30 的读数：换手 17.1% [ev-turn]。");
  assert.deepEqual([dates.total, dates.bound, dates.loose], [1, 1, 0], JSON.stringify(dates));

  // 负号写成了字
  const down = audit("12-22 收跌 7.34% [ev-chg]。");
  assert.deepEqual([down.total, down.bound, down.loose], [1, 1, 0], JSON.stringify(down));
  // 没有方向词就不按相反数对
  assert.deepEqual(flat(audit("涨幅 7.34%。").unsourced), ["7.34%"]);

  // 引用的那条证据,来源备注里有这个数;并列的几个数都跟在同一个方向词后面
  const row = audit("题材排名 69，当天共 86 个题材 [ev-rank]。百货、一般零售分别下跌 1.72%、2.1% [ev-bk1][ev-bk2]。");
  assert.deepEqual([row.total, row.bound, row.loose], [4, 4, 0], JSON.stringify(row));
  // 没引用那条证据:86、2.1 这种短的数不算有出处
  assert.deepEqual(flat(audit("当天共 86 个题材，一般零售跌 2.1%。").unsourced), ["86个", "2.1%"].map((x) => flat(audit("当天共 86 个题材，一般零售跌 2.1%。").unsourced).find((u) => u.startsWith(x.slice(0, 2))) ?? x));
  assert.equal(audit("当天共 86 个题材，一般零售跌 2.1%。").loose, 2);
  // 36.29 写得够细,资料原文里有就算
  assert.equal(audit("换手从 36.29% 降下来。").loose, 0);

  // 自己设的条件和真没出处的分开
  const cond = audit("成立条件：炸板率仍在 30% 以上、涨停家数不低于 50 家；跌破 13.9 元作废。均价 13.92 元。");
  assert.equal(cond.loose, 4, JSON.stringify(cond));
  assert.equal(cond.conditions, 3);
  assert.deepEqual(flat(cond.thresholds).map((x) => Number.parseFloat(x)), [30, 50, 13.9]);
  assert.deepEqual(flat(cond.unsourced).map((x) => Number.parseFloat(x)), [13.92]);
  // 对得上资料的数,就算后面跟着「以上」也不算设的条件
  const fact = audit("换手 17.1% 以上 [ev-turn]。");
  assert.deepEqual([fact.bound, fact.conditions ?? 0], [1, 0]);
});

test("数字核对:方向说反的不算对得上 —— 引用了证据也要看正负号,方向词后面夹着相反方向的词不取反", () => {
  const dossier = [
    "- 当日变动 = -7.34% (2026-12-22) [ev-chg] 来源:行情",
    "- 主力净额 = -22200 万元 (2026-12-22) [ev-flow] 来源:资金",
  ].join("\n");
  const hints = { dossier, negativeWords: ["跌", "流出", "缩", "亏"], positiveWords: ["涨", "升", "流入", "盈", "止跌", "跌停"] };
  const audit = (text: string) => auditDebateNumbers(text, [-7.34, -22200], hints);
  const ok = (text: string) => assert.deepEqual([audit(text).bound, audit(text).loose], [1, 0], text);
  const bad = (text: string) => assert.deepEqual([audit(text).bound, audit(text).loose], [0, 1], text);
  // 资料是 -7.34%:写成下跌、写出负号,对得上;写成上涨,引用了那条证据也不算
  ok("收盘下跌 7.34% [ev-chg]。");
  ok("跌幅达 7.34% [ev-chg]。");
  ok("当日变动 -7.34% [ev-chg]。");
  bad("收盘上涨 7.34% [ev-chg]。");
  bad("当日变动 7.34% [ev-chg]。");
  // 资料是净流出 2.22 亿元:说成净流入不算
  ok("主力净流出 2.22 亿元 [ev-flow]。");
  bad("主力净流入 2.22 亿元 [ev-flow]。");
  // 方向词和数字之间夹着相反方向的词,或方向词只是别的词的一部分:不取反
  for (const text of ["缩量上涨 7.34%。", "止跌回升 7.34%。", "涨跌幅 7.34%。", "跌停价 7.34 元。", "扭亏为盈 2.22 亿元。"]) bad(text);
  // 隔着逗号的方向词不管后面的数
  bad("前一日大跌，今日上涨 7.34%。");
  ok("前一日大涨，今日下跌 7.34%。");
});

test("数字核对:整份资料里出现过的数只按原值、同单位算,换个量级撞上的不算", () => {
  const dossier = [
    "- 题材排名 = 69 (2026-12-22) [ev-rank] 来源:题材树 — 当天共 206 个题材",
    "- 公告摘录 = 当日成交 36.29 亿元，换手率 8.76% (2026-12-22) [ev-doc-1] 来源:公告",
  ].join("\n");
  const audit = (text: string) => auditDebateNumbers(text, [69], { dossier });
  // 备注里是「206 个题材」:编一个 2.06 亿元、20.6%,不能因为数字一样就算有出处
  assert.equal(audit("封单 2.06 亿元。").loose, 1);
  assert.equal(audit("占比 20.6%。").loose, 1);
  // 原值、同单位才算
  assert.equal(audit("当天共 206 个题材。").loose, 0);
  assert.equal(audit("当日成交 36.29 亿元。").loose, 0);
  assert.equal(audit("换手率 8.76%。").loose, 0);
  // 数一样、单位不一样:不算
  assert.equal(audit("最高 8.76 元。").loose, 1);
  assert.equal(audit("换手率 36.29%。").loose, 1);
});

test("数字核对:只有比较词、不是在说条件的句子,数对不上就是没出处", () => {
  const hints = { thresholdWords: ["突破", "跌破"] };
  const audit = (text: string, more: object = {}) => auditDebateNumbers(text, [], { ...hints, ...more });
  // 陈述事实:编出来的数不能躲进「自己设的条件」
  for (const text of ["当日封单超过 9.87 亿元。", "封单降至 1.23 亿元。", "封单约 9.87 亿元左右。", "当日涨幅突破 45.6%。"]) {
    const a = audit(text);
    assert.deepEqual([a.conditions ?? 0, (a.unsourced ?? []).length], [0, 1], `${text} ${JSON.stringify(a)}`);
  }
  // 说条件的句子:一个标题管到句号,分号隔开的几条都算
  const list = audit("成立条件：换手不低于 10%；量比不低于 1.5 倍；不跌破 8.13 元。当日封单超过 9.87 亿元。");
  assert.deepEqual([list.conditions, (list.unsourced ?? []).map((x) => Number.parseFloat(x))], [3, [9.87]], JSON.stringify(list));
  assert.equal(audit("若次日封单超过 9.87 亿元则成立。").conditions, 1);
  assert.equal(audit("封单跌破 1.23 亿元即失效。").conditions, 1);
  // 「成立、失效、是否」单独出现不等于在说条件:前半句是结论、后半句是陈述
  for (const text of ["多方论点成立，当日封单超过 9.87 亿元。", "该论点已失效，换手率超过 45.6%。", "不管是否涨停，当日封单超过 9.87 亿元。"]) {
    const a = audit(text);
    assert.deepEqual([a.conditions ?? 0, (a.unsourced ?? []).length], [0, 1], `${text} ${JSON.stringify(a)}`);
  }
  // 「是否、需要」和数字在同一半句里才算;「则失效」「时成立」管一整句
  for (const text of ["次日换手率是否超过 45.6%。", "多方需要封单回到 9.87 亿元以上。", "换手率低于 4.56%，则失效。", "换手率不低于 4.56% 时成立。"]) {
    assert.equal(audit(text).conditions, 1, text);
  }
  // 结构化结果里的条件栏(成立 / 失效条件、观察点的条件线)本身就是条件,不用再有「若」「如果」
  assert.equal(audit("不低于 1.5 倍").conditions ?? 0, 0);
  assert.equal(audit("不低于 1.5 倍", { conditionLines: ["不低于 1.5 倍"] }).conditions, 1);
  // 条件栏里没带比较词的数照样要有出处
  assert.equal(audit("当日低点 8.13 元", { conditionLines: ["当日低点 8.13 元"] }).conditions ?? 0, 0);
});

test("数字核对:写了算式且重算通过的,不进「没出处」也不进「设的条件」", () => {
  const a = auditDebateNumbers("封单 3.5 - 1.2 = 2.3 亿元以上；若另一处回到 28.5 亿元以上则成立。", [], {});
  assert.equal(a.badMath.length, 0, JSON.stringify(a));
  assert.equal(a.bound + a.derived + a.loose, a.total);
  assert.ok(a.derived >= 1, "算式里的数算有交代");
  assert.deepEqual((a.thresholds ?? []).map((x) => Number.parseFloat(x)), [28.5], JSON.stringify(a));
  assert.equal(a.conditions, 1);
  assert.deepEqual(a.unsourced, []);
});
