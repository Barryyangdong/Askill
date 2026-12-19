import assert from "node:assert/strict";
import { after, test } from "node:test";

import "../src/finance/register.ts";
import { DebateError, MAX_DEBATE_MESSAGE, advanceDebate, getDebate, renderDossier, resetDebates, startDebate, supplementDebate, type ChatFn } from "../src/debate.ts";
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
  for (const x of seen) assert.ok((x.maxTokens ?? 0) >= (x.stage === "referee" ? 5000 : 2000), `${x.stage} 要带最多写多少`);
  assert.ok(seen.find((x) => x.stage === "referee")!.maxTokens! > seen[0]!.maxTokens!, "综合判断带结构化结论，给得更多");
});
