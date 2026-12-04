// 东财、腾讯先后候补：资金流面板写明实际用的源、候补里各源的情况和今天几点换过源；「数据与口径」抽屉列出每块数据此刻用的源和各源成败；
// 分时、日 K 图下写明没用上的源为什么没用；资金流数据源默认「自动」。断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const DIR = "/src/verticals/finance/shortline";
const DAY = "2026-12-04";
const blk = <T,>(data: T | null, reason: string | null = null) => ({ data, reason, as_of: `${DAY}T03:00:00.000Z`, stale: false });
const flowRow = (code: string, name: string, net: number) => ({ code, name, level: 2, pct: net > 0 ? 2.1 : -1.3, net_yuan: net, in_yuan: null, out_yuan: null, amount_yuan: 1e10, covered: 20, members: 22 });

function view(flow: Record<string, unknown>) {
  return {
    date: DAY, clock: "11:00:00", phase: "morning", trading_day: true, quote_day: DAY, session: true, poll_ms: 15000, updating: false,
    universe: { date: DAY, built_at: null, counts: null, building: false, stale: false, reason: null, rule: null, source: null },
    themes: null, ladder: null, dragon: null, vane: null, gate: null, auction: null, source: "腾讯",
    flow: blk({
      source: "eastmoney", source_label: "东财（按题材汇总）", basis: "东财逐只主力净额按题材名单加总", date: DAY,
      net_in: [flowRow("gn1", "人形机器人", 3.2e9)], net_out: [flowRow("gn3", "白酒", -8e8)], amount: [], total: 2, series: null, series_reason: "这一轮没有逐分钟序列",
      sources: [{ id: "auto", label: "自动（腾讯 → 东财）", basis: "" }, { id: "tencent", label: "腾讯板块", basis: "腾讯口径" }, { id: "eastmoney", label: "东财（按题材汇总）", basis: "东财口径" }, { id: "sina", label: "新浪板块（对照）", basis: "新浪口径" }],
      requested: "auto", route: "东财数据页转发",
      tried: [{ source: "tencent", label: "腾讯", state: "failed", reason: "HTTP 502" }, { source: "em_push2", label: "东财 push2", state: "cooling", reason: "HTTP 502" }, { source: "em_relay", label: "东财数据页转发", state: "used", reason: null }],
      switches: [{ at: "10:42", from: "tencent", to: "eastmoney" }],
      coverage: "东财数据页转发 10:59 取到 5663 只的主力净额",
      ...flow,
    }),
  };
}

async function flowPanel(r: Renderer, v: unknown, mode: "live" | "replay" = "live") {
  const wd = await r.load(`${DIR}/watch/WatchData.tsx`);
  const mod = await r.load(`${DIR}/watch/FlowPanel.tsx`);
  const { MemoryRouter } = await r.load("react-router-dom");
  const data = { ...wd.EMPTY_WATCH, mode, themes: { view: v, error: null } };
  const Wrap = (p: { children?: ReactNode }) => createElement(wd.WatchDataProvider, { value: data }, p.children);
  const Comp = () => createElement(MemoryRouter, null, createElement(Wrap, null, createElement(mod.FlowPanel, { themes: { view: v, error: null } })));
  return textOf(r.html(Comp, {}));
}

test("资金流数据源：没选过默认「自动」；选过的沿用；认不出的当自动", async () => {
  await withRenderer(async (r) => {
  const { parseFlowSource } = await r.load(`${DIR}/watch/themesData.ts`);
  assert.equal(parseFlowSource(null), "auto");
  assert.equal(parseFlowSource("auto"), "auto");
  assert.equal(parseFlowSource("tencent"), "tencent");
  assert.equal(parseFlowSource("eastmoney"), "eastmoney");
  assert.equal(parseFlowSource("sina"), "sina");
  assert.equal(parseFlowSource("xx"), "auto");
  });
});

test("资金流面板：自动时写明实际用了东财哪条路、腾讯为什么没用、几点换的源、本机汇总的覆盖", async () => {
  await withRenderer(async (r) => {
    const t = await flowPanel(r, view({}));
    assert.match(t, /自动 · 东财（按题材汇总）（东财数据页转发） · 2026-12-04 · 2 个题材/);
    assert.match(t, /腾讯 不可用（HTTP 502），东财 push2 冷却中（HTTP 502），东财数据页转发 已用/);
    assert.match(t, /今天换过源：10:42 腾讯→东财/);
    assert.match(t, /取到 5663 只的主力净额/);
    assert.match(t, /自动（腾讯 → 东财）/, "下拉里有自动");
    // 旧后端不给 tried / switches：不画这一行，也不报错
    const old = await flowPanel(r, view({ tried: undefined, switches: undefined, coverage: undefined, route: undefined, source: "tencent", source_label: "腾讯" }));
    assert.doesNotMatch(old, /不可用|换过源/);
  });
});

test("triedText：只有一个源且用上了时不写；fallbackNote：都正常时不写，有失败写原因和改用的源", async () => {
  await withRenderer(async (r) => {
    const { triedText } = await r.load(`${DIR}/watch/FlowPanel.tsx`);
    const { fallbackNote } = await r.load(`${DIR}/watch/ChartPanels.tsx`);
    assert.equal(triedText({ tried: [{ source: "tencent", label: "腾讯", state: "used", reason: null }], switches: [] }), null);
    assert.equal(fallbackNote([{ source: "tencent", label: "腾讯", state: "used", reason: null }, { source: "em_push2", label: "东财 push2", state: "skipped", reason: null }]), null);
    assert.equal(fallbackNote([{ source: "local", label: "本机", state: "failed", reason: "成分股攒的分钟点不到 30 个" }, { source: "tencent", label: "腾讯", state: "used", reason: null }]),
      "本机不可用（成分股攒的分钟点不到 30 个），已用腾讯");
    assert.equal(fallbackNote(undefined), null);
  });
});

test("「数据与口径」抽屉：列出每块数据此刻用的源，失败的源排前面并写原因；回看过去的日子不画这一块", async () => {
  await withRenderer(async (r) => {
    const { WatchDataDrawer } = await r.load(`${DIR}/WatchDataDrawer.tsx`);
    const noop = () => {};
    const sources = {
      rows: [{ block: "题材资金流", source: "东财（按题材汇总）（东财数据页转发），自动候补", basis: "东财口径", note: "今天换过源：10:42 腾讯→东财" }],
      status: [
        { source: "tencent", source_label: "腾讯", iface: "quotes", iface_label: "报价", ok: true, at: `${DAY}T03:00:00.000Z`, reason: null, cool_until: null, fallback_to: null, text: "腾讯 报价：正常（11:00）" },
        { source: "em_push2", source_label: "东财 push2", iface: "stock_flow", iface_label: "逐只主力净额", ok: false, at: `${DAY}T03:00:00.000Z`, reason: "HTTP 502", cool_until: `${DAY}T03:05:00.000Z`, fallback_to: "东财数据页转发", text: "东财 push2 逐只主力净额：不可用（HTTP 502），已用东财数据页转发；冷却到 11:05" },
      ],
    };
    const t = textOf(r.html(WatchDataDrawer, { open: true, onClose: noop, v: null, intraday: { state: "loading" }, sources }));
    assert.match(t, /数据来源/);
    assert.match(t, /题材资金流 东财（按题材汇总）（东财数据页转发），自动候补 东财口径；今天换过源：10:42 腾讯→东财/);
    assert.ok(t.indexOf("东财 push2 逐只主力净额：不可用（HTTP 502），已用东财数据页转发") < t.indexOf("腾讯 报价：正常"), "失败的在前");
    const past = textOf(r.html(WatchDataDrawer, { open: true, onClose: noop, v: null, intraday: { state: "loading" } }));
    assert.doesNotMatch(past, /数据来源/);
    const oldBackend = textOf(r.html(WatchDataDrawer, { open: true, onClose: noop, v: null, intraday: { state: "loading" }, sources: {} }));
    assert.match(oldBackend, /旧版本后端没有这一项/);
  });
});
