import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { textOf, withRenderer } from "./helpers/render.ts";

test("设置：六个分区、顶上三盏状态灯、没接 AI 的三步起步、手机与远程按访问方式说话、隐私开关", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/components/SettingsPanels.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const inRouter = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, {}, el));

    assert.deepEqual(m.SETTINGS_TABS.map((x: [string, string]) => x[1]), ["AI 大脑", "数据与更新", "手机与远程", "隐私与备份", "通知", "关于"]);
    assert.equal(m.settingsTabOf(new URLSearchParams("setup=workbuddy&section=data")), "ai", "WorkBuddy 授权回跳一律进 AI 大脑");
    assert.equal(m.settingsTabOf(new URLSearchParams("section=remote")), "remote");
    assert.equal(m.settingsTabOf(new URLSearchParams("section=nope")), "ai");
    assert.equal(m.isLocalHost("127.0.0.1"), true);
    assert.equal(m.isLocalHost("askill.localhost"), true);
    assert.equal(m.isLocalHost("abc.trycloudflare.com"), false);

    const status = textOf(inRouter(createElement(m.SettingsStatus, { lights: [
      { label: "AI 大脑", value: "未接入", tone: "off", to: "/settings" },
      { label: "本机服务", value: "已连接 · 2.2.0", tone: "ok" },
      { label: "访问方式", value: "本机", tone: "off" },
    ] })));
    assert.equal(status, "AI 大脑 未接入 本机服务 已连接 · 2.2.0 访问方式 本机");

    const starter = textOf(inRouter(createElement(m.AiStarter)));
    for (const t of ["先连接 AI", "选大脑", "测试并保存", "回到复盘用", "开始连接"]) assert.ok(starter.includes(t), t);
    assert.match(starter, /没通过不会覆盖原来的设置/);

    const local = textOf(inRouter(createElement(m.RemoteSettings, { local: true, host: "127.0.0.1:5940" })));
    assert.match(local, /从本机地址（127\.0\.0\.1:5940）打开/);
    assert.match(local, /给我手机访问链接/);
    assert.match(local, /--rotate-access/);
    const remote = textOf(inRouter(createElement(m.RemoteSettings, { local: false, host: "abc.trycloudflare.com" })));
    assert.match(remote, /从远程地址（abc\.trycloudflare\.com）打开/);

    const off = inRouter(createElement(m.PrivacySettings, { privacyOn: false, onTogglePrivacy: () => {} }));
    assert.match(off, /role="switch" aria-checked="false"/);
    const offText = textOf(off);
    assert.match(offText, /成交、持仓、成本、盈亏和交易日志只留在这台电脑，AI 读不到/);
    assert.match(offText, /localStorage/);
    assert.match(inRouter(createElement(m.PrivacySettings, { privacyOn: true, onTogglePrivacy: () => {} })), /aria-checked="true"/);
  });
});
