import { test } from "node:test";
import assert from "node:assert/strict";
import { noteFallbacks, withFallbackNotes } from "../src/fallback_notes.ts";

test("一屏里取到的信封的候补说明挂到结果上;没有就原样;数组结果不挂;视图外取数不记", async () => {
  const r = await withFallbackNotes(async () => {
    noteFallbacks({ extra: { fallback_notes: ["甲改用乙", "甲改用乙", 3, ""] } });
    await Promise.resolve();
    noteFallbacks({ extra: { fallback_notes: ["丙改用丁"] } });
    noteFallbacks({ extra: {} });
    return { rows: [1], fallback_notes: ["自己写的"] };
  });
  assert.deepEqual(r, { rows: [1], fallback_notes: ["自己写的", "甲改用乙", "丙改用丁"] });
  assert.deepEqual(await withFallbackNotes(async () => ({ rows: [] })), { rows: [] });
  assert.deepEqual(await withFallbackNotes(async () => { noteFallbacks({ extra: { fallback_notes: ["x"] } }); return [1, 2]; }), [1, 2]);
  noteFallbacks({ extra: { fallback_notes: ["不在视图里"] } });
  assert.deepEqual(await withFallbackNotes(async () => ({ a: 1 })), { a: 1 }, "上一屏的说明不串到下一屏");
});
