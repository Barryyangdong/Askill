import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { GESTURE_GAP_MS, canScrollBy, routeWheel, wheelPixels, type WheelMode } from "../src/core/lib/wheelRouting.ts";

/** 按时间顺序喂一串滚轮，返回每一下的处理 */
function play(steps: Array<{ t: number; inner: boolean }>) {
  const state: { mode: WheelMode; last: number } = { mode: null, last: -1e9 };
  return steps.map(({ t, inner }) => {
    const next = routeWheel(state, t, inner);
    state.mode = next.mode;
    state.last = t;
    return next.action;
  });
}

test("光标在能滚的模块上、刚开始滚：滚模块", () => {
  assert.deepEqual(play([{ t: 0, inner: true }]), ["native"]);
});

test("模块不用滚或已经到头：直接滚页面，不再卡住", () => {
  assert.deepEqual(play([{ t: 0, inner: false }]), ["page"]);
});

test("正在滚页面，模块被带到光标下面：同一次手势继续滚页面", () => {
  assert.deepEqual(play([{ t: 0, inner: false }, { t: 16, inner: true }, { t: 32, inner: true }]), ["page", "page", "page"]);
});

test("滚模块滚到头：剩下的惯性吞掉，停一下再滚就滚页面", () => {
  assert.deepEqual(
    play([{ t: 0, inner: true }, { t: 16, inner: false }, { t: 32, inner: false }, { t: 32 + GESTURE_GAP_MS + 1, inner: false }]),
    ["native", "swallow", "swallow", "page"],
  );
});

test("页面手势停下后，新的手势重新按光标下面判断", () => {
  assert.deepEqual(play([{ t: 0, inner: false }, { t: GESTURE_GAP_MS + 50, inner: true }]), ["page", "native"]);
});

test("能否继续滚、滚轮换算成像素", () => {
  const el = { scrollTop: 0, scrollHeight: 500, clientHeight: 200 };
  assert.equal(canScrollBy(el, 10), true);
  assert.equal(canScrollBy(el, -10), false);
  assert.equal(canScrollBy({ ...el, scrollTop: 300 }, 10), false);
  assert.equal(canScrollBy({ ...el, scrollTop: 300 }, -10), true);
  assert.equal(wheelPixels({ deltaY: 3, deltaMode: 1 }, 800), 48);
  assert.equal(wheelPixels({ deltaY: 1, deltaMode: 2 }, 800), 800);
  assert.equal(wheelPixels({ deltaY: 40, deltaMode: 0 }, 800), 40);
});

test("盯盘面板不能再设不外溢（设了光标在面板上页面就滚不动）", () => {
  const css = readFileSync(new URL("../src/verticals/finance/shortline/watch/watchBoard.css", import.meta.url), "utf8");
  assert.doesNotMatch(css.match(/\.watch-panel-body \{[^}]*\}/)![0], /overscroll-behavior/);
});
