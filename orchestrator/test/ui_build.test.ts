import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BUILD_STAMP_FILE, ensureUiBuild, uiBuildFresh, uiBuildStamp } from "../src/ui_build.ts";

function fakeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-ui-build-"));
  const w = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  w("desktop/src/main.tsx", "a");
  w("desktop/index.html", "<html>");
  w("desktop/node_modules/x/index.js", "dep");
  w("desktop/test/a.test.ts", "t");
  w("orchestrator/src/contract/x.ts", "c");
  return { root, w };
}
/** 假打包：写一个 index.html，记次数 */
const builder = (root: string, calls: string[]) => async () => {
  calls.push("build");
  fs.rmSync(path.join(root, "desktop/dist"), { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "desktop/dist"), { recursive: true });
  fs.writeFileSync(path.join(root, "desktop/dist/index.html"), "<built>");
};

test("页面打包：没打过就打；源码没变不重打；改了页面源码或页面引用的后端契约就重打；依赖和测试文件不算", async () => {
  const { root, w } = fakeRepo();
  try {
    const calls: string[] = [];
    const opts = { log: () => {}, runBuild: builder(root, calls) };
    assert.equal(uiBuildFresh(root), false);
    assert.equal(await ensureUiBuild(root, {}, opts), true);
    assert.ok(fs.existsSync(path.join(root, "desktop/dist", BUILD_STAMP_FILE)), "打完写戳记");
    assert.equal(await ensureUiBuild(root, {}, opts), false, "没变不重打");

    const before = uiBuildStamp(root);
    w("desktop/node_modules/x/index.js", "dep2");
    w("desktop/test/a.test.ts", "t2");
    assert.equal(uiBuildStamp(root), before, "依赖、测试不算源码");

    w("desktop/src/main.tsx", "bb");
    assert.equal(uiBuildFresh(root), false);
    assert.equal(await ensureUiBuild(root, {}, opts), true);
    w("orchestrator/src/contract/x.ts", "cc");
    assert.equal(await ensureUiBuild(root, {}, opts), true, "页面 import 的后端文件变了也重打");
    w("knowledge/market/bse-code-map.json", "{}");
    assert.equal(await ensureUiBuild(root, {}, opts), true, "页面 import 的对照表变了也重打");
    assert.equal(calls.length, 4);

    // 打包失败：不写戳记，下次还会再打
    w("desktop/src/main.tsx", "ccc");
    await assert.rejects(ensureUiBuild(root, {}, { log: () => {}, runBuild: async () => { throw new Error("坏了"); } }), /坏了/);
    assert.equal(uiBuildFresh(root), false);
    // dist 被删：重打
    fs.rmSync(path.join(root, "desktop/dist"), { recursive: true, force: true });
    assert.equal(uiBuildFresh(root), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
