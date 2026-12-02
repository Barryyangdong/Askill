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

    assert.match(authorizeFailureText({ code: "auth_timeout" }), /超时/);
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
