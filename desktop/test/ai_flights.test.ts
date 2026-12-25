// 等回答的那一轮跟着对话走：换页、关侧栏、界面卸掉都不打断；回答到了写回它自己那份对话，并留下「到了没看」的记号。
import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { flightBoard, flightOf, landedOf, LOST_REPLY, markSeen, resetFlightsForTest, startFlight, stopFlight, watchFlight, type FlightEnd } from "../src/core/ai/flights.ts";
import { dropChat, keepTurn, settleTurn, type AiMsg, type AiReply } from "../src/core/ai/useAiChat.ts";

/** 给测试用的浏览器存储替身；返回还原函数和里面的内容 */
function fakeStorage() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
  } });
  return { store, restore: () => { if (original) Object.defineProperty(globalThis, "localStorage", original); else Reflect.deleteProperty(globalThis, "localStorage"); } };
}
/** 一个由测试决定什么时候答完的请求 */
function pending() {
  let resolve!: (r: AiReply) => void, reject!: (e: unknown) => void, calls = 0, signal: AbortSignal | null = null, progress: ((t: string) => void) | null = null;
  const promise = new Promise<AiReply>((a, b) => { resolve = a; reject = b; });
  return {
    run: (s: AbortSignal, onProgress: (t: string) => void) => { calls++; signal = s; progress = onProgress; return promise; },
    resolve, reject, get calls() { return calls; }, get signal() { return signal!; }, say: (t: string) => progress?.(t),
  };
}
const stored = (store: Map<string, string>, key: string): AiMsg[] => JSON.parse(store.get(`vr-ai-chat:${key}`) ?? "[]");
const u = (content: string): AiMsg => ({ role: "user", content });
const a = (content: string, partial = false): AiMsg => ({ role: "assistant", content, ...(partial ? { partial } : {}) });

test("问完就换页：没有界面在看这份对话，回答照样等完，接到它自己存着的记录后面，并记成「到了没看」", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    store.set("vr-ai-chat:review", JSON.stringify([u("早先的问题"), a("早先的回答")]));
    const p = pending();
    const done = startFlight({ key: "review", title: "复盘 12-24", question: "今天主线是什么", run: p.run, keep: (end) => keepTurn("review", end) });
    assert.ok(done, "发出去了");
    assert.equal(flightOf("review")?.question, "今天主线是什么");
    assert.equal(flightBoard().flying.length, 1);
    p.say("正在查盘面读数");
    assert.equal(flightOf("review")?.progress, "正在查盘面读数");
    // 这时界面已经换到别的页面（没有 watchFlight）；请求没有被中止
    assert.equal(p.signal.aborted, false);
    p.resolve({ content: "主线是甲题材。", actions: [] });
    await done;
    assert.equal(flightOf("review"), undefined);
    assert.deepEqual(stored(store, "review").map((m) => m.content), ["早先的问题", "早先的回答", "今天主线是什么", "主线是甲题材。"]);
    assert.deepEqual({ ...landedOf("review"), at: 0 }, { key: "review", title: "复盘 12-24", question: "今天主线是什么", at: 0, ok: true });
    markSeen("review");
    assert.equal(landedOf("review"), undefined, "看过了就不再提醒");
    assert.deepEqual(flightBoard(), { flying: [], landed: [] });
  } finally { resetFlightsForTest(); restore(); }
});

test("界面正显示这份对话：结果交给界面去改消息列表，不另写一遍存储", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    const p = pending(), ends: FlightEnd[] = [];
    let kept = 0;
    const off = watchFlight("stock:600519", (end) => ends.push(end));
    const done = startFlight({ key: "stock:600519", title: "个股", question: "为什么涨停", run: p.run, keep: () => { kept++; } });
    p.resolve("因为公告。");
    await done;
    assert.deepEqual(ends, [{ type: "reply", question: "为什么涨停", reply: "因为公告。" }]);
    assert.equal(kept, 0);
    assert.equal(store.has("vr-ai-chat:stock:600519"), false);
    off();
    // 界面的那一步：空回答换成正文；界面中途换过又回来、列表里没有这一轮，就整轮接上
    assert.deepEqual(settleTurn([u("为什么涨停"), a("", true)], ends[0]!), [u("为什么涨停"), a("因为公告。")]);
    assert.deepEqual(settleTurn([u("旧"), a("旧答")], ends[0]!), [u("旧"), a("旧答"), u("为什么涨停"), a("因为公告。")]);
  } finally { resetFlightsForTest(); restore(); }
});

test("同一份对话同一时刻只等一轮：连点两次只发一遍；别的对话各等各的", async () => {
  const { restore } = fakeStorage();
  resetFlightsForTest();
  try {
    const p = pending(), q = pending();
    const first = startFlight({ key: "k", title: "", question: "一", run: p.run, keep() {} });
    assert.equal(startFlight({ key: "k", title: "", question: "二", run: p.run, keep() {} }), null);
    assert.equal(p.calls, 1);
    assert.ok(startFlight({ key: "other", title: "", question: "三", run: q.run, keep() {} }));
    assert.equal(flightBoard().flying.length, 2);
    p.resolve("好"); q.resolve("好");
    await first;
    assert.equal(landedOf("k"), undefined, "没有名字的对话界面没处提醒，不留「到了没看」的记号");
    // 答完以后同一份对话可以再问
    assert.ok(startFlight({ key: "k", title: "", question: "四", run: pending().run, keep() {} }));
  } finally { resetFlightsForTest(); restore(); }
});

test("用户点停止：请求被中止，迟到的回答不算数、不写存储、不提醒", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    const p = pending(), ends: FlightEnd[] = [];
    watchFlight("k", (end) => ends.push(end));
    const done = startFlight({ key: "k", title: "页", question: "问", run: p.run, keep: (end) => keepTurn("k", end) });
    assert.equal(stopFlight("k"), true);
    assert.equal(p.signal.aborted, true);
    assert.deepEqual(ends, [{ type: "stopped", question: "问" }]);
    p.resolve("迟到的回答");
    await done;
    assert.equal(ends.length, 1);
    assert.equal(landedOf("k"), undefined);
    assert.equal(store.has("vr-ai-chat:k"), false);
    assert.equal(stopFlight("k"), false, "没有在等的可停");
    // 界面的那一步：空回答连同它前面的提问一起去掉，不留孤立的提问
    assert.deepEqual(settleTurn([u("旧"), a("旧答"), u("问"), a("", true)], ends[0]!), [u("旧"), a("旧答")]);
  } finally { resetFlightsForTest(); restore(); }
});

test("没答成（报错、空回答）：不往对话里写东西；没人在看时记下原因，等用户回来说明白", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    const p = pending();
    const done = startFlight({ key: "k", title: "页", question: "问", run: p.run, keep: (end) => keepTurn("k", end) });
    p.reject(new Error("模型暂时连不上"));
    await done;
    assert.equal(store.has("vr-ai-chat:k"), false);
    assert.deepEqual({ ...landedOf("k"), at: 0 }, { key: "k", title: "页", question: "问", at: 0, ok: false, error: "模型暂时连不上" });
    // 再问一次：上一轮的提醒不留着
    const q = pending();
    const again = startFlight({ key: "k", title: "页", question: "再问", run: q.run, keep: (end) => keepTurn("k", end) });
    assert.equal(landedOf("k"), undefined);
    q.resolve({ content: "   " });
    await again;
    assert.equal(landedOf("k")?.error, "模型没有返回内容（空回答）");
    assert.equal(store.has("vr-ai-chat:k"), false, "空回答不落盘");
  } finally { resetFlightsForTest(); restore(); }
});

test("没有界面在看、回答又没能存下：不报「回答好了」，记成没答成并写明原因，等用户回来把问题再发一次", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    // 存储写不进去（满了、被禁用）
    (globalThis.localStorage as unknown as { setItem: () => void }).setItem = () => { throw new Error("QuotaExceededError"); };
    const p = pending();
    const done = startFlight({ key: "review", title: "复盘 12-24", question: "今天主线是什么", run: p.run, keep: (end) => keepTurn("review", end) });
    p.resolve("主线是甲题材。");
    await done;
    assert.equal(store.has("vr-ai-chat:review"), false);
    assert.deepEqual({ ...landedOf("review"), at: 0 }, { key: "review", title: "复盘 12-24", question: "今天主线是什么", at: 0, ok: false, error: LOST_REPLY });
    assert.match(LOST_REPLY, /没能留住/);
    // 没答成的那一轮本来就不用存：不算「没留住」，照原来的原因说
    const q = pending();
    const failed = startFlight({ key: "k", title: "页", question: "问", run: q.run, keep: (end) => keepTurn("k", end) });
    q.reject(new Error("模型暂时连不上"));
    await failed;
    assert.equal(landedOf("k")?.error, "模型暂时连不上");
    // 留不住时抛错的也一样
    const r = pending();
    const thrown = startFlight({ key: "t", title: "页", question: "问", run: r.run, keep: () => { throw new Error("boom"); } });
    r.resolve("答");
    await thrown;
    assert.deepEqual([landedOf("t")?.ok, landedOf("t")?.error], [false, LOST_REPLY]);
  } finally { resetFlightsForTest(); restore(); }
});

test("删掉一份对话：它还在等的那一轮一起停掉，迟到的回答不会把删掉的对话重新写出来", async () => {
  const { store, restore } = fakeStorage();
  resetFlightsForTest();
  try {
    store.set("vr-ai-chat:t1", JSON.stringify([u("早先的问题"), a("早先的回答")]));
    store.set("vr-ai-epoch:t1", "2");
    const p = pending();
    const done = startFlight({ key: "t1", title: "", question: "再问一句", run: p.run, keep: (end) => keepTurn("t1", end) });
    dropChat("t1");
    assert.equal(p.signal.aborted, true, "请求中止了");
    assert.equal(flightOf("t1"), undefined);
    p.resolve("迟到的回答");
    await done;
    assert.deepEqual([store.has("vr-ai-chat:t1"), store.has("vr-ai-epoch:t1")], [false, false], "目录里已经没有它：不能再写出一份看不到也删不掉的内容");
    assert.equal(landedOf("t1"), undefined);
    // 没有在等的照常删
    store.set("vr-ai-chat:t2", JSON.stringify([u("问"), a("答")]));
    dropChat("t2");
    assert.equal(store.has("vr-ai-chat:t2"), false);
  } finally { resetFlightsForTest(); restore(); }
});

test("从写着「问这一页」的入口进对话：回到本页自己的对话；留着的那份还在等回答就不动它", async () => {
  const { restore } = fakeStorage();
  resetFlightsForTest();
  try {
    const { useAiDockState } = await import("../src/core/ai/dockState.ts");
    const dock = () => useAiDockState.getState();
    const p = pending();
    const done = startFlight({ key: "a", title: "甲页", question: "问", run: p.run, keep() {} });
    dock().setOpen(false);
    dock().setHold({ key: "a", title: "甲页" });
    dock().openForPage();
    assert.equal(dock().open, true);
    assert.deepEqual(dock().hold, { key: "a", title: "甲页" }, "还在等：侧栏留在提问的那份上");
    p.resolve("好了");
    await done;
    dock().setOpen(false);
    dock().openForPage();
    assert.equal(dock().open, true);
    assert.equal(dock().hold, null, "答完了：回到本页的对话");
  } finally { resetFlightsForTest(); restore(); }
});

test("侧栏留在提问的那份对话上：换了页也写明这段对话是在哪问的，答完可以回到本页对话；等待时说明可以走开", async () => {
  await withRenderer(async (r) => {
    const { DockHeldNotice } = await r.load("/src/core/ai/AiDock.tsx");
    const { WaitingStatus } = await r.load("/src/core/ai/AiMessages.tsx");
    const done = r.html(DockHeldNotice, { title: "复盘 12-24", waiting: false, onBack() {} });
    assert.match(textOf(done), /这段对话是在「复盘 12-24」问的。/);
    assert.match(done, /<button[^>]*>回到本页对话<\/button>/);
    const waiting = r.html(DockHeldNotice, { title: "复盘 12-24", waiting: true, onBack() {} });
    assert.match(textOf(waiting), /这一问还在回答，换页面不影响，好了会留在这里。/);
    assert.doesNotMatch(waiting, /<button/, "还在等的时候不给换对话的按钮");
    const bubble = textOf(r.html(WaitingStatus, { seconds: 3, progress: "正在查盘面读数" }));
    assert.match(bubble, /正在查盘面读数/);
    assert.match(bubble, /可以先去看别的页面，回答好了会留在这里/);
    // 在等的那条空回答不单独画一格：只有落款、没有正文的回答会让人以为答完了
    const { AiMessages } = await r.load("/src/core/ai/AiMessages.tsx");
    const list = r.html(AiMessages, {
      msgs: [{ role: "user", content: "今天主线是什么" }, { role: "assistant", content: "", partial: true }],
      loading: true, progress: "正在查盘面读数", err: null, renderReply: (text: string) => `落款${text}`,
    });
    assert.match(textOf(list), /今天主线是什么/);
    assert.doesNotMatch(list, /落款/, "空回答不交给回答的渲染");
    assert.doesNotMatch(list, /ai-message-assistant/);
    assert.match(textOf(list), /正在查盘面读数/);
  });
});
