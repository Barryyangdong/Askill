import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * README 中英两版结构一致,README 和从它搬出去的 docs 页面里的相对链接都指向存在的文件。
 * 功能细节、安装、接入、远程访问、MCP、安全与开发说明从 README 搬到了 docs/;链接断了等于内容丢了。
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

/** 中英成对的用户文档(不含扩展名;英文版加 _en) */
const PAIRS = ["README", "docs/features/README", "docs/features/shortline", "docs/features/journal", "docs/features/research",
  "docs/features/data", "docs/ai-access", "docs/install", "docs/remote-access", "docs/upgrade-from-v1", "docs/mcp",
  "docs/security-privacy", "docs/development"];
/** 只需检查链接的其他新页面 */
const OTHERS = ["docs/release/workbuddy.md", "docs/release/workbuddy_en.md", "docs/handoff/collaboration.md", "AGENTS.md", "docs/README.md"];
const ALL = [...PAIRS.flatMap((p) => [`${p}.md`, `${p}_en.md`]), ...OTHERS];

/** 代码块外的标题,返回 [层级, 标题] */
function headings(md: string): [number, string][] {
  const out: [number, string][] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("```")) fence = !fence;
    const m = !fence && /^(#{1,6}) (.+)$/.exec(line);
    if (m) out.push([m[1]!.length, m[2]!.trim()]);
  }
  return out;
}

/** 每个二级小节下面有几个三级标题:形状一样才算两版结构一致 */
function shape(md: string): number[] {
  const out: number[] = [];
  for (const [level] of headings(md)) {
    if (level === 2) out.push(0);
    else if (level === 3 && out.length) out[out.length - 1]! += 1;
  }
  return out;
}

test("README.md 和 README_en.md 的二级小节个数相同,每节下的三级标题个数也一一对应", () => {
  const zh = shape(read("README.md"));
  const en = shape(read("README_en.md"));
  assert.ok(zh.length >= 8, `中文 README 只有 ${zh.length} 个二级小节`);
  assert.deepEqual(en, zh, "中英 README 的小节结构不一致");
  // README 要短:细节放 docs/
  for (const f of ["README.md", "README_en.md"]) {
    const size = fs.statSync(path.join(REPO, f)).size;
    assert.ok(size <= 16 * 1024, `${f} 有 ${size} 字节,细节请移到 docs/`);
  }
});

test("从 README 移出的中英文档页结构一致", () => {
  for (const p of PAIRS.slice(1)) {
    assert.deepEqual(shape(read(`${p}_en.md`)), shape(read(`${p}.md`)), `${p}.md 与 ${p}_en.md 小节结构不一致`);
  }
});

/** markdown 链接、图片和 HTML 的 src / href 里的相对目标 */
function relativeTargets(md: string): string[] {
  const body = md.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const out: string[] = [];
  for (const m of body.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(?:src|href)="([^"]+)"/g)) {
    const target = (m[1] ?? m[2])!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    out.push(target);
  }
  return out;
}

test("README 和新文档里的相对链接都指向存在的文件", () => {
  const broken: string[] = [];
  for (const file of ALL) {
    const dir = path.dirname(path.join(REPO, file));
    for (const target of relativeTargets(read(file))) {
      const clean = decodeURIComponent(target.split("#")[0]!);
      if (!fs.existsSync(path.resolve(dir, clean))) broken.push(`${file} → ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});

/** GitHub 给标题生成的锚点:小写,去掉标点,空格换成 - */
const slug = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

test("README 页内锚点都能找到对应的标题或 id", () => {
  for (const file of ["README.md", "README_en.md"]) {
    const md = read(file);
    const anchors = new Set([...headings(md).map(([, t]) => slug(t)), ...[...md.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1]!)]);
    for (const m of md.matchAll(/\]\(#([^)]+)\)/g)) {
      assert.ok(anchors.has(decodeURIComponent(m[1]!)), `${file} 的锚点 #${m[1]} 找不到`);
    }
  }
});
