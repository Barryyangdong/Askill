import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

test("联系作者：按钮标明会打开弹窗，弹窗里是作者的微信二维码和一句说明", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/components/ui/ContactAuthor.tsx");
    const button = r.html(m.ContactAuthorButton, { className: "x", children: "联系作者" });
    assert.match(button, /aria-label="联系作者"/);
    assert.match(button, /aria-haspopup="dialog"/);
    assert.doesNotMatch(button, /role="dialog"/, "没点之前不出弹窗");
    const card = r.html(m.ContactAuthorCard, {});
    assert.match(m.CONTACT_QR_SRC, /contact-author-wechat/);
    assert.ok(card.includes(`src="${m.CONTACT_QR_SRC}"`));
    assert.match(card, /alt="作者的微信二维码"/);
    assert.ok(textOf(card).includes("微信扫一扫，加作者微信"));
  });
});

test("二维码图片随代码打包，且不带拍摄或设备信息", () => {
  const png = fs.readFileSync(new URL("../src/verticals/finance/components/ui/contact-author-wechat.png", import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  for (const chunk of ["eXIf", "tEXt", "iTXt", "zTXt", "iCCP"]) assert.ok(!png.includes(Buffer.from(chunk)), `不该带 ${chunk}`);
});
