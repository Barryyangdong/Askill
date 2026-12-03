import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const LIB = "/src/verticals/finance/lib/workbuddyAuthorize.ts";
const UI = "/src/verticals/finance/components/ui/WorkBuddyAuthorize.tsx";

test("一键授权接入：起一次接入后轮询到有结论；中途取消会通知服务停掉", async () => {
  await withRenderer(async (r) => {
    const { runWorkBuddyAuthorization, authorizeFailureText } = await r.load(LIB);
    const calls: unknown[] = [];
    const states = ["running", "running", "done"];
    const call = async (body: { action: string; allow_install?: boolean }) => {
      calls.push(body);
      return { id: "j1", state: states.shift(), message: "请在官方浏览器页面完成账号授权" };
    };
    const seen: string[] = [];
    const job = await runWorkBuddyAuthorization(call, { signal: new AbortController().signal, intervalMs: 1, onUpdate: (j: { state: string }) => seen.push(j.state) });
    assert.equal(job.state, "done");
    assert.deepEqual(seen, ["running", "running", "done"]);
    assert.deepEqual(calls[0], { action: "start" }, "不点「安装并继续」就不带安装许可");
    assert.deepEqual(calls[1], { action: "status", id: "j1" });

    const aborting = new AbortController();
    const log: unknown[] = [];
    const pending = runWorkBuddyAuthorization(async (body: { action: string }) => { log.push(body); return { id: "j2", state: "running", message: "" }; },
      { signal: aborting.signal, intervalMs: 50, allowInstall: true, onUpdate: () => aborting.abort() });
    await assert.rejects(pending);
    assert.deepEqual(log, [{ action: "start", allow_install: true }, { action: "cancel", id: "j2" }]);

    assert.match(authorizeFailureText({ code: "auth_timeout" }), /扫码时间已过/);
    assert.equal(authorizeFailureText({ code: "agent_not_authenticated", detail: "选定的 CLI 仍未通过真实模型验证" }), "选定的 CLI 仍未通过真实模型验证");
    assert.match(authorizeFailureText({}), /原配置保持不变/);
  });
});

test("设置页的入口：给出按钮，说清授权在官方页面扫码完成、本页不经手账号与登录文件", async () => {
  await withRenderer(async (r) => {
    const { WorkBuddyAuthorize } = await r.load(UI);
    const idle = r.html(WorkBuddyAuthorize, { onConnected: () => {} });
    assert.match(textOf(idle), /一键授权接入/);
    assert.match(textOf(idle), /腾讯官方 CodeBuddy 打开/);
    assert.match(textOf(idle), /微信扫码/);
    assert.match(textOf(idle), /不经手账号、授权链接和登录文件/);
    assert.match(idle, /data-workbuddy-authorize="idle"/);
    const auto = r.html(WorkBuddyAuthorize, { autoStart: true, onConnected: () => {} });
    assert.match(auto, /data-workbuddy-authorize="running"/, "弹窗里点 WorkBuddy 后直接进入授权");
    assert.match(textOf(auto), /取消/);
  });
});

test("等扫码时显示倒计时；到点说正在结束；超时后给出原因和「重新授权」", async () => {
  await withRenderer(async (r) => {
    const { WorkBuddyAuthorizePanel } = await r.load(UI);
    const { formatCountdown, nextAuthDeadline, authorizeFailureText } = await r.load(LIB);
    const noop = () => {};
    const handlers = { onStart: noop, onInstall: noop, onSkipInstall: noop, onCancel: noop };
    const waiting = textOf(r.html(WorkBuddyAuthorizePanel, { ...handlers, phase: "running", message: "请在官方浏览器页面完成账号授权，完成后将自动验证连接。", remainingMs: 272_000 }));
    assert.match(waiting, /请在 4:32 内扫码确认/);
    assert.match(waiting, /取消/);
    const before = textOf(r.html(WorkBuddyAuthorizePanel, { ...handlers, phase: "running", message: "正在检测本机 WorkBuddy / CodeBuddy 命令行…", remainingMs: null }));
    assert.doesNotMatch(before, /扫码确认，超时/, "还没到扫码这一步不倒数");
    assert.match(textOf(r.html(WorkBuddyAuthorizePanel, { ...handlers, phase: "running", message: "", remainingMs: 0 })), /扫码时间已到，正在结束这次授权/);

    const expired = r.html(WorkBuddyAuthorizePanel, { ...handlers, phase: "failed", message: authorizeFailureText({ code: "auth_timeout", detail: "等待官方授权超时，请重新开始授权。" }) });
    assert.match(textOf(expired), /扫码时间已过：官方授权页只等 5 分钟/);
    assert.match(textOf(expired), /重新授权/);
    assert.match(expired, /role="alert"/);

    assert.equal(formatCountdown(300_000), "5:00");
    assert.equal(formatCountdown(59_001), "1:00");
    assert.equal(formatCountdown(9_000), "0:09");
    assert.equal(formatCountdown(-5), "0:00");

    // 截止时刻按收到的那一刻换算；轮询的小抖动不让倒计时来回跳；离开扫码这一步就收掉
    const at = 1_000_000;
    const first = nextAuthDeadline(null, { state: "running", stage: "authorize", authRemainingMs: 300_000 }, at);
    assert.equal(first, at + 300_000);
    assert.equal(nextAuthDeadline(first, { state: "running", stage: "authorize", authRemainingMs: 298_200 }, at + 1_500), first);
    assert.equal(nextAuthDeadline(first, { state: "running", stage: "authorize", authRemainingMs: 300_000 }, at + 60_000), at + 360_000, "重新发起的授权从头计时");
    assert.equal(nextAuthDeadline(first, { state: "running" }, at + 2_000), null);
    assert.equal(nextAuthDeadline(first, { state: "failed", stage: "authorize", authRemainingMs: 1 }, at), null);
  });
});

test("安装说明讲清来源：先官方源，连不上改国内镜像并与官方核对", async () => {
  await withRenderer(async (r) => {
    const { WorkBuddyAuthorizePanel } = await r.load(UI);
    const noop = () => {};
    const text = textOf(r.html(WorkBuddyAuthorizePanel, { phase: "install", message: "", onStart: noop, onInstall: noop, onSkipInstall: noop, onCancel: noop }));
    assert.match(text, /先从 npm 官方源下载，连不上时改用国内镜像 npmmirror 并与官方源核对校验值/);
    assert.match(text, /安装并继续授权/);
  });
});

test("发起请求还在路上就取消：拿到编号后立刻叫停，不留下在跑的官方授权", async () => {
  await withRenderer(async (r) => {
    const { runWorkBuddyAuthorization } = await r.load(LIB);
    const ctl = new AbortController();
    const log: unknown[] = [];
    const pending = runWorkBuddyAuthorization(async (body: { action: string }) => {
      log.push(body);
      if (body.action === "start") ctl.abort();
      return { id: "j3", state: "running", message: "" };
    }, { signal: ctl.signal, onUpdate: () => {} });
    await assert.rejects(pending);
    assert.deepEqual(log, [{ action: "start" }, { action: "cancel", id: "j3" }]);
  });
});
