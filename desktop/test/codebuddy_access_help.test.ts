import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const FILE = "/src/verticals/finance/components/ui/CodeBuddyAccessHelp.tsx";

test("WorkBuddy 桌面版已登录但内置命令行没有授权：提示给出三条走得通的路，不再让人原地重试", async () => {
  await withRenderer(async (r) => {
    const { CodeBuddyHelp, CodeBuddyStandaloneHelp, needsStandaloneCodeBuddy, agentBadge } = await r.load(FILE);
    const desktopOnly = { status: "not_authenticated", cli_kind: "bundled", login_scope: "desktop_only" };
    assert.equal(needsStandaloneCodeBuddy(desktopOnly), true);
    assert.equal(agentBadge(desktopOnly), "未授权");
    for (const html of [r.html(CodeBuddyHelp, { status: desktopOnly }), r.html(CodeBuddyStandaloneHelp, { status: desktopOnly })]) {
      const text = textOf(html);
      assert.match(text, /WorkBuddy 桌面版已登录，但内置命令行对外没有授权/);
      assert.match(text, /在 WorkBuddy 里说「启动短线王」/);
      assert.match(text, /一键授权接入/);
      assert.match(text, /官方授权页/);
      assert.match(text, /官方独立 CodeBuddy 命令行/);
      assert.match(text, /在终端运行 codebuddy 登录/);
      assert.match(text, /WorkBuddy 卡片填它的位置/);
      assert.match(text, /改用模型 API/);
      assert.match(text, /不读也不存登录文件/);
      assert.equal((html.match(/<li/g) ?? []).length, 3, "三条路");
      assert.doesNotMatch(text, /[!！]/, "不用感叹号");
      assert.doesNotMatch(text, /再点一次|打开 WorkBuddy 完成登录|打开应用完成登录/, "不再指回桌面版登录");
    }
  });
});

test("真实测试被拒且用的是桌面版内置命令行：同样换路；独立命令行与其他状态保持原提示", async () => {
  await withRenderer(async (r) => {
    const { CodeBuddyHelp, CodeBuddyStandaloneHelp, needsStandaloneCodeBuddy, agentBadge } = await r.load(FILE);
    const bundledReady = { status: "ready", cli_kind: "bundled" };
    assert.equal(needsStandaloneCodeBuddy(bundledReady), false, "检测通过时不提前下结论");
    assert.equal(needsStandaloneCodeBuddy(bundledReady, true), true, "测试返回未授权且是内置命令行");
    const rejected = textOf(r.html(CodeBuddyStandaloneHelp, { status: bundledReady }));
    assert.match(rejected, /WorkBuddy 内置命令行没有拿到授权/);
    assert.match(rejected, /启动短线王/);
    assert.doesNotMatch(rejected, /桌面版已登录/, "没有检测到桌面版登录就不这么说");

    const standalone = { status: "not_authenticated", cli_kind: "standalone" };
    assert.equal(needsStandaloneCodeBuddy(standalone, true), false);
    assert.equal(needsStandaloneCodeBuddy(undefined, true), false);
    assert.equal(agentBadge(standalone), "未登录");
    const text = textOf(r.html(CodeBuddyHelp, { status: standalone }));
    assert.match(text, /独立 CLI 用户请运行 codebuddy 登录/);
    assert.doesNotMatch(text, /启动短线王/);

    assert.match(textOf(r.html(CodeBuddyHelp, { status: { status: "not_installed" } })), /尚未检测到 WorkBuddy 或 CodeBuddy Code/);
    assert.match(textOf(r.html(CodeBuddyHelp, { status: { status: "probe_failed" } })), /无法建立受限连接/);
    assert.match(textOf(r.html(CodeBuddyHelp, { status: undefined })), /正在检测本机 CodeBuddy 状态/);
    assert.deepEqual([agentBadge({ status: "ready" }), agentBadge({ status: "not_installed" }), agentBadge({ status: "probe_failed" }), agentBadge(undefined), agentBadge(undefined, true)],
      ["已检测", "未安装", "检测失败", "检测中", "检测失败"]);
  });
});
