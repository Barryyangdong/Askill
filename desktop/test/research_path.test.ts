import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

test("快速对照不画完整模式的中间环节", async () => {
  await withRenderer(async r => {
    const { DebateIntro } = await r.load("/src/verticals/finance/components/debate/DebateIntro.tsx");
    const props = { name: "示例", symbol: "000001", rounds: 1, onRounds() {}, onStart() {}, canStart: true };
    const quick = r.html(DebateIntro, props);
    assert.match(quick, /aria-label="快速对照流程"/);
    assert.match(textOf(quick), /各自立论.*给出倾向.*约半分钟，快慢看接入的 AI.*快速对照.*3 个环节 · 约半分钟/);
    assert.doesNotMatch(textOf(quick), /互相质询|回应修正|当面对质/);
    const full = textOf(r.html(DebateIntro, { ...props, rounds: 2 }));
    assert.match(full, /各自立论.*互相质询.*回应修正.*给出倾向/);
    assert.doesNotMatch(full, /次额度/);
  });
});

test("深研两种取数范围展示同一套阶段，运行后按后台状态着色", async () => {
  await withRenderer(async r => {
    const { ResearchProgress, ResearchPreview } = await r.load("/src/verticals/finance/components/ResearchProgress.tsx");
    const { STAGE_CN: labels, STATUS_CN: statuses } = await r.load("/src/verticals/finance/components/StockResearch.tsx");
    for (const scope of ["core", "full"]) {
      const preview = textOf(r.html(ResearchPreview, { labels, scope }));
      assert.match(preview, /公司画像.*财务.*一致预期.*估值.*风险与卡口.*成稿/);
      assert.match(preview, scope === "full" ? /扩展数据/ : /核心取数/);
      assert.doesNotMatch(preview, /进行中|完成|接入的模型/);
    }
    const run = { status: "running", stages: [{ stage: "profile", status: "complete" }, { stage: "financials", status: "running" }] };
    const html = r.html(ResearchProgress, { labels, statuses, run });
    assert.match(html, /aria-current="step".*?财务.*?进行中/s);
    assert.match(textOf(html), /公司画像.*完成.*财务.*进行中.*估值.*待运行/);
  });
});

test("研报处理流程按当前状态显示，不出现用量次数", async () => {
  await withRenderer(async r => {
    const { ReportWorkflow } = await r.load("/src/verticals/finance/pages/MyReports.tsx");
    const preview = { count: 2, hasGoal: true, busy: false };
    assert.match(textOf(r.html(ReportWorkflow, preview)), /已选 2 份.*已填写.*由系统自动判断/);
    assert.doesNotMatch(textOf(r.html(ReportWorkflow, preview)), /\d+ 次/);
    assert.match(textOf(r.html(ReportWorkflow, { ...preview, target: "deep", busy: true })), /六阶段深研.*处理中/);
  });
});
