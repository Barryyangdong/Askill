import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const rec = (id: string, status: string, due = "", updated_at = "1") => ({ id, kind: "criterion", created_at: "", updated_at, status, due });

test("观察计划排序：观察中的按复核日（没写日期的最后），其余按更新时间倒序排在后面", async () => {
  await withRenderer(async (r) => {
    const { sortPlans, ObservationStart } = await r.load("/src/verticals/finance/pages/Observations.tsx");
    const rows = [rec("a", "met", "", "5"), rec("b", "pending"), rec("c", "pending", "2026-12-10"), rec("d", "dropped", "", "9"), rec("e", "pending", "2026-11-30")];
    assert.deepEqual(sortPlans(rows).map((x: { id: string }) => x.id), ["e", "c", "b", "d", "a"]);
    const text = textOf(r.html(ObservationStart, { onCreate: () => {} }));
    for (const s of ["写观察条件", "需要时开自动核验", "到期复核", "新建观察计划", "不给买卖建议"]) assert.ok(text.includes(s), s);
  });
});
