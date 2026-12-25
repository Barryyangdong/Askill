import { navPageOf } from "../src/verticals/finance/lib/nav.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { CHANNELS, channelBrief, channelOf, formatInboxTime, hookErrorHint, jobStatusLabel, lastSent, untilText, webhookKindOf, wechatLine, type NotifyWebhook, type WechatStatus } from "../src/verticals/finance/lib/notify.ts";

const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");

test("任务状态文案:运行中优先,没跑过与今天不运行分开", () => {
  assert.deepEqual(jobStatusLabel({ status: "ok", running: true }), { text: "运行中", tone: "muted" });
  assert.deepEqual(jobStatusLabel({ status: "ok", running: false }), { text: "已运行", tone: "ok" });
  assert.deepEqual(jobStatusLabel({ status: "failed", running: false }), { text: "失败", tone: "bad" });
  assert.deepEqual(jobStatusLabel({ status: "blocked", running: false }), { text: "等待中", tone: "warn" });
  assert.deepEqual(jobStatusLabel({ status: "skipped", running: false }), { text: "今天不运行", tone: "muted" });
  assert.deepEqual(jobStatusLabel({ status: null, running: false }), { text: "还没运行过", tone: "muted" });
});

test("收件箱时间:当天只显示时分,跨天带日期,坏时间不显示", () => {
  // 按北京时间（UTC+8）
  const now = new Date("2026-10-08T18:00:00+08:00");
  assert.equal(formatInboxTime("2026-10-08T15:41:00+08:00", now), "15:41");
  assert.equal(formatInboxTime("2026-10-07T15:41:00+08:00", now), "10-07 15:41");
  assert.equal(formatInboxTime("not-a-date", now), "");
});

test("提醒能接到四种去处：微信、飞书群、企业微信群、钉钉群；限制写在明处，群机器人有照着点的步骤", () => {
  assert.deepEqual(CHANNELS.map((c) => c.kind), ["wechat", "feishu", "wecom", "dingtalk"]);
  assert.deepEqual(CHANNELS.map((c) => c.label), ["微信", "飞书群", "企业微信群", "钉钉群"]);
  for (const c of CHANNELS) {
    assert.ok(c.pitch.length > 10 && c.limit.length > 10, c.kind);
    assert.equal(c.steps.length >= 3, c.kind !== "wechat", `${c.kind} 的步骤`);
  }
  // 微信的两条规定、有时收下了却没送到，都不藏着
  assert.match(channelOf("wechat").limit, /24 小时/);
  assert.match(channelOf("wechat").limit, /10 条/);
  assert.match(channelOf("wechat").limit, /收下了却没送到/);
  // 群里的人都能看到提醒：三种群都写了
  for (const kind of ["feishu", "wecom", "dingtalk"] as const) assert.match(channelOf(kind).limit, /群里的人都能看到/);
  // 企业微信没有签名这回事；钉钉的叫「加签」，密钥以 SEC 开头
  assert.equal(channelOf("wecom").signLabel, null);
  assert.equal(channelOf("feishu").signLabel, "签名校验密钥");
  assert.equal(channelOf("dingtalk").signLabel, "加签密钥（SEC 开头）");
  assert.match(channelOf("dingtalk").steps.join(""), /安全设置选「加签」/);
});

test("贴进来的地址自动认是哪一家；别家的、不完整的、不是 https 的不认", () => {
  assert.equal(webhookKindOf(" https://open.feishu.cn/open-apis/bot/v2/hook/0a1b2c3d-4e5f-6789-abcd-ef0123456789 "), "feishu");
  assert.equal(webhookKindOf("https://open.larksuite.com/open-apis/bot/v2/hook/0a1b2c3d-4e5f"), "feishu");
  assert.equal(webhookKindOf("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=0a1b2c3d-4e5f-6789"), "wecom");
  assert.equal(webhookKindOf("https://oapi.dingtalk.com/robot/send?access_token=0a1b2c3d4e5f6789"), "dingtalk");
  for (const bad of ["", "随便写的", "https://oapi.dingtalk.com/robot/send", "http://oapi.dingtalk.com/robot/send?access_token=0a1b2c3d4e5f6789", "http://open.feishu.cn/open-apis/bot/v2/hook/0a1b2c3d",
    "https://open.feishu.cn/open-apis/bot/v2/hook/", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send", "https://open.feishu.cn.evil.example/open-apis/bot/v2/hook/0a1b2c3d"]) {
    assert.equal(webhookKindOf(bad), null, bad);
  }
});

const NOW = new Date("2026-12-25T10:00:00+08:00");
const wechat = (over: Partial<WechatStatus>): WechatStatus => ({
  state: "active", enabled: true, bound_at: "2026-12-24T02:00:00.000Z", until: "2026-12-25T13:30:00.000Z", remaining: 9, reason: null,
  last_ok_at: null, last_error: null, last_error_at: null, ...over,
});
const hook = (over: Partial<NotifyWebhook> = {}): NotifyWebhook => ({
  id: "h1", kind: "feishu", kind_label: "飞书", label: "", enabled: true, url: "open.feishu.cn/…6789", signed: false,
  last_ok_at: null, last_error: null, last_error_at: null, ...over,
});

test("微信这一行：能发时写到几点、还能发几条；发不了时写要用户做什么", () => {
  assert.equal(untilText("2026-12-25T13:30:00.000Z", NOW), "今天 21:30");
  assert.equal(untilText("2026-12-26T01:05:00.000Z", NOW), "明天 09:05");
  assert.equal(untilText("2026-12-27T01:05:00.000Z", NOW), "12-27 09:05");
  assert.equal(untilText("坏的", NOW), "");
  assert.deepEqual(wechatLine(wechat({}), NOW), { text: "能发到今天 21:30，这一轮还能发 9 条", attention: false });
  assert.deepEqual(wechatLine(wechat({ state: "waiting", until: null, remaining: 0 }), NOW), { text: "还差一步：去微信里给「微信 ClawBot」发一句话", attention: true });
  assert.deepEqual(wechatLine(wechat({ state: "paused", until: null, remaining: 0, reason: "超过 24 小时没在微信里跟它说话，微信不让发了。去微信里回它一句话就续上。" }), NOW),
    { text: "超过 24 小时没回话，去微信里回它一句就续上", attention: true });
  assert.deepEqual(wechatLine(wechat({ state: "paused", until: null, remaining: 0, reason: "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。" }), NOW),
    { text: "微信这一轮不让再发了，去微信里回它一句就续上", attention: true });
  assert.deepEqual(wechatLine(wechat({ state: "broken", until: null, remaining: 0 }), NOW), { text: "微信那边断开了，要重新扫码", attention: true });
  // 自己停着的：不管微信那边是什么状态，都只写停着，不催他做什么
  for (const state of ["active", "paused", "waiting", "broken"] as const) assert.deepEqual(wechatLine(wechat({ state, enabled: false }), NOW), { text: "已停用，不往微信发。", attention: false });
});

test("每个去处上次发到没有：发到了写时间，没发到写原因；还没发过不写", () => {
  assert.equal(lastSent({ last_ok_at: null, last_error: null, last_error_at: null }, NOW), null);
  assert.deepEqual(lastSent({ last_ok_at: "2026-12-25T01:25:00.000Z", last_error: null, last_error_at: null }, NOW), { text: "上次发到 09:25", failed: false });
  assert.deepEqual(lastSent({ last_ok_at: "2026-12-24T01:25:00.000Z", last_error: "机器人已被移出群", last_error_at: "2026-12-25T01:31:00.000Z" }, NOW),
    { text: "上次没发到（09:31）：机器人已被移出群", failed: true });
});

test("群机器人平台拒收：常见的错误码换成一句能照着做的话，不认识的不乱猜", () => {
  // 飞书、企业微信真实回过来的样子（后端包成「平台返回错误 码:原话」）
  assert.match(hookErrorHint("feishu", "平台返回错误 19001:param invalid: incoming webhook access token invalid")!, /^飞书说这个地址无效/);
  assert.match(hookErrorHint("feishu", "平台返回错误 19021:sign match fail or timestamp is not within one hour from current time")!, /签名不对/);
  assert.match(hookErrorHint("feishu", "平台返回错误 19024:Key Words Not Found")!, /自定义关键词/);
  assert.match(hookErrorHint("feishu", "平台返回错误 19022:Ip Not Allowed")!, /IP 白名单/);
  assert.match(hookErrorHint("wecom", "平台返回错误 93000:invalid webhook url, hint: [1700000000_1_abc]")!, /^企业微信说这个地址无效/);
  assert.match(hookErrorHint("wecom", "平台返回错误 45009:api freq out of limit")!, /一分钟最多 20 条/);
  // 钉钉的签名、关键词、白名单都是 310000，靠原话分；英文、中文两种原话都认
  assert.match(hookErrorHint("dingtalk", "平台返回错误 310000:sign not match, more: [<地址>")!, /^钉钉说签名不对.*SEC 开头/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 310000:错误描述:机器人发送签名过期;解决方案:签名生成时间和发送时间请保持在 timestampms 以内")!, /^钉钉说签名不对.*时间准不准/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 310000:keywords not in content, more: [<地址>")!, /关键词对不上.*改成「加签」/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 310000:错误描述:关键词不匹配;解决方案:请联系群管理员查看此机器人的关键词")!, /关键词对不上/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 310000:ip 1.2.3.4 not in whitelist, more: [<地址>")!, /不在允许的 IP 里/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 300001:token is not exist")!, /^钉钉说这个地址无效/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 300005:token is not exist")!, /^钉钉说这个地址无效/);
  assert.match(hookErrorHint("dingtalk", "平台返回错误 410100:发送速度太快而限流")!, /一分钟最多 20 条/);
  // 码变了但原话还在，也认得
  assert.match(hookErrorHint("feishu", "sign match fail")!, /签名不对/);
  // 不认识的、别家的码、数字只是碰巧包含：不猜
  for (const [kind, raw] of [["feishu", "平台返回错误 99999:something new"], ["feishu", "连接超时"], ["wecom", "平台返回错误 19001:x"], ["feishu", "平台返回错误 119001:x"], ["feishu", ""],
    ["dingtalk", "平台返回错误 310000:something new"], ["dingtalk", "平台返回错误 93000:x"], ["dingtalk", "连接超时"]] as const) {
    assert.equal(hookErrorHint(kind, raw), null, raw);
  }
  // 设置里那一行、各页上那一小句都用翻好的话
  assert.match(lastSent({ kind: "feishu", last_ok_at: null, last_error: "平台返回错误 19021:sign match fail", last_error_at: "2026-12-25T01:31:00.000Z" }, NOW)!.text, /^上次没发到（09:31）：飞书说签名不对/);
  assert.match(channelBrief({ wechat: null, webhooks: [hook({ last_error: "平台返回错误 19021:sign match fail", last_error_at: "2026-12-25T01:31:00.000Z" })] }, NOW).detail, /^飞书说签名不对/);
});

test("各页上那一小句：没接时说能发到哪，接着时说发到哪，发不出去时说要做什么", () => {
  const none = channelBrief({ wechat: null, webhooks: [] }, NOW);
  assert.equal(none.state, "none");
  assert.equal(none.text, "发到微信 / 飞书");
  assert.match(none.detail, /只在这台电脑上看得到.*微信、飞书、企业微信或钉钉.*本程序开着就会发/);
  // 停用着的群机器人不算接着
  assert.equal(channelBrief({ wechat: null, webhooks: [hook({ enabled: false })] }, NOW).state, "none");
  assert.deepEqual(channelBrief({ wechat: wechat({}), webhooks: [] }, NOW), { state: "ok", text: "同时发到微信", detail: "微信能发到今天 21:30，这一轮还能发 9 条。" });
  assert.equal(channelBrief({ wechat: wechat({}), webhooks: [hook(), hook({ id: "h2", kind: "wecom", kind_label: "企业微信" }), hook({ id: "h3" }), hook({ id: "h4", kind: "dingtalk", kind_label: "钉钉" })] }, NOW).text, "同时发到微信、飞书群、企业微信群、钉钉群");
  assert.deepEqual(channelBrief({ wechat: null, webhooks: [hook()] }, NOW), { state: "ok", text: "同时发到飞书群", detail: "" });
  // 微信要用户做点什么：这一句变成提醒色的那一种
  assert.equal(channelBrief({ wechat: wechat({ state: "paused", reason: "微信这一轮不让再发了。" }), webhooks: [hook()] }, NOW).text, "微信要回一句话");
  assert.equal(channelBrief({ wechat: wechat({ state: "waiting" }), webhooks: [] }, NOW).text, "微信还差一步");
  assert.equal(channelBrief({ wechat: wechat({ state: "broken" }), webhooks: [] }, NOW).text, "微信要重新扫码");
  for (const state of ["paused", "waiting", "broken"] as const) assert.equal(channelBrief({ wechat: wechat({ state }), webhooks: [] }, NOW).state, "attention");
  // 微信收下了却没送到：不说「同时发到微信」；自己停着的微信不算接着
  assert.deepEqual(channelBrief({ wechat: wechat({ last_error: "微信收下了这一条，却没有送到你手机上。", last_error_at: "2026-12-25T01:31:00.000Z" }), webhooks: [hook()] }, NOW),
    { state: "attention", text: "微信上次没发到", detail: "微信收下了这一条，却没有送到你手机上。" });
  assert.equal(channelBrief({ wechat: wechat({ enabled: false, state: "broken" }), webhooks: [] }, NOW).state, "none");
  assert.deepEqual(channelBrief({ wechat: wechat({ enabled: false }), webhooks: [hook()] }, NOW), { state: "ok", text: "同时发到飞书群", detail: "" });
  assert.deepEqual(channelBrief({ wechat: null, webhooks: [hook({ last_error: "签名不对", last_error_at: "2026-12-25T01:31:00.000Z" })] }, NOW),
    { state: "attention", text: "飞书群上次没发到", detail: "签名不对" });
});

test("前端调用:读走 GET,写走 POST JSON,测试只带渠道 id", async () => {
  const prev = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body as string | undefined });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.notify();
    await backend.notifyAction("inbox/read", { all: true });
    await backend.notifyTest("system");
    await backend.notifyWechatStart();
    await backend.notifyWechatPoll();
    await backend.notifyWechatPoll("123456");
    await backend.notifyAddWebhook({ url: "https://open.feishu.cn/open-apis/bot/v2/hook/0a1b2c3d", secret: "s3cret" });
  } finally { globalThis.fetch = prev; }
  assert.deepEqual(calls.map((c) => [c.url, c.method]), [["/api/notify", "GET"], ["/api/notify/inbox/read", "POST"], ["/api/notify/test", "POST"],
    ["/api/notify/wechat/start", "POST"], ["/api/notify/wechat/poll", "POST"], ["/api/notify/wechat/poll", "POST"], ["/api/notify/webhooks/add", "POST"]]);
  assert.deepEqual(JSON.parse(calls[1]!.body!), { all: true });
  assert.deepEqual(JSON.parse(calls[2]!.body!), { channel: "system" });
  // 扫码时页面只带手机上显示的数字；码由后端保管，请求里不带
  assert.deepEqual(JSON.parse(calls[4]!.body!), {});
  assert.deepEqual(JSON.parse(calls[5]!.body!), { code: "123456" });
  // 加群机器人只贴地址（是哪一家由后端认），不带类型
  assert.deepEqual(JSON.parse(calls[6]!.body!), { url: "https://open.feishu.cn/open-apis/bot/v2/hook/0a1b2c3d", secret: "s3cret" });
});

test("提醒读取把取消信号传入 fetch，取消原因保持可辨认", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = (async (_input, init) => {
    assert.equal(init?.signal, controller.signal);
    return new Promise<Response>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
    });
  }) as typeof fetch;
  try {
    const pending = backend.notify(controller.signal);
    controller.abort(new Error("消息读取超时，请重试。"));
    await assert.rejects(pending, /消息读取超时/);
  } finally { globalThis.fetch = original; }
});

test("提醒页:地址、密钥和微信的码不进本地存储,说明只在程序运行时生效,不给买卖建议", () => {
  const page = read("pages/Inbox.tsx");
  // 绝不能出现：机器人地址、签名密钥、微信扫码的内容写进浏览器存储（地址和密钥用密码框的那条在 notify_channels.test.ts 里按渲染结果查）
  for (const file of ["pages/Inbox.tsx", "components/notify/ConnectChannel.tsx", "components/notify/Channels.tsx", "components/notify/useChannels.ts", "lib/notify.ts"]) {
    assert.doesNotMatch(read(file), /localStorage|storageSet|sessionStorage|indexedDB/, file);
  }
  assert.match(page, /电脑关机或程序没开时不会运行/);
  assert.match(page, /只列事实，不给买卖建议/);
  assert.match(page, /publishNotify\(result\)/, "收件箱写完把最新总览放进查询缓存，侧栏未读数跟上");
  const layout = read("components/layout/Layout.tsx");
  assert.equal(navPageOf("/inbox"), null);
  const reminder = layout.match(/<Link to="\/inbox"[\s\S]*?<\/Link>/)?.[0] ?? "";
  assert.match(reminder, /aria-label=.*unread.*条未读/);
  assert.match(reminder, /unread>0.*status-dot/);
});

test("操作失败的原因不被随后的自动重读冲掉（第四轮审计 C7）", () => {
  const src = read("pages/Inbox.tsx");
  const load = src.slice(src.indexOf("const load = useCallback"), src.indexOf("  }, []);", src.indexOf("const load = useCallback")));
  assert.match(load, /setLoadError\(""\)/);
  assert.doesNotMatch(load, /setActError/, "重读只管读取失败，不碰操作失败");
  assert.match(src, /const error = actError \|\| loadError;/);
});
