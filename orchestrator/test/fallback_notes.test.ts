import { test } from "node:test";
import assert from "node:assert/strict";
import { collectFallbackNotes, noteFallbacks, withFallbackNotes } from "../src/fallback_notes.ts";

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

test("套在一屏里跑的另一份(视图里调界面查询):里层的说明自己带着,也记进外层;并排的两份互不串", async () => {
  let inner: string[] = [];
  const outer = await withFallbackNotes(async () => {
    noteFallbacks({ extra: { fallback_notes: ["外层的"] } });
    const got = await collectFallbackNotes(async () => {
      noteFallbacks({ extra: { fallback_notes: ["里层的"] } });
      return 1;
    });
    inner = got.notes;
    assert.equal(got.value, 1);
    return { ok: true };
  });
  assert.deepEqual(inner, ["里层的"], "里层只收自己那一段的");
  assert.deepEqual(outer, { ok: true, fallback_notes: ["外层的", "里层的"] });
  const [a, b] = await Promise.all([
    collectFallbackNotes(async () => { await Promise.resolve(); noteFallbacks({ extra: { fallback_notes: ["甲"] } }); }),
    collectFallbackNotes(async () => { noteFallbacks({ extra: { fallback_notes: ["乙"] } }); await Promise.resolve(); }),
  ]);
  assert.deepEqual([a.notes, b.notes], [["甲"], ["乙"]]);
  const many = await collectFallbackNotes(async () => { for (let i = 0; i < 20; i++) noteFallbacks({ extra: { fallback_notes: [`第${i}条`] } }); });
  assert.equal(many.notes.length, 12, "最多 12 条");
});
