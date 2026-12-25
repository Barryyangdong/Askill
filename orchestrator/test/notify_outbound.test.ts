/**
 * 往外发的队列:随时发生的提醒写完收件箱就过,往外发在后台排队。
 * 一处不通不拖住调用方;积压有上限,放下的、等太久不再发的,都在那个去处上写明原因;进程正常退出前限时等发完。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { alertNotices, notifyAction, notifyOverview, outboundSettled } from "../src/notify.ts";
import { wechatPoll, wechatPull, wechatStart } from "../src/notify_wechat.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { startWorker } from "../src/worker.ts";

const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hook = (n: number) => `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key(n)}`;
const sh = (s: string) => new Date(`${s}:00+08:00`);
const pause = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

/** 假的群机器人:`slow` 里那几把 key 要等放行(open)才回 */
function fakeHooks(slow: string[] = []) {
  const calls: { key: string; text: string }[] = [];
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const doFetch = (async (url: string | URL, init?: RequestInit) => {
    const k = new URL(String(url)).searchParams.get("key")!;
    calls.push({ key: k, text: (JSON.parse(String(init?.body)) as { text: { content: string } }).text.content });
    if (slow.includes(k)) await gate;
    return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
  }) as typeof fetch;
  return { calls, open, to: (n: number) => calls.filter((c) => c.key === key(n)), deps: { fetch: doFetch, sleep: async () => undefined } };
}
const until = async (what: string, ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300; i++) { if (await ok()) return; await pause(5); } assert.fail(what); };

/** 一个接了一个群机器人(0 号)的数据目录 */
async function connected() {
  const ctx: ServiceContext = { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "askill-outbound-")), python: "/nonexistent/python-for-test", node: process.execPath };
  await notifyAction(ctx, "webhooks/add", { url: hook(0) }, { def: null });
  return { ctx, clean: () => fs.rmSync(ctx.dataRoot, { recursive: true, force: true }) };
}
const notice = (id: string) => ({ id, job: "watch", job_label: "盯盘", title: id, lines: ["一行事实"], link: "/x" });
const channel = async (ctx: ServiceContext) => (await notifyOverview(ctx, { def: null })).settings.webhooks[0]!;
const titles = async (ctx: ServiceContext) => (await notifyOverview(ctx, { def: null })).inbox.items.map((x) => x.title);

test("群机器人不通:收件箱照写、调用方不等;一批一批来;排着队时删掉了机器人,轮到也不再往那边发", async () => {
  const s = await connected();
  const f = fakeHooks([key(0)]);
  const now = sh("2026-12-25T10:00");
  try {
    await alertNotices(s.ctx, [notice("第一条")], { now, deps: f.deps });
    await alertNotices(s.ctx, [notice("第二条")], { now, deps: f.deps });
    assert.deepEqual(await titles(s.ctx), ["第二条", "第一条"]);
    await until("第一条在发", () => f.calls.length === 1);
    await pause(30);
    assert.equal(f.calls.length, 1, "第一条没回,第二条不发");
    f.open();
    await outboundSettled();
    assert.deepEqual(f.calls.map((c) => /第.条/.exec(c.text)![0]), ["第一条", "第二条"]);
    // 排着队的时候删掉了群机器人
    const slow = fakeHooks([key(0)]);
    await alertNotices(s.ctx, [notice("占着")], { now, deps: slow.deps });
    await until("占着", () => slow.calls.length === 1);
    await alertNotices(s.ctx, [notice("排着")], { now, deps: slow.deps });
    const gone = (await channel(s.ctx)).id;
    const marks = () => Object.keys((JSON.parse(fs.readFileSync(path.join(s.ctx.dataRoot, "notify", "state.json"), "utf8")) as { channels: Record<string, unknown> }).channels);
    assert.deepEqual(marks(), [gone]);
    await notifyAction(s.ctx, "webhooks/remove", { id: gone }, { def: null });
    assert.deepEqual(marks(), [], "删掉时它的收发记录也清掉");
    slow.open();
    await outboundSettled();
    assert.equal(slow.calls.length, 1);
    assert.equal((await titles(s.ctx)).length, 4, "收件箱一条不少");
  } finally { f.open(); await outboundSettled(); s.clean(); }
});

test("积压太多:放下最早的,在每个去处上写明原因", async () => {
  const s = await connected();
  const f = fakeHooks([key(0)]);
  const now = sh("2026-12-25T10:00");
  try {
    // 接上微信,看原因是不是两边都记
    const wx = (async (url: string | URL) => new Response(JSON.stringify(String(url).includes("get_bot_qrcode") ? { qrcode: "Q", qrcode_img_content: "https://liteapp.weixin.qq.com/q/1" }
      : { status: "confirmed", bot_token: "t", ilink_bot_id: "b", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: "me" }))) as typeof fetch;
    await wechatStart(s.ctx.dataRoot, { fetch: wx, now: () => now });
    await wechatPoll(s.ctx.dataRoot, undefined, { fetch: wx, now: () => now });
    for (let i = 0; i < 24; i++) await alertNotices(s.ctx, [notice(`甲${i}`)], { now, deps: f.deps });
    // 第 0 批正在发、后面排 20 批,所以最早排上的 1、2、3 被放下
    await until("放下的写明了原因", async () => !!(await channel(s.ctx)).last_error && !!(await notifyOverview(s.ctx, { def: null, now })).settings.wechat!.last_error);
    const ov = await notifyOverview(s.ctx, { def: null, now });
    assert.match(ov.settings.webhooks[0]!.last_error!, /排着队的提醒太多/);
    assert.match(ov.settings.wechat!.last_error!, /排着队的提醒太多/);
    assert.equal(ov.inbox.total, 24, "收件箱一条不少");
    f.open();
    await outboundSettled();
    assert.deepEqual(f.calls.map((c) => /甲\d+/.exec(c.text)![0]), ["甲0", ...Array.from({ length: 20 }, (_, i) => `甲${i + 4}`)]);
  } finally { f.open(); await outboundSettled(); s.clean(); }
});

test("排了太久的不再发:过了时的提醒不推,原因记在去处上", async (t) => {
  const s = await connected();
  const f = fakeHooks([key(0)]);
  const now = sh("2026-12-25T10:00");
  try {
    await alertNotices(s.ctx, [notice("第一条")], { now, deps: f.deps });
    await alertNotices(s.ctx, [notice("第二条")], { now, deps: f.deps });
    await until("第一条在发", () => f.calls.length === 1);
    const real = performance.now.bind(performance);
    t.mock.method(performance, "now", () => real() + 11 * 60_000);
    f.open();
    await outboundSettled();
    assert.equal(f.calls.length, 1);
    assert.match((await channel(s.ctx)).last_error!, /等了太久没发出去/);
  } finally { f.open(); await outboundSettled(); s.clean(); }
});

test("进程停下前限时等外发发完;到时限就不等了", async () => {
  const s = await connected();
  const f = fakeHooks([key(0)]);
  try {
    await alertNotices(s.ctx, [notice("刚触发")], { now: sh("2026-12-25T10:00"), deps: f.deps });
    await until("在发", () => f.calls.length === 1);
    const began = Date.now();
    await outboundSettled(40);
    assert.ok(Date.now() - began < 1_000, "到时限就放手");
    let closed = false;
    const worker = startWorker(s.ctx, { env: { VRA_SCHEDULER: "off" }, startServices: () => () => undefined, closePools: async () => { closed = true; } });
    const stopping = worker.stop();
    await pause(30);
    assert.equal(closed, false, "还在等那一条");
    f.open();
    await stopping;
    assert.equal(closed, true);
    assert.ok((await channel(s.ctx)).last_ok_at, "发完、记下来了才走");
  } finally { f.open(); await outboundSettled(); s.clean(); }
});

test("几个去处同时发:一个不回不耽误另一个;测试同时只发一条", async () => {
  const s = await connected();
  const f = fakeHooks([key(0)]);
  try {
    await notifyAction(s.ctx, "webhooks/add", { url: hook(7) }, { def: null });
    await alertNotices(s.ctx, [notice("一条")], { now: sh("2026-12-25T10:00"), deps: f.deps });
    await until("第二个群不用等第一个", () => f.to(7).length === 1);
    const id = (await channel(s.ctx)).id;
    const going = notifyAction(s.ctx, "test", { channel: id }, { def: null, deps: f.deps });
    await until("测试在发", () => f.to(0).length === 2);
    await assert.rejects(notifyAction(s.ctx, "test", { channel: id }, { def: null, deps: f.deps }), (e: unknown) => e instanceof ServiceError && e.code === "rate_limited" && /上一条测试还没发完/.test(e.message));
    f.open();
    await going;
    await notifyAction(s.ctx, "test", { channel: id }, { def: null, deps: f.deps });
    assert.equal(f.to(0).length, 3, "发完了可以再发");
  } finally { f.open(); await outboundSettled(); s.clean(); }
});

test("什么都没接就不排队", async () => {
  const s = await connected();
  try {
    await notifyAction(s.ctx, "webhooks/remove", { id: (await channel(s.ctx)).id }, { def: null });
    const f = fakeHooks();
    assert.equal(await alertNotices(s.ctx, [notice("一条")], { deps: f.deps }), 1);
    await outboundSettled();
    assert.equal(f.calls.length, 0);
    assert.deepEqual(await wechatPull(s.ctx), { got: false, stop: true });
  } finally { s.clean(); }
});
