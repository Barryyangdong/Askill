import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const path = "/src/verticals/finance/tactics/ModeOverview.tsx";
const noop = () => {};
const mine = {
  id: "mine", name: "我的轮动", version: 1,
  versions: [{ spec: { max_holdings: 3, default_tier: 6, tiers: [], take_order: "round_robin" } }],
  refs: [{ enabled: true, state: "ok" }, { enabled: false, state: "disabled" }],
  running: false, last_run: null, book: null, problems: [],
};
const demo = { ...mine, id: "system", name: "冰点首板", example: { key: "ice_relay" } };
const props = {
  modes: [demo, mine], selected: mine.id, onSelect: noop, onNew: noop, onFilter: noop,
  intraday: null, max: 2,
};

test("来源筛选保留分时账户和个人新建入口，只有个人模式占用名额", async () => {
  await withRenderer(async r => {
    const { ModeSwitcher } = await r.load(path);
    const all = textOf(r.html(ModeSwitcher, props));
    assert.match(all, /全部 3 系统 2 我的 1 系统模式 示例只读 冰点首板 .*望月分时 .*我的模式 可编辑 新建模式 我的轮动/);
    assert.match(all, /2 条战法 · 可用 1 · 最多持有 3 只 未回测 未记账/);
    const system = textOf(r.html(ModeSwitcher, { ...props, filter: "system", selected: demo.id }));
    assert.match(system, /冰点首板 .*望月分时/);
    assert.doesNotMatch(system, /我的模式|新建模式|我的轮动/);
    const personal = textOf(r.html(ModeSwitcher, { ...props, filter: "mine" }));
    assert.match(personal, /新建模式 我的轮动/);
    assert.doesNotMatch(personal, /冰点首板|望月分时/);
    const empty = textOf(r.html(ModeSwitcher, { ...props, filter: "mine", modes: [demo], selected: null }));
    assert.match(empty, /我的 0 我的模式 可编辑 新建模式/);
    const full = r.html(ModeSwitcher, { ...props, max: 1 });
    assert.match(full, /<button[^>]+disabled=""[^>]+title="最多 1 个个人模式"/);
    assert.match(textOf(full), /个人模式已满/);
  });
});

test("长列表可直接定位，编辑期间锁定筛选、快速切换、模式卡和新建", async () => {
  await withRenderer(async r => {
    const { ModeSwitcher } = await r.load(path);
    const many = {
      ...props, max: 10, selected: "m6", filter: "mine",
      modes: Array.from({ length: 7 }, (_, i) => ({ ...mine, id: "m" + i, name: "模式" + i })),
    };
    const html = r.html(ModeSwitcher, many);
    assert.match(html, /aria-label="快速切换模式"/);
    assert.match(html, /<option value="m6" selected="">我的 · 模式6/);
    for (const draft of ["edit", "new"]) {
      const locked = r.html(ModeSwitcher, { ...many, draft });
      for (const [tag] of locked.matchAll(/<(?:button|select)\b[^>]*>/g)) assert.match(tag, /disabled=""/);
      if (draft === "edit") assert.match(locked, /aria-pressed="true" title="模式6"/);
      else {
        assert.match(textOf(locked), /正在新建模式/);
        assert.doesNotMatch(locked, /aria-pressed="true" title="模式6"/);
      }
    }
  });
});

test("卡片只画本模式对应版本的真实曲线，隐私模式隐藏个人和示例曲线", async () => {
  await withRenderer(async r => {
    const { ModeSwitcher } = await r.load(path);
    const curve = /aria-label="回测资金曲线"/;
    const run = { mode_version: 1, mode_id: mine.id, run_id: "r1", status: "done",
      capital: { total_return_pct: 8, max_drawdown_pct: 5 }, stats: { n: 2 } };
    const record = { ...run, report: { curve: [{ equity: 110 }, { equity: 120 }] } };
    const personal = { ...mine, last_run: run, book: { enabled: false } };
    const current = { ...props, modes: [personal], record };
    const html = r.html(ModeSwitcher, current);
    assert.match(html, curve);
    assert.match(textOf(html), /回测 \+8\.00% 回撤 -5\.00% 已暂停记账/);
    for (const mismatch of [{ mode_version: 2 }, { mode_id: demo.id }, { run_id: "r2" }]) {
      assert.doesNotMatch(r.html(ModeSwitcher, { ...current, record: { ...record, ...mismatch } }), curve);
    }
    const older = r.html(ModeSwitcher, { ...current, modes: [{ ...personal, version: 2 }] });
    assert.match(textOf(older), /旧版 v1/);
    assert.doesNotMatch(older, curve);
    const archive = r.html(ModeSwitcher, props);
    assert.match(textOf(archive), /存档/);
    assert.match(archive, curve);
    assert.doesNotMatch(r.html(ModeSwitcher, { ...current, modes: [demo, personal], hide: true }), curve);
  });
});
