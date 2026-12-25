// 页面上每一种「存进研究记录」，服务端都得收：分类漏登记的话，按钮点了一直是「没存上」。
import assert from "node:assert/strict";
import test from "node:test";

import { FINANCE_ENUM_LABELS, FINANCE_LEDGER_KINDS } from "../../orchestrator/src/finance/ledger_kinds.ts";
import { withRenderer } from "./helpers/render.ts";

test("资讯、问 AI、研究、复盘这几种都能存进研究记录，列表上的分类名是大家看得懂的", async () => {
  const original = globalThis.fetch;
  try {
    await withRenderer(async r => {
      const note = FINANCE_LEDGER_KINDS.note as { properties: { category: { enum: string[] } } };
      const sent: { category: string }[] = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (init?.method !== "POST") return Response.json({ kinds: { note }, labels: { enums: FINANCE_ENUM_LABELS, fields: {} }, records: { note: [] } });
        const record = JSON.parse(String(init.body)) as { category: string };
        sent.push(record);
        return Response.json({ ...record, id: "note-" + sent.length, created_at: "2026-12-25T06:00:00.000Z" });
      }) as typeof fetch;
      const { hydrateNotes, addNote } = await r.load("/src/verticals/finance/lib/notes.ts");
      await hydrateNotes();
      for (const [kind, label] of [["资讯解读", "资讯"], ["问 AI", "问 AI"], ["研究对比", "研究对比"], ["研究报告", "研究报告"], ["反思审计", "反思审计"], ["复盘", "复盘"]] as const) {
        const [saved] = await addNote(kind, "标题", "正文");
        assert.ok(note.properties.category.enum.includes(sent.at(-1)!.category), `「${kind}」存的分类服务端不收`);
        assert.equal(saved.kind, label);
      }
    });
  } finally { globalThis.fetch = original; }
});
