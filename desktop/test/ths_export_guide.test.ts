import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const guide = "/src/verticals/finance/components/ThsExportGuide.tsx";

test("同花顺电脑端导出图解默认折叠，可按步骤切换；引导不要求填写账户", async () => {
  await withRenderer(async r => {
    const { ThsExportGuide } = await r.load(guide);
    const html = r.html(ThsExportGuide, { onFiles: () => {} });
    assert.match(textOf(html), /同花顺怎么导出成交单？.*电脑端图解.*交割单.*选日期.*导出.*拖入.*上一步.*下一步/);
    assert.match(html, /<button[^>]*aria-current="step"[^>]*>.*?交割单<\/button>/);
    assert.doesNotMatch(html, /<details[^>]*\bopen\b|<(?:input|textarea|iframe|img)\b/);
  });
});

test("从左侧查询到拖入成交单，逐步展示日期按钮、两种右键菜单以及核对再导入", async () => {
  await withRenderer(async r => {
    const { ThsExportStep } = await r.load(guide);
    const content = [0, 1, 2, 3].map(step => {
      const html = r.html(ThsExportStep, { step });
      assert.match(html, /aria-live="polite"/);
      assert.match(textOf(html), /操作示意/);
      return textOf(html);
    });
    assert.match(content[0]!, /查询.*交割单.*历史成交.*避开委托和汇总表.*操作示意.*查询.*交割单/);
    assert.match(content[1]!, /起始日期.*结束日期.*查询.*确定.*不重叠.*操作示意.*01-01.*03-31.*查询/);
    assert.match(content[2]!, /鼠标右键.*保存.*输出.*输出到 Excel 表格.*开户券商.*操作示意.*右键.*保存.*输出.*输出到 Excel 表格/);
    assert.match(content[3]!, /同一账户.*按住鼠标左键.*下方的虚线框.*核对预览.*确认导入.*操作示意.*交割单\.xlsx.*下方虚线框/);
  });
});
