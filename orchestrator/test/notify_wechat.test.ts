// 提醒发到微信:扫码接上、对方先开口才能发、24 小时和 10 条的限制、收到话就续上并回执;
// 随时发生的提醒(alertNotices):同一个编号只进一次收件箱、只往外发一次。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { alertNotices, outboundSettled, notifyAction, notifyOverview } from "../src/notify.ts";
import {
  registerWechatDigest, startWechatInbox, wechatBinding, wechatHost, wechatPoll, wechatPull, wechatSend, wechatStart, wechatStatus,
  WECHAT_ROUND, WECHAT_WINDOW_MS,
} from "../src/notify_wechat.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";

const WECOM = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa";
const TOKEN = "bot-token-SECRET-0001";
const ME = "user-me@im.wechat";

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-wechat-")), python: "python3", node: process.execPath };
}
const clean = (ctx: ServiceContext) => fs.rmSync(ctx.dataRoot, { recursive: true, force: true });

interface Call { url: string; path: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }
type Reply = Record<string, unknown> | Error | { http: number };
/** 真送出去的那种回应:带消息编号,没有 ret。只回 { ret: 0 } 的,手机上什么都收不到 */
const SENT = { message_id: "7500478461193313672" };
/** 假的微信接口:按路径回脚本里排好的下一条;没排的回默认值 */
function fakeWechat(script: Partial<Record<"get_bot_qrcode" | "get_qrcode_status" | "getupdates" | "sendmessage" | "webhook", Reply[]>> = {}) {
  const calls: Call[] = [];
  const fallback: Record<string, Record<string, unknown>> = {
    get_bot_qrcode: { qrcode: "QR-1", qrcode_img_content: "https://liteapp.weixin.qq.com/q/abc?qrcode=QR-1&bot_type=3" },
    get_qrcode_status: { status: "wait" }, getupdates: { ret: 0, msgs: [] }, sendmessage: SENT, webhook: { errcode: 0, code: 0 },
  };
  const doFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const name = u.hostname === "qyapi.weixin.qq.com" || u.hostname === "open.feishu.cn" ? "webhook" : u.pathname.split("/").pop()!;
    calls.push({ url: String(url), path: name, method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    const next = (script as Record<string, Reply[] | undefined>)[name]?.shift() ?? fallback[name]!;
    if (next instanceof Error) throw next;
    if ("http" in next && typeof next.http === "number") return new Response("{}", { status: next.http });
    return new Response(JSON.stringify(next), { status: 200 });
  }) as typeof fetch;
  return { calls, fetch: doFetch, of: (name: string) => calls.filter((c) => c.path === name) };
}
const at = (s: string) => new Date(`${s}:00+08:00`);
const clock = (s: string) => () => at(s);
const said = (text: string, when: string, more: Record<string, unknown> = {}) => ({
  from_user_id: ME, message_type: 1, create_time_ms: at(when).getTime(), context_token: `ctx-${when}`, item_list: [{ type: 1, text_item: { text } }], ...more,
});
const textOf = (c: Call) => ((c.body!.msg as { item_list: { text_item: { text: string } }[] }).item_list[0]!.text_item.text);

/** 扫码接上(还没说过话) */
async function bind(ctx: ServiceContext, when = "2026-12-25T09:00") {
  const w = fakeWechat({ get_qrcode_status: [{ status: "confirmed", bot_token: TOKEN, ilink_bot_id: "bot-1", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME }] });
  await wechatStart(ctx.dataRoot, { fetch: w.fetch, now: clock(when) });
  assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch, now: clock(when) }), { status: "bound" });
}
/** 接上并说过第一句话 */
async function active(ctx: ServiceContext, when = "2026-12-25T09:00") {
  await bind(ctx, when);
  const w = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "buf-1", msgs: [said("在吗", when)] }] });
  assert.deepEqual(await wechatPull(ctx, { deps: { fetch: w.fetch, now: clock(when) } }), { got: true, stop: false });
  return w;
}

test("接口主机只认 weixin.qq.com 下的 https", () => {
  assert.equal(wechatHost("https://ilinkai.weixin.qq.com"), "https://ilinkai.weixin.qq.com");
  assert.equal(wechatHost("sh.ilink.weixin.qq.com"), "https://sh.ilink.weixin.qq.com");
  for (const bad of ["http://ilinkai.weixin.qq.com", "https://weixin.qq.com.evil.com", "https://evil.com/weixin.qq.com", "https://ilinkai.weixin.qq.com:8443", "https://a@ilinkai.weixin.qq.com",
    "https://weixin.qq.com", "https://127.0.0.1", "", null, 3]) assert.equal(wechatHost(bad), null, String(bad));
});

test("扫码接上:要码、没扫、扫到、要填数字、填错、确认;凭据只存在本机数据目录里(仅当前用户可读),接口不回显", async () => {
  const ctx = tmpCtx();
  try {
    const w = fakeWechat({ get_qrcode_status: [
      { status: "wait" }, { status: "scaned" }, { status: "need_verifycode" }, { status: "need_verifycode" },
      { status: "confirmed", bot_token: TOKEN, ilink_bot_id: "bot-1", baseurl: "https://sh.ilink.weixin.qq.com", ilink_user_id: ME },
    ] });
    const deps = { fetch: w.fetch };
    const now = at("2026-12-25T09:00");
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", {}, { def: null, deps, now }), { status: "none" }, "没在扫码");
    const started = await notifyAction(ctx, "wechat/start", {}, { def: null, deps, now }) as { qr: string; expires_at: string };
    assert.equal(started.qr, "https://liteapp.weixin.qq.com/q/abc?qrcode=QR-1&bot_type=3");
    assert.equal(Date.parse(started.expires_at) - now.getTime(), 180_000);
    const first = w.of("get_bot_qrcode")[0]!;
    assert.deepEqual([first.method, first.url, first.body], ["POST", "https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3", { local_token_list: [] }]);
    assert.deepEqual([first.headers["iLink-App-Id"], first.headers["iLink-App-ClientVersion"], first.headers.AuthorizationType], ["bot", String(2 << 16 | 4 << 8 | 10), "ilink_bot_token"]);
    assert.equal(first.headers.Authorization, undefined, "要码时还没有凭据");
    // 一分钟内又要一次(页面刚关又开):回同一张,不向微信多要,也不顶掉他截了图正要去扫的那张;时限还是按第一次算
    for (const after of [2_000, 59_000]) assert.deepEqual(await notifyAction(ctx, "wechat/start", {}, { def: null, deps, now: new Date(now.getTime() + after) }), started);
    assert.equal(w.of("get_bot_qrcode").length, 1);

    assert.deepEqual(await notifyAction(ctx, "wechat/poll", {}, { def: null, deps, now }), { status: "wait" });
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", {}, { def: null, deps, now }), { status: "scanned" });
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", {}, { def: null, deps, now }), { status: "need_code", wrong: false });
    await assert.rejects(notifyAction(ctx, "wechat/poll", { code: "12a" }, { def: null, deps, now }), /数字/);
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", { code: "123456" }, { def: null, deps, now }), { status: "need_code", wrong: true });
    assert.match(w.of("get_qrcode_status").at(-1)!.url, /get_qrcode_status\?qrcode=QR-1&verify_code=123456$/);
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", { code: "654321" }, { def: null, deps, now }), { status: "bound" });
    assert.deepEqual(await notifyAction(ctx, "wechat/poll", {}, { def: null, deps, now }), { status: "bound" }, "接上以后再问:已经接上了");

    const b = (await wechatBinding(ctx.dataRoot))!;
    assert.deepEqual([b.token, b.user, b.base, b.last_in_at, b.sent], [TOKEN, ME, "https://sh.ilink.weixin.qq.com", null, 0]);
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(ctx.dataRoot, "notify", "wechat.json")).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "notify", "wechat-pending.json")), false, "扫码用的那张码用完就删");
    const ov = await notifyOverview(ctx, { def: null, now });
    assert.equal(ov.settings.wechat!.state, "waiting");
    assert.match(ov.settings.wechat!.reason!, /还没在微信里跟它说过话/);
    assert.doesNotMatch(JSON.stringify(ov), /SECRET|user-me|bot-1|ilink/, "总览里没有凭据、没有微信号");
    // 还没说过话:不发,也不去碰微信接口
    const before = w.calls.length;
    assert.deepEqual(await notifyAction(ctx, "test", { channel: "wechat" }, { def: null, deps, now }), { channel: "微信", ok: false, error: ov.settings.wechat!.reason });
    assert.equal(w.calls.length, before);
  } finally { clean(ctx); }
});

test("扫码的几种岔路:码过期、数字输错太多、微信说已经接过了、要换主机、回了不认识的主机", async () => {
  const ctx = tmpCtx();
  try {
    const w = fakeWechat({ get_qrcode_status: [
      { status: "scaned_but_redirect", redirect_host: "evil.example.com" }, { status: "scaned_but_redirect", redirect_host: "bj.ilink.weixin.qq.com" }, { status: "expired" },
      { status: "verify_code_blocked" }, { status: "binded_redirect" }, new Error("ECONNRESET"), { http: 502 },
    ] });
    const deps = { fetch: w.fetch, now: clock("2026-12-25T09:00") };
    await wechatStart(ctx.dataRoot, deps);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, deps), { status: "scanned" });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, deps), { status: "scanned" });
    assert.deepEqual(w.of("get_qrcode_status").map((c) => new URL(c.url).hostname), ["ilinkai.weixin.qq.com", "ilinkai.weixin.qq.com"], "不认识的主机不跟");
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, deps), { status: "expired", blocked: false });
    assert.equal(new URL(w.of("get_qrcode_status")[2]!.url).hostname, "bj.ilink.weixin.qq.com", "微信让换的主机:之后问它");
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, deps), { status: "none" }, "过期的码已经放下");
    const later = { fetch: w.fetch, now: clock("2026-12-25T09:01") };
    await wechatStart(ctx.dataRoot, later);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, later), { status: "expired", blocked: true });
    const third = { fetch: w.fetch, now: clock("2026-12-25T09:02") };
    await wechatStart(ctx.dataRoot, third);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, third), { status: "taken" });
    const fourth = { fetch: w.fetch, now: clock("2026-12-25T09:03") };
    await wechatStart(ctx.dataRoot, fourth);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, fourth), { status: "wait" }, "网络断了:当还没扫");
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, fourth), { status: "wait" }, "对方回 502:当还没扫");
    // 一张码一直没人扫:过了时限这边自己放下
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch, now: clock("2026-12-25T09:12") }), { status: "expired", blocked: false });
    assert.equal(await wechatBinding(ctx.dataRoot), null);
    // 要不到码
    const down = fakeWechat({ get_bot_qrcode: [new Error("ENOTFOUND"), { qrcode: "x", qrcode_img_content: "https://evil.example.com/q" }] });
    await assert.rejects(wechatStart(ctx.dataRoot, { fetch: down.fetch, now: clock("2026-12-25T09:20") }), (e: unknown) => e instanceof ServiceError && e.code === "wechat_unreachable");
    await assert.rejects(wechatStart(ctx.dataRoot, { fetch: down.fetch, now: clock("2026-12-25T09:21") }), /没要到二维码/);
  } finally { clean(ctx); }
});

test("对方先开口才能发:收到本人的第一句话就能发了,并回一句说明;别人的话、自己发出去的不算", async () => {
  const ctx = tmpCtx();
  try {
    await bind(ctx);
    registerWechatDigest("a", async () => ["此刻:甲规则 未满足", ""]);
    registerWechatDigest("b", async () => { throw new Error("这一家没取到"); });
    registerWechatDigest("c", async () => ["乙规则 已满足"]);
    const w = fakeWechat({ getupdates: [
      { ret: 0, get_updates_buf: "buf-0", msgs: [{ ...said("我是别人", "2026-12-25T09:01"), from_user_id: "someone-else" }, { ...said("机器人自己发的", "2026-12-25T09:01"), message_type: 2 }] },
      { ret: 0, get_updates_buf: "buf-1", msgs: [said("在吗", "2026-12-25T09:02")] },
    ] });
    const deps = { fetch: w.fetch, now: clock("2026-12-25T09:02") };
    assert.deepEqual(await wechatPull(ctx, { deps }), { got: false, stop: false });
    assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-25T09:02")))!.state, "waiting", "别人的话不算");
    assert.equal(w.of("sendmessage").length, 0);
    assert.deepEqual(await wechatPull(ctx, { deps }), { got: true, stop: false });
    const pulls = w.of("getupdates");
    assert.deepEqual(pulls.map((c) => (c.body as { get_updates_buf: string }).get_updates_buf), ["", "buf-0"], "接着上次的位置取");
    assert.equal(pulls[0]!.headers.Authorization, `Bearer ${TOKEN}`);
    // 回执:说明规矩 + 垂类给的几行;带着来信的会话记号,发给扫码的那个微信
    const reply = w.of("sendmessage");
    assert.equal(reply.length, 1);
    const msg = reply[0]!.body!.msg as Record<string, unknown>;
    assert.deepEqual([msg.to_user_id, msg.context_token, msg.message_type, msg.message_state], [ME, "ctx-2026-12-25T09:02", 2, 2]);
    assert.match(textOf(reply[0]!), /^接上了。短线王的提醒会发到这里，电脑开着、短线王在运行时才会发。\n微信规定：你超过 24 小时没跟我说话，或者我连着发满 10 条，就发不出来了。回我任意一句话就续上。\n此刻:甲规则 未满足\n乙规则 已满足$/);
    const st = (await wechatStatus(ctx.dataRoot, at("2026-12-25T09:02")))!;
    assert.deepEqual([st.state, st.remaining, st.until, st.reason], ["active", WECHAT_ROUND - 1, new Date(at("2026-12-25T09:02").getTime() + WECHAT_WINDOW_MS).toISOString(), null]);
    assert.equal((await wechatBinding(ctx.dataRoot))!.cursor, "buf-1", "取到本人的话才把位置落下来");
  } finally { for (const id of ["a", "b", "c"]) registerWechatDigest(id, null); clean(ctx); }
});

test("一轮 10 条:快到头时在末尾提醒回一句话;发满了不再去碰微信接口;回一句话就续上,一分钟内不连着回执", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);                                   // 09:00 说话,回执占 1 条
    const w = fakeWechat();
    const deps = { fetch: w.fetch, now: clock("2026-12-25T10:00") };
    for (let i = 2; i <= WECHAT_ROUND; i++) assert.deepEqual(await wechatSend(ctx.dataRoot, `第 ${i} 条`, { deps }), { ok: true });
    const texts = w.of("sendmessage").map(textOf);
    assert.equal(texts.length, 9);
    assert.equal(texts[6], "第 8 条", "还剩 2 条以上:不加提醒");
    assert.equal(texts[7], "第 9 条\n——\n这一轮还能再发 1 条。回我任意一句话，提醒就不会断。");
    assert.equal(texts[8], "第 10 条\n——\n这一轮发满了。回我任意一句话，提醒就不会断。");
    const full = await wechatSend(ctx.dataRoot, "第 11 条", { deps });
    assert.deepEqual(full, { ok: false, code: "paused", error: "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。" });
    assert.equal(w.of("sendmessage").length, 9, "发满了不再硬发");
    assert.deepEqual([(await wechatStatus(ctx.dataRoot, at("2026-12-25T10:00")))!.state, (await wechatStatus(ctx.dataRoot, at("2026-12-25T10:00")))!.remaining], ["paused", 0]);
    // 回一句话:续上,回执;半分钟后又说一句:续上,但不再回执
    const again = fakeWechat({ getupdates: [
      { ret: 0, get_updates_buf: "buf-2", msgs: [said("1", "2026-12-25T10:05")] },
      { ret: 0, get_updates_buf: "buf-3", msgs: [said("2", "2026-12-25T10:05"), said("3", "2026-12-25T10:05", { create_time_ms: at("2026-12-25T10:05").getTime() + 30_000 })] },
      { ret: 0, get_updates_buf: "buf-3", msgs: [said("3", "2026-12-25T10:05", { create_time_ms: at("2026-12-25T10:05").getTime() + 30_000 })] },
    ] });
    const d2 = { fetch: again.fetch, now: () => new Date(at("2026-12-25T10:05").getTime() + 40_000) };
    assert.equal((await wechatPull(ctx, { deps: { fetch: again.fetch, now: clock("2026-12-25T10:05") } })).got, true);
    assert.deepEqual(again.of("sendmessage").map(textOf), ["收到，续上了：接下来 24 小时内最多再发 9 条提醒。"]);
    assert.equal((await wechatPull(ctx, { deps: d2 })).got, true);
    assert.equal(again.of("sendmessage").length, 1, "一分钟内不连着回执");
    assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-25T10:06")))!.remaining, WECHAT_ROUND, "又说了话:条数重新算");
    // 进程重启后取到的还是那条旧话:不算新的,条数不重新算
    assert.deepEqual(await wechatSend(ctx.dataRoot, "x", { deps: d2 }), { ok: true });
    assert.equal((await wechatPull(ctx, { deps: d2 })).got, false);
    assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-25T10:06")))!.remaining, WECHAT_ROUND - 1);
  } finally { clean(ctx); }
});

test("24 小时没说话就不发;快到期时提醒;微信说不能发了、已经断开了、网络不通各记各的原因,凭据不进错误信息", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);                                   // 12-25 09:00 说话
    const w = fakeWechat({ sendmessage: [SENT, new Error(`connect ECONNREFUSED ${TOKEN}`), { http: 500 }, { ret: -2 }] });
    const soon = { fetch: w.fetch, now: clock("2026-12-26T06:30") };
    assert.deepEqual(await wechatSend(ctx.dataRoot, "盘前", { deps: soon }), { ok: true });
    assert.equal(textOf(w.of("sendmessage")[0]!), "盘前\n——\n这一轮还能再发 8 条。回我任意一句话，提醒就不会断。", "离到期不到 3 小时");
    // 网络不通、对方 500:这一条没发出去,名额还回去,原因里没有凭据
    for (const _ of [0, 1]) {
      const r = await wechatSend(ctx.dataRoot, "x", { deps: soon });
      assert.equal(r.ok, false);
      if (!r.ok) { assert.equal(r.code, "failed"); assert.doesNotMatch(r.error, /SECRET|ECONNREFUSED/); }
    }
    const st = (await wechatStatus(ctx.dataRoot, at("2026-12-26T06:30")))!;
    assert.deepEqual([st.state, st.remaining, st.last_error], ["active", 8, "这会儿连不上微信"]);
    assert.ok(st.last_ok_at && st.last_error_at);
    // 微信说这一轮不能发了:记成发满,等用户回一句话
    assert.deepEqual(await wechatSend(ctx.dataRoot, "x", { deps: soon }), { ok: false, code: "paused", error: "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。" });
    assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-26T06:30")))!.state, "paused");
    // 过了 24 小时:不发,不碰接口
    const n = w.calls.length;
    const late = await wechatSend(ctx.dataRoot, "x", { deps: { fetch: w.fetch, now: clock("2026-12-26T09:00") } });
    assert.deepEqual(late, { ok: false, code: "paused", error: "超过 24 小时没在微信里跟它说话，微信不让发了。去微信里回它一句话就续上。" });
    assert.equal(w.calls.length, n);
    // 用户在微信里解除了:发的时候才知道,记成要重新扫码;之后不再取消息
    const cut = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "b", msgs: [said("回来了", "2026-12-26T09:30")] }], sendmessage: [SENT, { ret: -14 }] });
    const d3 = { fetch: cut.fetch, now: clock("2026-12-26T09:30") };
    await wechatPull(ctx, { deps: d3 });
    assert.deepEqual(await wechatSend(ctx.dataRoot, "x", { deps: d3 }), { ok: false, code: "broken", error: "微信那边已经断开了，要重新扫码接上。" });
    assert.deepEqual(await wechatPull(ctx, { deps: d3 }), { got: false, stop: true });
    assert.equal((await notifyOverview(ctx, { def: null, now: at("2026-12-26T09:30") })).settings.wechat!.state, "broken");
    // 断开:这边的凭据删掉
    const ov = await notifyAction(ctx, "wechat/remove", {}, { def: null }) as Awaited<ReturnType<typeof notifyOverview>>;
    assert.equal(ov.settings.wechat, null);
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "notify", "wechat.json")), false);
    assert.deepEqual(await wechatSend(ctx.dataRoot, "x", { deps: d3 }), { ok: false, code: "none", error: "还没接微信" });
  } finally { clean(ctx); }
});

test("取消息时微信说已经断开:记成要重新扫码;别的错往上抛(后台隔一会儿再试);到时限没回算一次空转", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const w = fakeWechat({ getupdates: [timeout, { ret: -3, errmsg: "busy" }, { errcode: -14 }] });
    const deps = { fetch: w.fetch, now: clock("2026-12-25T11:00") };
    assert.deepEqual(await wechatPull(ctx, { deps }), { got: false, stop: false });
    await assert.rejects(wechatPull(ctx, { deps }), /取消息被拒/);
    assert.deepEqual(await wechatPull(ctx, { deps }), { got: false, stop: true });
    assert.equal((await wechatStatus(ctx.dataRoot))!.state, "broken");
  } finally { clean(ctx); }
});

test("随时发生的提醒:进收件箱并发到微信和群机器人;同一个编号只放一次、只发一次;静默时段只进收件箱", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);
    const w = fakeWechat();
    const deps = { fetch: w.fetch, sleep: async () => undefined };
    await notifyAction(ctx, "webhooks/add", { url: WECOM }, { def: null });
    const now = at("2026-12-25T10:32");
    const item = { id: "pw-1-2026-12-25-first", job: "watch", job_label: "盯盘", title: "甲规则 · 首次满足", lines: ["10:32 · 一行事实", "不构成建议。"], link: "/watch/personal?plan=1" };
    assert.equal(await alertNotices(ctx, [item, { ...item }], { now, deps }), 1, "一批里重复的只算一条");
    await outboundSettled();
    const box = (await notifyOverview(ctx, { def: null, now })).inbox;
    assert.deepEqual(box.items.map((x) => [x.id, x.title, x.read, x.kind, x.at]), [[item.id, item.title, false, "message", now.toISOString()]]);
    const want = /^【盯盘 · 甲规则 · 首次满足】\n10:32 · 一行事实\n不构成建议。\n(?:在本机)?打开:http\S+\/watch\/personal\?plan=1$/;
    assert.equal(w.of("webhook").length, 1);
    assert.match((w.of("webhook")[0]!.body!.text as { content: string }).content, want);
    assert.equal(w.of("sendmessage").length, 1);
    assert.match(textOf(w.of("sendmessage")[0]!), want);
    // 调用方断了再来一遍(同一个编号):不重复放,也不重复发
    assert.equal(await alertNotices(ctx, [item], { now: at("2026-12-25T10:33"), deps }), 0);
    await outboundSettled();
    assert.deepEqual([w.of("webhook").length, w.of("sendmessage").length, (await notifyOverview(ctx, { def: null })).inbox.total], [1, 1, 1]);
    const ov = await notifyOverview(ctx, { def: null, now });
    assert.deepEqual([ov.settings.webhooks[0]!.last_ok_at, ov.settings.wechat!.last_ok_at, ov.settings.wechat!.remaining], [now.toISOString(), now.toISOString(), WECHAT_ROUND - 2]);
    // 静默时段:只进收件箱(没登记定时计划时按 UTC 的时刻算)
    await notifyAction(ctx, "settings", { quiet: { enabled: true, from: "02:00", to: "03:00" } }, { def: null });
    assert.equal(await alertNotices(ctx, [{ ...item, id: "pw-1-2026-12-25-lost", title: "甲规则 · 不再满足" }], { now: at("2026-12-25T10:40"), deps }), 1);
    await outboundSettled();
    assert.deepEqual([w.of("webhook").length, w.of("sendmessage").length, (await notifyOverview(ctx, { def: null })).inbox.total], [1, 1, 2]);
    // 群机器人这一次没发到:原因记在它身上,微信照发
    await notifyAction(ctx, "settings", { quiet: { enabled: false } }, { def: null });
    const bad = fakeWechat({ webhook: [{ errcode: 93000, errmsg: "invalid webhook url" }] });
    assert.equal(await alertNotices(ctx, [{ ...item, id: "pw-1-2026-12-25-close", title: "甲规则 · 收盘满足" }], { now: at("2026-12-25T15:02"), deps: { fetch: bad.fetch, sleep: async () => undefined } }), 1);
    await outboundSettled();
    const after = await notifyOverview(ctx, { def: null, now: at("2026-12-25T15:02") });
    assert.match(after.settings.webhooks[0]!.last_error!, /93000/);
    assert.equal(after.settings.webhooks[0]!.last_ok_at, now.toISOString());
    assert.equal(bad.of("sendmessage").length, 1);
  } finally { clean(ctx); }
});

test("微信回了成功却没带消息编号:手机上收不到,不算送到;名额还回去,原因照实写;好了以后自己恢复", async () => {
  const ctx = tmpCtx();
  try {
    await bind(ctx);
    // 第一句话的回执就没送到:页面上要说得出来
    const lost = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "b", msgs: [said("在吗", "2026-12-25T09:00")] }], sendmessage: [{ ret: 0 }, { ret: 0, message_id: 0 }, { ret: 0, message_id: "" }] });
    const deps = { fetch: lost.fetch, now: clock("2026-12-25T09:00") };
    assert.deepEqual(await wechatPull(ctx, { deps }), { got: true, stop: false });
    assert.equal(lost.of("sendmessage").length, 1);
    const st = (await wechatStatus(ctx.dataRoot, at("2026-12-25T09:01")))!;
    assert.deepEqual([st.state, st.remaining, st.last_ok_at], ["active", WECHAT_ROUND, null], "没送到的不占这一轮的条数");
    assert.match(st.last_error!, /^微信收下了这一条，却没有送到你手机上。.*先别重新扫码.*再接一个飞书群、企业微信群或钉钉群。$/);
    for (const _ of [0, 1]) {
      const r = await wechatSend(ctx.dataRoot, "提醒", { deps });
      assert.deepEqual(r, { ok: false, code: "failed", error: st.last_error }, "编号是 0 或空的也不算");
    }
    // 群机器人照发:一个去处没送到不影响别的;测试也照实说没送到
    await notifyAction(ctx, "webhooks/add", { url: WECOM }, { def: null });
    const mixed = fakeWechat({ sendmessage: [{ ret: 0 }, { ret: 0 }] });
    await alertNotices(ctx, [{ id: "n-1", job: "watch", job_label: "盯盘", title: "甲", lines: ["一行"] }], { now: at("2026-12-25T10:00"), deps: { fetch: mixed.fetch, sleep: async () => undefined } });
    await outboundSettled();
    const ov = await notifyOverview(ctx, { def: null, now: at("2026-12-25T10:00") });
    assert.equal(ov.settings.webhooks[0]!.last_ok_at, at("2026-12-25T10:00").toISOString());
    assert.deepEqual([ov.settings.wechat!.last_ok_at, ov.settings.wechat!.last_error], [null, st.last_error]);
    assert.deepEqual(await notifyAction(ctx, "test", { channel: "wechat" }, { def: null, deps: { fetch: mixed.fetch }, now: at("2026-12-25T10:01") }), { channel: "微信", ok: false, error: st.last_error });
    // 微信那边好了:下一条送到,原因自己清掉
    const fine = fakeWechat();
    assert.deepEqual(await wechatSend(ctx.dataRoot, "提醒", { deps: { fetch: fine.fetch, now: clock("2026-12-25T10:05") } }), { ok: true });
    const ok = (await wechatStatus(ctx.dataRoot, at("2026-12-25T10:05")))!;
    assert.deepEqual([ok.last_ok_at, ok.last_error, ok.remaining], [at("2026-12-25T10:05").toISOString(), null, WECHAT_ROUND - 1]);
  } finally { await outboundSettled(); clean(ctx); }
});

test("先停一阵:提醒不往微信发,接入留着;在微信里说话时照实回;再打开不用重新扫码", async () => {
  const ctx = tmpCtx();
  try {
    assert.equal((await notifyAction(ctx, "wechat/update", { enabled: false }, { def: null }) as Awaited<ReturnType<typeof notifyOverview>>).settings.wechat, null, "没接微信:什么都不做");
    await active(ctx);
    const off = await notifyAction(ctx, "wechat/update", { enabled: false }, { def: null, now: at("2026-12-25T09:10") }) as Awaited<ReturnType<typeof notifyOverview>>;
    assert.deepEqual([off.settings.wechat!.enabled, off.settings.wechat!.state], [false, "active"]);
    const w = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "b2", msgs: [said("还在吗", "2026-12-25T09:20")] }] });
    const deps = { fetch: w.fetch, sleep: async () => undefined };
    const item = (id: string) => ({ id, job: "watch", job_label: "盯盘", title: "甲", lines: ["一行"] });
    assert.equal(await alertNotices(ctx, [item("off-1")], { now: at("2026-12-25T09:15"), deps }), 1, "收件箱照放");
    await outboundSettled();
    assert.equal(w.of("sendmessage").length, 0);
    assert.deepEqual(await wechatPull(ctx, { deps: { fetch: w.fetch, now: clock("2026-12-25T09:20") } }), { got: true, stop: false });
    assert.equal(textOf(w.of("sendmessage")[0]!), "微信这一路在设置里停着，提醒先不发过来。要接着收，去「设置 → 通知」把它打开。");
    await assert.rejects(notifyAction(ctx, "wechat/update", { enabled: "yes" }, { def: null }), /enabled/);
    const on = await notifyAction(ctx, "wechat/update", { enabled: true }, { def: null, now: at("2026-12-25T09:30") }) as Awaited<ReturnType<typeof notifyOverview>>;
    assert.deepEqual([on.settings.wechat!.enabled, on.settings.wechat!.state], [true, "active"]);
    await alertNotices(ctx, [item("on-1")], { now: at("2026-12-25T09:31"), deps });
    await outboundSettled();
    assert.equal(w.of("sendmessage").length, 2);
  } finally { await outboundSettled(); clean(ctx); }
});

/** 等到成立为止(最多两秒) */
async function until(what: string, ok: () => Promise<boolean> | boolean) { for (let i = 0; i < 400; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail(what); }

test("网页停住了(手机上切去微信扫码、扫完关了页面):后台替它把这张码问到底;网页还在问就不插手;要填数字、过期的留给网页", async () => {
  const quick = { quietMs: 30, gapMs: 5 };
  // 一直没人来问:后台接上
  const ctx = tmpCtx();
  try {
    const w = fakeWechat({ get_qrcode_status: [{ status: "wait" }, { status: "scaned" }, { status: "confirmed", bot_token: TOKEN, ilink_bot_id: "bot-1", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME }] });
    await wechatStart(ctx.dataRoot, { fetch: w.fetch, follow: quick });
    await until("后台接上了", async () => (await wechatBinding(ctx.dataRoot))?.token === TOKEN);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch }), { status: "bound" }, "网页回来一问就是接上了");
    const n = w.of("get_qrcode_status").length;
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual([n, w.of("get_qrcode_status").length], [3, 3], "接上以后不再问");
  } finally { clean(ctx); }
  // 网页一直在问:后台不插手
  const busy = tmpCtx();
  try {
    const w = fakeWechat();
    await wechatStart(busy.dataRoot, { fetch: w.fetch, follow: { quietMs: 200, gapMs: 5 } });
    for (let i = 0; i < 10; i++) { await wechatPoll(busy.dataRoot, undefined, { fetch: w.fetch }); await new Promise((r) => setTimeout(r, 10)); }
    assert.equal(w.of("get_qrcode_status").length, 10);
  } finally { clean(busy); }
  // 网页的一问在微信那边挂了很久才回:那也是在问,后台不并排再问一次
  const long = tmpCtx();
  const gate = held();
  try {
    let n = 0;
    const slow = (async (url: string | URL) => { if (!String(url).includes("get_qrcode_status")) return fakeWechat().fetch(url); n++; await gate.p; return new Response(JSON.stringify({ status: "wait" })); }) as typeof fetch;
    await wechatStart(long.dataRoot, { fetch: slow, follow: quick });
    const page = wechatPoll(long.dataRoot, undefined, { fetch: slow });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(n, 1);
    gate.open();
    assert.deepEqual(await page, { status: "wait" });
  } finally { gate.open(); clean(long); }
  // 数字填对了、还要回微信里点一下:这时网页又停住了,后台接着跟到底
  const pin = tmpCtx();
  try {
    const w = fakeWechat({ get_qrcode_status: [{ status: "need_verifycode" }, { status: "scaned" }, { status: "scaned" },
      { status: "confirmed", bot_token: TOKEN, ilink_bot_id: "bot-1", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME }] });
    const deps = { fetch: w.fetch, follow: quick };
    await wechatStart(pin.dataRoot, deps);
    await until("后台问到要填数字就停", () => w.of("get_qrcode_status").length === 1);
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(await wechatPoll(pin.dataRoot, "1234", deps), { status: "scanned" });
    await until("填对以后接上了", async () => (await wechatBinding(pin.dataRoot))?.token === TOKEN);
  } finally { clean(pin); }
  // 要人动手的结果:后台问到就停,不收走;网页回来自己问到
  for (const [reply, want] of [[{ status: "need_verifycode" }, { status: "need_code", wrong: false }], [{ status: "expired" }, { status: "expired", blocked: false }], [{ status: "binded_redirect" }, { status: "taken" }]] as const) {
    const c = tmpCtx();
    try {
      const w = fakeWechat({ get_qrcode_status: [reply, reply] });
      await wechatStart(c.dataRoot, { fetch: w.fetch, follow: quick });
      await until(`${reply.status}:后台问到了`, () => w.of("get_qrcode_status").length === 1);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(w.of("get_qrcode_status").length, 1, `${reply.status}:问到就停`);
      assert.deepEqual(await wechatPoll(c.dataRoot, undefined, { fetch: w.fetch }), want);
    } finally { clean(c); }
  }
});

test("网页和后台同时问到接上了:凭据只存一次,不把已经收到的第一句话冲掉", async () => {
  const ctx = tmpCtx();
  const gate = held();
  try {
    const yes = { status: "confirmed", bot_token: TOKEN, ilink_bot_id: "bot-1", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME };
    await wechatStart(ctx.dataRoot, { fetch: fakeWechat().fetch, now: clock("2026-12-25T09:00") });
    const asked = held();
    const slow = (async () => { asked.open(); await gate.p; return new Response(JSON.stringify(yes)); }) as unknown as typeof fetch;
    const late = wechatPoll(ctx.dataRoot, undefined, { fetch: slow, now: clock("2026-12-25T09:01") });
    await asked.p;
    // 另一个先问到(别的进程、后台),接着就收到了第一句话
    const first = fakeWechat({ get_qrcode_status: [yes], getupdates: [{ ret: 0, get_updates_buf: "buf-1", msgs: [said("在吗", "2026-12-25T09:01")] }] });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, "1234", { fetch: first.fetch, now: clock("2026-12-25T09:01") }), { status: "bound" });
    await wechatPull(ctx, { deps: { fetch: first.fetch, now: clock("2026-12-25T09:01") } });
    gate.open();
    assert.deepEqual(await late, { status: "bound" });
    const st = (await wechatStatus(ctx.dataRoot, at("2026-12-25T09:02")))!;
    assert.deepEqual([st.state, st.remaining], ["active", WECHAT_ROUND - 1]);
  } finally { gate.open(); clean(ctx); }
});

test("后台取消息:接上了就挂着取,说话就续上;断开后不再取", async () => {
  const ctx = tmpCtx();
  try {
    await bind(ctx);
    let step = 0;
    const w = fakeWechat();
    const slow = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/getupdates")) {
        await new Promise((r) => setTimeout(r, 5));
        step++;
        if (step === 2) return new Response(JSON.stringify({ ret: 0, get_updates_buf: "buf-9", msgs: [said("hi", "2026-12-25T09:30")] }));
        return new Response(JSON.stringify({ ret: 0, msgs: [] }));
      }
      return w.fetch(url, init);
    }) as typeof fetch;
    const stop = startWechatInbox(ctx, { deps: { fetch: slow, now: clock("2026-12-25T09:30") }, checkMs: 10, idleGapMs: 1 });
    try {
      for (let i = 0; i < 200 && w.of("sendmessage").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(w.of("sendmessage").length, 1, "收到话:回执");
      assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-25T09:30")))!.state, "active");
      await notifyAction(ctx, "wechat/remove", {}, { def: null });
      await new Promise((r) => setTimeout(r, 60));
      const quiet = step;
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(step, quiet, "断开后不再取");
    } finally { stop(); }
  } finally { clean(ctx); }
});

/** 要等放行才回的一次:用来摆出「两件事撞在一起」 */
function held() { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }
const refused = (code: string, words: RegExp) => (e: unknown) => e instanceof ServiceError && e.code === code && words.test(e.message);

test("要码:同时到的几次只向微信要一张;十分钟里换得太勤先不给,过了再给", async () => {
  const ctx = tmpCtx();
  try {
    const w = fakeWechat();
    const t0 = at("2026-12-25T09:00").getTime();
    const start = (after: number) => wechatStart(ctx.dataRoot, { fetch: w.fetch, now: () => new Date(t0 + after) });
    const three = await Promise.all([start(0), start(0), start(0)]);
    assert.equal(w.of("get_bot_qrcode").length, 1);
    assert.equal(new Set(three.map((x) => x.qr)).size, 1);
    // 码过期、放下以后马上再要,才会向微信要新的(没过期的一分钟内都是同一张)
    const gone = (after: number) => wechatPoll(ctx.dataRoot, undefined, { fetch: fakeWechat({ get_qrcode_status: [{ status: "expired" }] }).fetch, now: () => new Date(t0 + after) });
    for (let i = 1; i < 12; i++) { assert.deepEqual(await gone(i * 10_000), { status: "expired", blocked: false }); await start(i * 10_000); }
    assert.equal(w.of("get_bot_qrcode").length, 12);
    await gone(129_000);
    await assert.rejects(start(130_000), refused("rate_limited", /换码换得太勤了/));
    assert.equal(w.of("get_bot_qrcode").length, 12, "没给的那次不去打扰微信");
    await start(11 * 60_000);
    assert.equal(w.of("get_bot_qrcode").length, 13);
  } finally { clean(ctx); }
});

test("问扫了没有:页面开了几个也只替他问一次;填的数字还在核对时,换一个数字先请他等等", async () => {
  const ctx = tmpCtx();
  const gate = held();
  try {
    await wechatStart(ctx.dataRoot, { fetch: fakeWechat().fetch });
    const urls: string[] = [];
    const slow = (async (url: string | URL) => {
      urls.push(String(url));
      await gate.p;
      return new Response(JSON.stringify({ status: String(url).includes("verify_code=") ? "need_verifycode" : "wait" }));
    }) as typeof fetch;
    const poll = (code?: string) => wechatPoll(ctx.dataRoot, code, { fetch: slow });
    const all = Promise.all([poll(), poll(), poll("1234"), poll("1234")]);
    await assert.rejects(poll("9999"), refused("rate_limited", /还在核对/));
    gate.open();
    assert.deepEqual(await all, [{ status: "wait" }, { status: "wait" }, { status: "need_code", wrong: true }, { status: "need_code", wrong: true }]);
    assert.equal(urls.length, 2);
    // 核对完了:可以换一个数字再试
    assert.deepEqual(await poll("9999"), { status: "need_code", wrong: true });
  } finally { gate.open(); clean(ctx); }
});

test("换过码以后,旧码那一问才回来:不动新码", async () => {
  for (const status of ["expired", "verify_code_blocked", "binded_redirect", "scaned_but_redirect"]) {
    const ctx = tmpCtx();
    const gate = held();
    try {
      await wechatStart(ctx.dataRoot, { fetch: fakeWechat().fetch, now: clock("2026-12-25T09:00") });
      const asked = held();
      const slow = (async () => { asked.open(); await gate.p; return new Response(JSON.stringify({ status, redirect_host: "sh.ilink.weixin.qq.com" })); }) as unknown as typeof fetch;
      const late = wechatPoll(ctx.dataRoot, undefined, { fetch: slow, now: clock("2026-12-25T09:01") });
      await asked.p;
      const next = fakeWechat({ get_bot_qrcode: [{ qrcode: "QR-2", qrcode_img_content: "https://liteapp.weixin.qq.com/q/two" }] });
      await wechatStart(ctx.dataRoot, { fetch: next.fetch, now: clock("2026-12-25T09:01") });
      gate.open();
      assert.equal((await late).status, status === "scaned_but_redirect" ? "scanned" : "wait", status);
      const again = fakeWechat();
      assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: again.fetch, now: clock("2026-12-25T09:01") }), { status: "wait" });
      assert.match(again.calls[0]!.url, /^https:\/\/ilinkai\.weixin\.qq\.com\/\S+qrcode=QR-2$/, `${status}:接着问的是新码,主机没被旧的改掉`);
    } finally { gate.open(); clean(ctx); }
  }
});

test("微信说已经接过了:这边正接着就算接上;这边没有记录的才要去微信里解除", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);
    const w = fakeWechat({ get_qrcode_status: [{ status: "binded_redirect" }, { status: "binded_redirect" }] });
    const now = clock("2026-12-25T10:00");
    await wechatStart(ctx.dataRoot, { fetch: w.fetch, now });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch, now }), { status: "bound" });
    assert.equal((await wechatStatus(ctx.dataRoot, at("2026-12-25T10:00")))!.state, "active", "原来的接入没动");
    await notifyAction(ctx, "wechat/remove", {}, { def: null });
    await wechatStart(ctx.dataRoot, { fetch: w.fetch, now });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch, now }), { status: "taken" });
  } finally { clean(ctx); }
});

test("断开着等重新扫的旧接入:没在扫码时不说成接上了", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined), { status: "bound" });
    await wechatPull(ctx, { deps: { fetch: fakeWechat({ getupdates: [{ errcode: -14 }] }).fetch } });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined), { status: "none" });
  } finally { clean(ctx); }
});

test("断开后马上重新扫码:从新的开头取消息;旧接入还在路上的结果不写到新的上面", async () => {
  const ctx = tmpCtx();
  const gate = held();
  try {
    await active(ctx);
    const asked = held();
    const slow = (async (url: string | URL) => {
      asked.open(); await gate.p;
      return new Response(JSON.stringify(String(url).endsWith("/sendmessage") ? { ret: -14 } : { ret: 0, get_updates_buf: "buf-old", msgs: [said("旧的一句", "2026-12-25T10:00")] }));
    }) as typeof fetch;
    const oldPull = wechatPull(ctx, { deps: { fetch: slow, now: clock("2026-12-25T10:00") } });
    const oldSend = wechatSend(ctx.dataRoot, "旧的一条", { deps: { fetch: slow, now: clock("2026-12-25T10:00") } });
    await asked.p;
    await new Promise((r) => setTimeout(r, 20));
    await notifyAction(ctx, "wechat/remove", {}, { def: null });
    const w = fakeWechat({ get_qrcode_status: [{ status: "confirmed", bot_token: "bot-token-2", ilink_bot_id: "bot-2", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME }] });
    await wechatStart(ctx.dataRoot, { fetch: w.fetch, now: clock("2026-12-25T10:01") });
    assert.deepEqual(await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch, now: clock("2026-12-25T10:01") }), { status: "bound" });
    gate.open();
    assert.deepEqual(await oldPull, { got: false, stop: false });
    assert.equal((await oldSend).ok, false);
    const b = (await wechatBinding(ctx.dataRoot))!;
    assert.deepEqual([b.token, b.last_in_at, b.cursor, b.sent, b.broken, b.last_error], ["bot-token-2", null, "", 0, undefined, undefined]);
    const fresh = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "new-1", msgs: [said("你好", "2026-12-25T10:02")] }] });
    assert.deepEqual(await wechatPull(ctx, { deps: { fetch: fresh.fetch, now: clock("2026-12-25T10:02") } }), { got: true, stop: false });
    const ask = fresh.of("getupdates")[0]!;
    assert.equal(ask.body!.get_updates_buf, "");
    assert.match(JSON.stringify(ask.headers), /bot-token-2/);
  } finally { gate.open(); clean(ctx); }
});

test("没有新消息就不写库", async () => {
  const ctx = tmpCtx();
  try {
    await active(ctx);
    const files = () => fs.readdirSync(ctx.dataRoot, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
      .map((f) => { const p = path.join(f.parentPath, f.name), s = fs.statSync(p); return `${p}|${s.ino}|${s.mtimeMs}`; }).sort();
    const before = files();
    await new Promise((r) => setTimeout(r, 15));
    const w = fakeWechat({ getupdates: [{ ret: 0, get_updates_buf: "buf-1", msgs: [said("在吗", "2026-12-25T09:00")] }, { ret: 0, get_updates_buf: "buf-2", msgs: [] }] });
    for (let i = 0; i < 2; i++) assert.deepEqual(await wechatPull(ctx, { deps: { fetch: w.fetch, now: clock("2026-12-25T09:05") } }), { got: false, stop: false });
    assert.deepEqual(files(), before);
  } finally { clean(ctx); }
});

test("后台取消息:微信那边断开了就停下;重新扫码接上马上又开始取", async () => {
  const ctx = tmpCtx();
  try {
    await bind(ctx);
    const tokens: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).endsWith("/getupdates")) return new Response(JSON.stringify({ ret: 0 }));
      const t = /bot-token-[A-Za-z0-9-]+/.exec(JSON.stringify(init?.headers))![0];
      tokens.push(t);
      await new Promise((r) => setTimeout(r, 3));
      return new Response(JSON.stringify(t === TOKEN ? { errcode: -14 } : { ret: 0, msgs: [] }));
    }) as typeof fetch;
    const stop = startWechatInbox(ctx, { deps: { fetch: f }, checkMs: 5, idleGapMs: 1 });
    try {
      for (let i = 0; i < 100 && (await wechatStatus(ctx.dataRoot))!.state !== "broken"; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 60));
      assert.deepEqual(tokens, [TOKEN]);
      const w = fakeWechat({ get_qrcode_status: [{ status: "confirmed", bot_token: "bot-token-again", ilink_bot_id: "bot-2", baseurl: "https://ilinkai.weixin.qq.com", ilink_user_id: ME }] });
      await wechatStart(ctx.dataRoot, { fetch: w.fetch });
      await wechatPoll(ctx.dataRoot, undefined, { fetch: w.fetch });
      for (let i = 0; i < 100 && tokens.length < 4; i++) await new Promise((r) => setTimeout(r, 5));
      assert.ok(tokens.length >= 4 && tokens.slice(1).every((t) => t === "bot-token-again"), tokens.join(","));
    } finally { stop(); }
  } finally { clean(ctx); }
});
