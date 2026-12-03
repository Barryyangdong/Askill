import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  PROMPTS_DIR, PromptCatalogError, parsePromptFile, promptRef, promptRefs, promptRefsWithPrefix, readPromptCatalog, renderPrompt,
  renderPromptWithRef, renderTemplate, validatePromptCatalog,
} from "../src/prompt_catalog.ts";

const doc = (id: string, vars: string, body: string, version = "1") =>
  `---\nid: ${id}\nversion: ${version}\ndescription: 测试\nvariables: [${vars}]\n---\n${body}\n`;

function tmpCatalog(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-catalog-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const code = (fn: () => unknown, c: string, msg?: RegExp) => assert.throws(fn, (e: unknown) => {
  assert.ok(e instanceof PromptCatalogError);
  assert.equal(e.code, c);
  if (msg) assert.match(e.message, msg);
  return true;
});

test("仓库里的提示词目录整体合规,id 与路径一一对应", () => {
  const { count, refs } = validatePromptCatalog();
  assert.ok(count >= 70, `只有 ${count} 份`);
  for (const r of refs) assert.match(r, /^[a-z0-9.-]+@\d+#[0-9a-f]{8}$/);
  const catalog = readPromptCatalog(PROMPTS_DIR);
  for (const e of catalog.values()) assert.equal(e.file.replace(/\.md$/, "").split("/").join("."), e.id);
});

test("渲染:变量严格对应,值里的占位不再展开,返回 promptRef", () => {
  const e = parsePromptFile("a/b.md", doc("a.b", "x, y", "前{{x}}中{{ y }}后"));
  assert.equal(renderTemplate(e, { x: "{{y}}", y: "2" }), "前{{y}}中2后");
  code(() => renderTemplate(e, { x: "1" }), "prompt_variables_mismatch", /缺变量 y/);
  code(() => renderTemplate(e, { x: "1", y: "2", z: "3" }), "prompt_variables_mismatch", /多了变量 z/);
  code(() => renderTemplate(e, { x: "1", y: 2 as unknown as string }), "prompt_variables_mismatch", /必须是字符串/);
  assert.match(e.ref, /^a\.b@1#[0-9a-f]{8}$/);
});

test("正文只去掉文件末尾一个换行;CRLF 检出与 LF 检出得到同一份正文和同一个 ref", () => {
  const lf = doc("a.b", "", "第一行\n第二行");
  const dirLf = tmpCatalog({ "a/b.md": lf });
  const dirCrlf = tmpCatalog({ "a/b.md": lf.replace(/\n/g, "\r\n") });
  const one = readPromptCatalog(dirLf).get("a.b")!, two = readPromptCatalog(dirCrlf).get("a.b")!;
  assert.equal(one.template, "第一行\n第二行");
  assert.equal(two.template, one.template);
  assert.equal(two.ref, one.ref);
});

test("frontmatter 与模板的各种错误在加载时就报出来", () => {
  const bad: [string, string, RegExp][] = [
    ["a/b.md", "没有 frontmatter", /frontmatter/],
    ["a/b.md", doc("a.c", "", "x"), /按路径应该是 a\.b/],
    ["a/b.md", doc("a.b", "", "x", "0"), /正整数/],
    ["a/b.md", doc("a.b", "x", "没用到"), /没用到的变量:x/],
    ["a/b.md", doc("a.b", "", "用了{{x}}"), /没声明的变量:x/],
    ["a/b.md", doc("a.b", "", "表达式{{a.b}}"), /不是合法变量名/],
    ["a/b.md", doc("a.b", "", "半个{{x"), /没配对/],
    ["a/b.md", doc("a.b", "x, x", "{{x}}"), /重复/],
    ["a/b.md", doc("a.b", "", "x").replace("variables: []", "variables: []\nowner: me"), /不认识的字段 owner/],
    ["a/b.md", doc("a.b", "", ""), /正文是空的/],
  ];
  for (const [file, text, msg] of bad) code(() => parsePromptFile(file, text), "prompt_catalog_invalid", msg);
});

test("目录层面:缺目录、空目录、非法文件名都拒绝;根目录的 README 不算提示词", () => {
  code(() => readPromptCatalog(path.join(os.tmpdir(), "no-such-prompts-dir")), "prompt_catalog_missing");
  code(() => readPromptCatalog(tmpCatalog({ "README.md": "# 说明" })), "prompt_catalog_missing", /空的/);
  code(() => readPromptCatalog(tmpCatalog({ "a/Bad_Name.md": doc("a.Bad_Name", "", "x") })), "prompt_catalog_invalid", /文件名/);
  const ok = readPromptCatalog(tmpCatalog({ "README.md": "# 说明", "a/b.md": doc("a.b", "", "x") }));
  assert.deepEqual([...ok.keys()], ["a.b"]);
});

test("默认目录:renderPrompt / promptRef / 前缀查询", () => {
  const { text, ref } = renderPromptWithRef("core.debate.preamble");
  assert.equal(text, renderPrompt("core.debate.preamble"));
  assert.equal(ref, promptRef("core.debate.preamble"));
  code(() => renderPrompt("core.no-such"), "prompt_not_found");
  code(() => renderPrompt("core.chat.light"), "prompt_variables_mismatch");
  assert.deepEqual(promptRefs(["core.quick.system", "core.debate.preamble", "core.quick.system"]),
    [promptRef("core.debate.preamble"), promptRef("core.quick.system")]);
  const research = promptRefsWithPrefix("core.research.");
  assert.equal(research.length, 2);
});
