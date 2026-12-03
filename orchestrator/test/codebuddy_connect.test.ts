import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CodeBuddyConnects, parseResult, progressLine } from "../src/codebuddy_connect.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, killed: "" });
  (child as unknown as { kill: (s: string) => void }).kill = (signal: string) => { child.killed = signal; };
  return child;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

function service(timeoutMs?: number) {
  const runs: { args: string[]; child: ReturnType<typeof fakeChild> }[] = [];
  const connects = new CodeBuddyConnects({ repoRoot, uiOrigin: () => "http://127.0.0.1:5940", timeoutMs,
    spawn: ((_file: string, args: string[]) => { const child = fakeChild(); runs.push({ args, child }); return child; }) as never });
  return { connects, runs };
}

test("页面发起：跑 Skill 的接入程序，只认页面模式，默认不擅自安装命令行", () => {
  const { connects, runs } = service();
  const job = connects.start({ site: "anything" });
  assert.equal(job.state, "running");
  const args = runs[0]!.args;
  assert.match(args[0]!, /skills[/\\]askill[/\\]scripts[/\\]connect-workbuddy\.mjs$/);
  const flag = (name: string) => args[args.indexOf(name) + 1];
  assert.deepEqual([flag("--repo"), flag("--ui-url"), flag("--site"), flag("--launch"), flag("--install-cli")],
    [repoRoot, "http://127.0.0.1:5940", "cn", "page", "no"]);
  assert.equal(connects.start({ allowInstall: true }).id, job.id, "已有在跑的接入就不再起第二个");
  assert.equal(runs.length, 1);
});

test("进度只转中文说明，带网址的行不转；成功要求真实验证通过", async () => {
  const { connects, runs } = service();
  const { id } = connects.start({ site: "international", allowInstall: true });
  const { child, args } = runs[0]!;
  assert.equal(args[args.indexOf("--install-cli") + 1], "yes");
  child.stderr.write("请在官方浏览器页面完成账号授权，完成后将自动验证连接。\n工作台已启动，可先浏览：http://127.0.0.1:5940/watch\n");
  await tick();
  assert.equal(connects.status(id)!.message, "请在官方浏览器页面完成账号授权，完成后将自动验证连接。");
  child.stdout.write(JSON.stringify({ ok: true, verified: true, browser_saved: false }) + "\n");
  await tick();
  child.emit("close", 0);
  assert.equal(connects.status(id)!.state, "done");
  assert.equal(connects.status("other"), undefined);
});

test("失败照实转述代码和说明；取消会停掉接入程序", async () => {
  const { connects, runs } = service();
  const first = connects.start({});
  runs[0]!.child.stdout.write(JSON.stringify({ ok: false, code: "install_consent_required", detail: "需要先安装腾讯官方独立 CodeBuddy 命令行。https://x/y?once=1" }) + "\n");
  await tick();
  runs[0]!.child.emit("close", 2);
  const failed = connects.status(first.id)!;
  assert.deepEqual([failed.state, failed.code], ["failed", "install_consent_required"]);
  assert.doesNotMatch(failed.detail!, /https?:/);

  const second = connects.start({});
  assert.notEqual(second.id, first.id);
  const cancelled = connects.cancel(second.id)!;
  assert.equal(cancelled.state, "cancelled");
  assert.equal(runs[1]!.child.killed, "SIGTERM");
  runs[1]!.child.emit("close", 1);
  assert.equal(connects.status(second.id)!.state, "cancelled", "取消后的退出不改结论");
});

test("超时会停掉；进度和结果的解析只认约定格式", async () => {
  const { connects, runs } = service(5);
  const { id } = connects.start({});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(connects.status(id)!.code, "auth_timeout");
  assert.equal(runs[0]!.child.killed, "SIGTERM");
  assert.equal(progressLine("{\"ok\":false}"), "");
  assert.equal(progressLine("plain english"), "");
  assert.equal(progressLine("打开 https://a.b/c"), "");
  assert.equal(progressLine("正在实测连接…"), "正在实测连接…");
  assert.equal(parseResult("noise\n{\"ok\":true,\"verified\":false}")!.ok, false, "没真实验证不算成功");
  assert.equal(parseResult("not json"), undefined);
});
