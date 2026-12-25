// 「提醒发到哪」：一张表（站内消息、微信、群机器人）、各页上的一小句，和一步一步接上去的对话框。
// 都按渲染出来的样子查：用户在每一步看到什么、限制有没有照实写、地址和密钥是不是密码框。
import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const NOW = new Date("2026-12-25T10:00:00+08:00");

/** 后端的原话（notify_wechat.ts 的 UNDELIVERED） */
const LOST = "微信收下了这一条，却没有送到你手机上。这是微信那边的问题，短的几小时、长的几天甚至更久才好。先别重新扫码，那样往往更久；等不及就再接一个飞书群、企业微信群或钉钉群。";
const wechat = (over: Record<string, unknown> = {}) => ({
  state: "active", enabled: true, bound_at: "2026-12-24T02:00:00.000Z", until: "2026-12-25T13:30:00.000Z", remaining: 9, reason: null,
  last_ok_at: "2026-12-25T01:25:00.000Z", last_error: null, last_error_at: null, ...over,
});
const hook = (over: Record<string, unknown> = {}) => ({
  id: "h1", kind: "feishu", kind_label: "飞书", label: "", enabled: true, url: "open.feishu.cn/…6789", signed: false,
  last_ok_at: null, last_error: null, last_error_at: null, ...over,
});
const settings = (over: Record<string, unknown> = {}) => ({
  system: false, system_supported: true, quiet: { enabled: false, from: "22:00", to: "08:00" }, wechat: null, webhooks: [], ...over,
});
const OPS = { busy: false, act: async () => true, test: async () => ({ ok: true }) };

async function list(r: Renderer, s: unknown): Promise<string> {
  const { ChannelList } = await r.load(`${F}/components/notify/Channels.tsx`);
  return r.html(ChannelList, { settings: s, ops: OPS, onConnect: () => {}, now: NOW });
}
async function connect(r: Renderer, start: string, preview: unknown, back = true): Promise<string> {
  const { ConnectChannel } = await r.load(`${F}/components/notify/ConnectChannel.tsx`);
  return r.html(ConnectChannel, { start, onClose: () => {}, ...(back ? { onBack: () => {} } : {}), preview });
}
const buttons = (html: string): string[] => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((m) => textOf(m[1]!)).filter(Boolean);

test("表：什么都没接时，站内消息一行，四种去处各一行，写着怎么接和限制", async () => {
  await withRenderer(async (r) => {
    const html = await list(r, settings());
    const text = textOf(html);
    assert.match(text, /^站内消息 每条提醒都会放进「提醒」页的收件箱，不用设置。/);
    assert.match(text, /微信 还没接 手机扫一下就接上，提醒出现在微信的「微信 ClawBot」聊天里。 微信规定：24 小时内你跟它说过话才发得出来，一轮最多发 10 条，每天回它一句话就不会断。偶尔微信收下了却没送到，不能漏的提醒再接一个群。 扫码接上/);
    assert.match(text, /飞书群 还没接 发到你的一个飞书群里，没有条数限制。 要在电脑版飞书里给群加一个机器人，大约一分钟。群里的人都能看到提醒。 接上/);
    assert.match(text, /企业微信群 还没接 发到你的一个企业微信内部群里，不用每天回话。 只有自己企业的内部群能加，要在电脑版企业微信里操作。群里的人都能看到提醒。 接上/);
    assert.match(text, /钉钉群 还没接 发到你的一个钉钉群里，不用每天回话。 要在电脑版钉钉里给群加一个机器人。群里的人都能看到提醒。 接上/);
    assert.deepEqual(buttons(html), ["扫码接上", "接上", "接上", "接上"]);
    // 一屏只有一种按钮样子：这张表里没有实底的主按钮（主按钮留给页面自己）
    assert.ok(!html.includes("bg-accent"), "表里不放实底主按钮");
  });
});

test("表：微信接着时写能发到几点、还能发几条、上次发到的时间；发不了时写要用户做什么，测试按钮跟着停", async () => {
  await withRenderer(async (r) => {
    const active = await list(r, settings({ wechat: wechat() }));
    assert.match(textOf(active), /微信 微信 ClawBot 能发到今天 21:30，这一轮还能发 9 条 上次发到 09:25 发一条测试 断开/);
    assert.match(active, /aria-label="停用微信"/, "只想停一停的，有个开关，不用断开再重新扫码");
    assert.ok(!textOf(active).includes("微信 还没接"));
    assert.deepEqual(buttons(active).slice(0, 2), ["发一条测试", "断开"]);

    const paused = await list(r, settings({ wechat: wechat({ state: "paused", until: null, remaining: 0, reason: "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。", last_error: "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。", last_error_at: "2026-12-25T01:31:00.000Z" }) }));
    assert.match(textOf(paused), /微信 微信 ClawBot 微信这一轮不让再发了，去微信里回它一句就续上 发一条测试 断开/);
    assert.match(paused, /data-tone="warn">微信这一轮不让再发了/);
    assert.match(paused, /<button[^>]*disabled=""[^>]*>发一条测试<\/button>/, "发不了的时候不让点测试");
    assert.ok(!textOf(paused).includes("上次没发到"), "同一件事不说两遍");

    const waiting = await list(r, settings({ wechat: wechat({ state: "waiting", until: null, remaining: 0, last_ok_at: null }) }));
    assert.match(textOf(waiting), /还差一步：去微信里给「微信 ClawBot」发一句话 接着做 断开/);
    const broken = await list(r, settings({ wechat: wechat({ state: "broken", until: null, remaining: 0 }) }));
    assert.match(textOf(broken), /微信那边断开了，要重新扫码 重新扫码 断开/);
    // 微信收下了却没送到：照实写在这一行下面，不写成上次发到
    const lost = await list(r, settings({ wechat: wechat({ last_error: LOST, last_error_at: "2026-12-25T01:31:00.000Z" }) }));
    assert.match(textOf(lost), new RegExp(`这一轮还能发 9 条 上次没发到（09:31）：${LOST} 发一条测试 断开`));
    assert.match(lost, /data-tone="warn">上次没发到（09:31）/);
    // 自己停着的：只写停着，不催他去回话
    const off = await list(r, settings({ wechat: wechat({ enabled: false, state: "paused", until: null, remaining: 0, last_error: LOST, last_error_at: "2026-12-25T01:31:00.000Z" }) }));
    assert.match(textOf(off), /微信 微信 ClawBot 已停用，不往微信发。 发一条测试 断开/);
    assert.match(off, /role="switch" aria-checked="false" aria-label="启用微信"/);
  });
});

test("表：群机器人一行写名字、打码的地址和上次发到没有；没发到写原因；停用的写已停用", async () => {
  await withRenderer(async (r) => {
    const html = await list(r, settings({ webhooks: [
      hook({ last_ok_at: "2026-12-25T01:25:00.000Z", signed: true }),
      hook({ id: "h2", kind: "wecom", kind_label: "企业微信", label: "自己的群", url: "qyapi.weixin.qq.com/…abcd", last_error: "机器人已被移出群", last_error_at: "2026-12-25T01:31:00.000Z" }),
      hook({ id: "h3", enabled: false, url: "open.feishu.cn/…0000" }),
    ] }));
    const text = textOf(html);
    assert.match(text, /飞书群 open\.feishu\.cn\/…6789 带签名 上次发到 09:25 /);
    assert.match(text, /自己的群 qyapi\.weixin\.qq\.com\/…abcd 上次没发到（09:31）：机器人已被移出群/);
    assert.match(html, /data-tone="warn">上次没发到（09:31）：机器人已被移出群/);
    assert.match(text, /飞书群 open\.feishu\.cn\/…0000 已停用，不往这里发。/);
    // 每个都能停用、测试、删除
    assert.equal(html.split('role="switch"').length - 1, 3);
    assert.equal(text.split("发一条测试").length - 1, 3);
    assert.match(html, /aria-label="删除自己的群"/);
    // 接着的两种群不再列「还没接」，留在「再接一个」里；没接的照旧列着
    assert.ok(!text.includes("飞书群 还没接") && !text.includes("企业微信群 还没接"));
    assert.match(text, /微信 还没接.*钉钉群 还没接.*再接一个： 飞书群 企业微信群$/);
    // 完整地址不在页面上
    assert.ok(!html.includes("/open-apis/bot/"));
  });
});

test("表：升级前接好的钉钉群照样列着、能停用能测试；没发到时把钉钉的原话翻成怎么办", async () => {
  await withRenderer(async (r) => {
    const ding = { id: "d1", kind: "dingtalk", kind_label: "钉钉", url: "oapi.dingtalk.com/…cdef", signed: true };
    const html = await list(r, settings({ webhooks: [hook({ ...ding, label: "投研群", last_ok_at: "2026-12-25T01:25:00.000Z" })] }));
    assert.match(textOf(html), /投研群 oapi\.dingtalk\.com\/…cdef 带签名 上次发到 09:25 /);
    assert.match(html, /aria-label="停用投研群"/);
    assert.ok(!textOf(html).includes("钉钉群 还没接"));
    const bad = textOf(await list(r, settings({ webhooks: [hook({ ...ding, signed: false, last_error: "平台返回错误 310000:sign not match", last_error_at: "2026-12-25T01:31:00.000Z" })] })));
    assert.match(bad, /钉钉群 oapi\.dingtalk\.com\/…cdef 上次没发到（09:31）：钉钉说签名不对：机器人选了「加签」，SEC 开头的密钥没填或者填错了。/);
  });
});

test("各页上的一小句：没接、接着、要回话三种样子；没读到设置时不画", async () => {
  await withRenderer(async (r) => {
    const { ChannelChip, ChannelHint } = await r.load(`${F}/components/notify/Channels.tsx`);
    const none = r.html(ChannelChip, { preview: settings() });
    assert.match(none, /data-state="none"/);
    assert.equal(textOf(none), "发到微信 / 飞书");
    const ok = r.html(ChannelChip, { preview: settings({ wechat: wechat({ until: "2099-01-01T00:00:00.000Z" }), webhooks: [hook()] }) });
    assert.match(ok, /data-state="ok"/);
    assert.equal(textOf(ok), "同时发到微信、飞书群");
    const paused = r.html(ChannelChip, { preview: settings({ wechat: wechat({ state: "paused", until: null, remaining: 0, reason: "微信这一轮不让再发了。" }) }) });
    assert.match(paused, /data-state="attention"/);
    assert.equal(textOf(paused), "微信要回一句话");
    const lost = r.html(ChannelChip, { preview: settings({ wechat: wechat({ until: "2099-01-01T00:00:00.000Z", last_error: LOST }), webhooks: [hook()] }) });
    assert.match(lost, /data-state="attention"/, "没送到就不说「同时发到微信」");
    assert.equal(textOf(lost), "微信上次没发到");
    // 停着的微信不算接着：只剩它时和没接一样，有别的就只说别的
    const off = { wechat: wechat({ enabled: false, state: "paused", last_error: LOST }) };
    assert.equal(textOf(r.html(ChannelChip, { preview: settings(off) })), "发到微信 / 飞书");
    assert.equal(textOf(r.html(ChannelChip, { preview: settings({ ...off, webhooks: [hook()] }) })), "同时发到飞书群");
    // 还没读到设置：不占地方
    assert.equal(r.html(ChannelChip, {}), "");
    // 接在一句话后面的半句：只在什么都没接时出现；它自己不出对话框，只叫页面去开
    const hint = (preview?: unknown) => r.html(ChannelHint, { onOpen: () => {}, ...(preview ? { preview } : {}) });
    assert.equal(textOf(hint(settings())), "想在手机上也收到，可以 接到微信、飞书群、企业微信群或钉钉群 。");
    assert.doesNotMatch(hint(settings()), /role="dialog"/);
    assert.equal(hint(settings({ wechat: wechat({ until: "2099-01-01T00:00:00.000Z" }) })), "", "接了微信就不再说");
    assert.equal(hint(settings({ webhooks: [hook({ enabled: false })] })), "", "接过群（哪怕停用着）也不再说");
    assert.equal(hint(), "", "还没读到设置不画");
    // 点开是同一张表，就地接、就地管
    const open = textOf(r.html(ChannelChip, { preview: settings(), open: "list", onOpen: () => {} }));
    assert.match(open, /提醒发到哪 .*条件满足、定时提醒到点时，除了站内消息，再发一份到你接上的地方。关掉网页也照发，本程序要开着。 站内消息/);
    assert.match(open, /微信 还没接.*飞书群 还没接.*企业微信群 还没接.*钉钉群 还没接/);
  });
});

test("接微信：第一步扫码，第二步在微信里说一句话；每一步只做一件事", async () => {
  await withRenderer(async (r) => {
    const scan = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "https://example.test/q/abc", poll: { status: "wait" } });
    assert.match(scan, /<svg[^>]*data-qr=""/, "码画出来了");
    assert.match(textOf(scan), /接到微信 1 \/ 2 用手机微信扫码 打开手机微信，扫一扫这个码。 扫完在手机上点「连接」。一个微信只能接一个智能体：已经接了 Kimi、WorkBuddy 这类的，再接这里会把它顶掉。/);
    assert.deepEqual(buttons(scan), [], "扫码这一屏不用点任何按钮（关闭除外）");
    assert.ok(!scan.includes("example.test/q/abc"), "码的内容只画成图，不写成字");

    // 码还没取到：占着位置转圈，不闪
    const loading = await connect(r, "wechat", { step: { at: "wechat-scan" }, poll: { status: "wait" } });
    assert.match(loading, /aria-label="正在取二维码"/);

    const scanned = textOf(await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "scanned" } }));
    assert.match(scanned, /扫到了。在手机上点「连接」。/);

    // 微信里显示数字：出一个数字框和一个主按钮
    const code = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "need_code", wrong: false } });
    assert.match(textOf(code), /微信里显示了一串数字，填在下面。/);
    assert.doesNotMatch(textOf(code), /一个微信只能接一个智能体/, "扫过以后不再摆着扫之前要知道的事");
    assert.match(code, /aria-label="微信里显示的数字"[^>]*inputMode="numeric"|inputMode="numeric"[^>]*aria-label="微信里显示的数字"/i);
    assert.deepEqual(buttons(code), ["确认"]);
    assert.match(textOf(await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "need_code", wrong: true } })), /数字不对，再看一眼微信里显示的。/);

    // 微信说已经接过了、这边没有记录：说清楚怎么解除，给两条出路
    const taken = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "taken" } });
    assert.match(textOf(taken), /微信说已经接过了，这边却没有记录。 在微信里打开「我 → 设置 → 插件 → 微信 ClawBot」，点解除绑定，再回来扫一次。也可以改接飞书群、企业微信群或钉钉群。/);
    assert.deepEqual(buttons(taken), ["换一种方式", "重新扫码"]);
    assert.ok(!taken.includes("data-qr"), "这时候不再摆着码");

    // 自动换了几张还没人扫：停下来，码变淡，点了才再换（页面开着忘了关，不会没完没了地要码）
    const stale = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "wait" }, stopped: "expired" });
    assert.match(textOf(stale), /这张码过期了。要接着扫，换一张新的。/);
    assert.match(stale, /class="nc-qr"[^>]*data-dim="true"/);
    assert.deepEqual(buttons(stale), ["换一张新码"]);
    // 连着几次没问到（断网、服务在重启）也停下，等人点了再试
    const lost = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "wait" }, stopped: "failed" });
    assert.match(textOf(lost), /没问到扫码结果，先停在这里。/);
    assert.deepEqual(buttons(lost), ["换一种方式", "再试一次"]);
    const none = await connect(r, "wechat", { step: { at: "wechat-scan" }, poll: { status: "wait" }, stopped: "failed" });
    assert.match(textOf(none), /没取到二维码。/);
    assert.doesNotMatch(textOf(none), /扫完在手机上点/, "没有码就不提扫完怎么做");
    assert.doesNotMatch(none, /nc-qr/, "没有码就不摆一个空框，也不再转圈");

    const talk = await connect(r, "wechat", { step: { at: "wechat-talk" } });
    assert.match(textOf(talk), /接到微信 2 \/ 2 在微信里跟它说一句话 打开微信，聊天列表里多了一个「微信 ClawBot」。给它发任意一句话，比如「在吗」。 微信规定对方先开口，它才能给你发消息。你一说话，这里就自动接上。 等你发第一句话…/);
    assert.deepEqual(buttons(talk), []);

    const done = await connect(r, "wechat", { step: { at: "done", kind: "wechat" }, settings: settings({ wechat: wechat({ until: "2099-01-01T00:00:00.000Z" }) }) });
    assert.match(textOf(done), /接上了 .*都会同时发到微信的「微信 ClawBot」。 微信规定：24 小时内你跟它说过话才发得出来，一轮最多发 10 条，每天回它一句话就不会断。偶尔微信收下了却没送到，不能漏的提醒再接一个群。 现在能发到.*这一轮还能发 9 条。/);
    assert.deepEqual(buttons(done), ["发一条测试", "完成"]);

    // 收到了他的话、回他的那一句却没送到：不说「接上了」，照实说，出路是再接一个群
    const unsent = await connect(r, "wechat", { step: { at: "done", kind: "wechat" }, settings: settings({ wechat: wechat({ last_ok_at: null, last_error: LOST }) }) });
    assert.match(textOf(unsent), new RegExp(`接到微信 你的话收到了，回你的那一句却没有发到。 ${LOST} 发一条测试 再接一个群$`));
    assert.doesNotMatch(textOf(unsent), /接上了/);
    assert.deepEqual(buttons(unsent), ["发一条测试", "再接一个群"]);
    // 设置页里几种去处就摆在下面，不用「再接一个群」；原因没带句号的补上
    const plain = await connect(r, "wechat", { step: { at: "done", kind: "wechat" }, settings: settings({ wechat: wechat({ last_error: "这会儿连不上微信" }) }) }, false);
    assert.match(textOf(plain), /刚才那一条没有发到。 这会儿连不上微信。/);
    assert.deepEqual(buttons(plain), ["发一条测试", "知道了"]);
  });
});

test("在手机上接微信：码在自己手里没法扫，写清楚截图再从相册选；微信里打开的先试长按识别", async () => {
  await withRenderer(async (r) => {
    const phone = { mobile: true, inWechat: false };
    const scan = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "wait" }, env: phone });
    assert.match(textOf(scan), /1 \/ 2 用微信扫这张码 1 截一张屏，或者长按上面的码存到相册。 2 打开微信「扫一扫」，点「相册」，选这张图。 3 点「连接」，再给「微信 ClawBot」发一句话。它回你，就是接上了。 微信里要是显示一串数字，回到这里填上。一个微信只能接一个智能体：.*会把它顶掉。/);
    assert.ok(!textOf(scan).includes("打开手机微信，扫一扫这个码"));
    const inside = textOf(await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "wait" }, env: { mobile: true, inWechat: true } }));
    assert.match(inside, /1 长按上面的码，点「识别图中的二维码」。没有这一项，就截一张屏，用「扫一扫」里的「相册」选它。 2 点「连接」/);
    // 扫到了、要填数字、停下来等人点：只留那一句，不再摆着怎么扫
    for (const more of [{ poll: { status: "scanned" } }, { poll: { status: "need_code", wrong: false } }, { poll: { status: "wait" }, stopped: "expired" }]) {
      const html = await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", env: phone, ...more });
      assert.doesNotMatch(html, /nc-guide/);
      assert.match(html, /class="nc-status"/);
      // 填数字时键盘占半屏、码也用不着了：不摆着；别的时候码还在
      assert.equal(html.includes("data-qr"), more.poll.status !== "need_code");
    }
  });
});

test("等对方说第一句话：头两分钟看得勤，之后慢慢放慢", async () => {
  await withRenderer(async (r) => {
    const { talkGap } = await r.load(`${F}/components/notify/ConnectChannel.tsx`);
    assert.deepEqual([0, 119_000, 120_000, 599_000, 600_000, 3_600_000].map(talkGap), [2_500, 2_500, 10_000, 10_000, 30_000, 30_000]);
  });
});

test("接飞书群 / 企业微信群：照着三步建机器人 → 贴地址 → 当场发测试问收到没有", async () => {
  await withRenderer(async (r) => {
    const guide = await connect(r, "feishu", { step: { at: "hook-guide", kind: "feishu" } });
    const g = textOf(guide);
    assert.match(g, /接到飞书群 1 \/ 3 在电脑上给群加一个机器人 1 用电脑版飞书，打开要收提醒的群。.* 2 点群右上角的「…」→ 设置 → 群机器人 → 添加机器人 → 自定义机器人。 3 起个名字，点「添加」，把出现的 Webhook 地址复制下来。/);
    assert.match(g, /别只选「自定义关键词」，提醒会被挡掉。/);
    assert.deepEqual(buttons(guide), ["换一种方式", "地址复制好了"]);
    // 从设置页进来（那张表就在页面上）时不用「换一种方式」
    assert.deepEqual(buttons(await connect(r, "feishu", { step: { at: "hook-guide", kind: "feishu" } }, false)), ["地址复制好了"]);

    const wecom = textOf(await connect(r, "wecom", { step: { at: "hook-guide", kind: "wecom" } }));
    assert.match(wecom, /接到企业微信群 1 \/ 3 .*用电脑版企业微信，打开一个内部群.*右键这个群 → 管理聊天信息 → 消息推送 → 添加.*地址本身就能往群里发消息，别发给别人。/);

    const paste = await connect(r, "feishu", { step: { at: "hook-paste", kind: "feishu" } });
    assert.match(textOf(paste), /接到飞书群 2 \/ 3 把地址贴进来 飞书的地址以 https:\/\/open\.feishu\.cn 开头，企业微信的以 https:\/\/qyapi\.weixin\.qq\.com 开头，钉钉的以 https:\/\/oapi\.dingtalk\.com 开头。 开了签名校验？把密钥也填上 上一步 接上并发一条测试/);
    // 地址用密码框：不在屏幕上露出来，浏览器也不记
    const field = paste.match(/<input[^>]*aria-label="机器人的 Webhook 地址"[^>]*>/)?.[0] ?? "";
    assert.match(field, /type="password"/);
    assert.match(field, /autoComplete="off"/i);
    // 企业微信没有签名：不出那一行
    assert.ok(!textOf(await connect(r, "wecom", { step: { at: "hook-paste", kind: "wecom" } })).includes("签名校验"));

    const sent = await connect(r, "feishu", { step: { at: "hook-check", kind: "feishu", id: "h1", sent: { ok: true } } });
    assert.match(textOf(sent), /接到飞书群 3 \/ 3 看看群里收到没有 测试消息发出去了。去群里看一眼：有没有一条「测试消息」？ 没收到 收到了/);
    const missed = await connect(r, "feishu", { step: { at: "hook-check", kind: "feishu", id: "h1", sent: { ok: true }, missed: true } });
    // 平台收下了却没看到：不是签名、关键词的事，只说可能看错了群
    assert.match(textOf(missed), /飞书那边说收到了，群里却没有。 这个地址可能是另一个群的机器人：回飞书看看这个机器人加在哪个群里。 消息有时晚几秒才到，再看一眼。 先这样 删掉重新贴/);
    assert.ok(!textOf(missed).includes("自定义关键词") && !textOf(missed).includes("签名校验"));
    // 平台回的错误码认得出来：只说这一条该怎么办，原话放在下面小字里
    const known = textOf(await connect(r, "feishu", { step: { at: "hook-check", kind: "feishu", id: "h1", sent: { ok: false, error: "平台返回错误 19001:param invalid: incoming webhook access token invalid" } } }));
    assert.match(known, /测试消息没发出去。 飞书说这个地址无效：可能没复制全，或者这个机器人已经被删掉了。回飞书重新复制一次地址。 平台的原话：平台返回错误 19001:param invalid: incoming webhook access token invalid 先这样 删掉重新贴/);
    assert.ok(!known.includes("自定义关键词"), "认出原因了就不再罗列别的可能");
    // 认不出来：照原话，再列常见原因
    const failed = await connect(r, "wecom", { step: { at: "hook-check", kind: "wecom", id: "h1", sent: { ok: false, error: "连接超时" } } });
    assert.match(textOf(failed), /测试消息没发出去：连接超时 .*企业微信每个机器人一分钟最多发 20 条/);
    assert.ok(!textOf(failed).includes("自定义关键词"), "飞书才有的原因不说给企业微信");

    const done = await connect(r, "feishu", { step: { at: "done", kind: "feishu" } });
    assert.match(textOf(done), /接上了 .*都会同时发到这个飞书群。 群里的人都能看到提醒。想停掉，在「设置 → 通知」里删掉这个机器人。 完成/);
    assert.deepEqual(buttons(done), ["完成"]);
  });
});

test("接钉钉群：引导选「加签」，贴地址那一屏直接摆着密钥那一格；没发出去时说钉钉自己的原因", async () => {
  await withRenderer(async (r) => {
    const guide = textOf(await connect(r, "dingtalk", { step: { at: "hook-guide", kind: "dingtalk" } }));
    assert.match(guide, /接到钉钉群 1 \/ 3 在电脑上给群加一个机器人 1 用电脑版钉钉，打开要收提醒的群。 2 点群右上角的「群设置」→ 机器人 → 添加机器人 → 自定义。 3 起个名字，安全设置选「加签」，点「完成」。 4 把出现的 Webhook 地址复制下来。.*SEC 开头的密钥/);
    assert.match(guide, /钉钉一定要选一种安全设置，选「加签」最省事；别只选「自定义关键词」，提醒会被挡掉。/);

    const paste = await connect(r, "dingtalk", { step: { at: "hook-paste", kind: "dingtalk" } });
    assert.match(textOf(paste), /接到钉钉群 2 \/ 3 把地址和密钥贴进来/);
    // 地址和密钥都用密码框：不在屏幕上露出来，浏览器也不记
    for (const name of ["机器人的 Webhook 地址", "加签密钥（SEC 开头）"]) {
      const field = paste.match(new RegExp(`<input[^>]*aria-label="${name}"[^>]*>`))?.[0] ?? "";
      assert.match(field, /type="password"/, name);
      assert.match(field, /autoComplete="off"/i, name);
    }
    assert.ok(!textOf(paste).includes("开了签名校验"), "不用先点一下才出密钥那一格");

    const known = textOf(await connect(r, "dingtalk", { step: { at: "hook-check", kind: "dingtalk", id: "h1", sent: { ok: false, error: "平台返回错误 310000:keywords not in content" } } }));
    assert.match(known, /测试消息没发出去。 钉钉说关键词对不上：.*把安全设置改成「加签」，再把 SEC 开头的密钥填上。 平台的原话：平台返回错误 310000:keywords not in content/);
    const failed = textOf(await connect(r, "dingtalk", { step: { at: "hook-check", kind: "dingtalk", id: "h1", sent: { ok: false, error: "连接超时" } } }));
    assert.match(failed, /测试消息没发出去：连接超时 机器人的安全设置没选「加签」，或者 SEC 开头的密钥没填、填错了。 .*钉钉每个机器人一分钟最多发 20 条/);
    const missed = textOf(await connect(r, "dingtalk", { step: { at: "hook-check", kind: "dingtalk", id: "h1", sent: { ok: true }, missed: true } }));
    assert.match(missed, /钉钉那边说收到了，群里却没有。 这个地址可能是另一个群的机器人：回钉钉看看/);
    assert.match(textOf(await connect(r, "dingtalk", { step: { at: "done", kind: "dingtalk" } })), /都会同时发到这个钉钉群。 群里的人都能看到提醒。/);
  });
});

test("每一屏最多一个实底主按钮；按钮上没有箭头", async () => {
  await withRenderer(async (r) => {
    const screens = [
      await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "wait" } }),
      await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "need_code", wrong: false } }),
      await connect(r, "wechat", { step: { at: "wechat-scan" }, qr: "x", poll: { status: "taken" } }),
      await connect(r, "wechat", { step: { at: "wechat-talk" } }),
      await connect(r, "wechat", { step: { at: "done", kind: "wechat" } }),
      await connect(r, "feishu", { step: { at: "hook-guide", kind: "feishu" } }),
      await connect(r, "feishu", { step: { at: "hook-paste", kind: "feishu" } }),
      await connect(r, "dingtalk", { step: { at: "hook-paste", kind: "dingtalk" } }),
      await connect(r, "feishu", { step: { at: "hook-check", kind: "feishu", id: "h", sent: { ok: true } } }),
      await connect(r, "feishu", { step: { at: "hook-check", kind: "feishu", id: "h", sent: { ok: false, error: "x" } } }),
      await connect(r, "feishu", { step: { at: "done", kind: "feishu" } }),
    ];
    for (const [i, html] of screens.entries()) {
      const primary = [...html.matchAll(/<button\b[^>]*class="[^"]*\bbg-accent\b[^"]*"/g)].length;
      assert.ok(primary <= 1, `第 ${i + 1} 屏有 ${primary} 个实底主按钮`);
      for (const b of buttons(html)) assert.doesNotMatch(b, /[→↗›»]|->/, `第 ${i + 1} 屏的按钮「${b}」带了箭头`);
    }
  });
});
