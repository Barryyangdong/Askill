/**
 * 提示词目录(仓库根的 `prompts/`)的加载器。
 *
 * 每份提示词是一个 Markdown 文件:开头一段 frontmatter(id / version / description / variables),
 * 下面是模板正文。模板只认 `{{变量名}}` 占位,没有分支和循环 —— 需要条件拼接的,由调用方先算好再当变量传进来。
 *
 * 规则(全部在首次加载时一次查完,任何一份不合规整个目录都不可用,调用方当场报错,不带病运行):
 * - id 必须等于文件相对路径换成点号(`prompts/core/chat/preamble.md` → `core.chat.preamble`),保证唯一;
 * - version 是正整数,改正文要同时递增(prompts/README.md);
 * - variables 声明的变量与正文里出现的占位必须一一对应,多一个少一个都算错;
 * - 渲染时传入的变量必须正好是声明的那几个,值必须是字符串;值里的 `{{…}}` 原样保留,不会被再展开。
 *
 * 每份提示词有一个 promptRef:`<id>@<version>#<文件 sha256 前 8 位>`。落盘的 AI 产物记下它,
 * 回头能分清两版结果的差别来自资料、模型还是提示词。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROMPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");

export class PromptCatalogError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "PromptCatalogError";
  }
}

export interface PromptEntry {
  readonly id: string;
  readonly version: number;
  readonly description: string;
  readonly variables: readonly string[];
  /** 相对 prompts/ 的路径(正斜杠) */
  readonly file: string;
  readonly sha256: string;
  readonly ref: string;
  readonly template: string;
}

const FRONT_KEYS = new Set(["id", "version", "description", "variables"]);
const VAR_NAME = /^[a-z][a-z0-9_]*$/;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;

function fail(file: string, message: string): never {
  throw new PromptCatalogError("prompt_catalog_invalid", `prompts/${file}:${message}`);
}

function parseVariables(file: string, raw: string): string[] {
  const m = /^\[(.*)\]$/.exec(raw.trim());
  if (!m) fail(file, "variables 要写成 [a, b] 这样的列表");
  const names = m[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!VAR_NAME.test(n)) fail(file, `变量名 ${n} 只能用小写字母、数字和下划线,且以字母开头`);
  if (new Set(names).size !== names.length) fail(file, "variables 里有重复的名字");
  return names;
}

/** 解析一份提示词文件。`text` 已经把 CRLF 统一成 LF。 */
export function parsePromptFile(file: string, text: string): PromptEntry {
  if (!text.startsWith("---\n")) fail(file, "开头要有 --- 包起来的 frontmatter");
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) fail(file, "frontmatter 没有用 --- 结束");
  const meta: Record<string, string> = {};
  for (const line of text.slice(4, end).split("\n")) {
    if (!line.trim()) continue;
    const m = /^([a-z_]+):\s?(.*)$/.exec(line);
    if (!m) fail(file, `frontmatter 这一行看不懂:${line}`);
    const key = m[1]!;
    if (!FRONT_KEYS.has(key)) fail(file, `frontmatter 里有不认识的字段 ${key}`);
    if (key in meta) fail(file, `frontmatter 字段 ${key} 写了两次`);
    meta[key] = m[2]!.trim();
  }
  for (const k of FRONT_KEYS) if (!(k in meta)) fail(file, `frontmatter 缺 ${k}`);
  const expectedId = file.replace(/\.md$/, "").split("/").join(".");
  if (meta.id !== expectedId) fail(file, `id 是 ${meta.id},按路径应该是 ${expectedId}`);
  if (!/^[1-9]\d{0,5}$/.test(meta.version!)) fail(file, "version 必须是正整数");
  if (!meta.description) fail(file, "description 不能为空");
  const variables = parseVariables(file, meta.variables!);

  // 正文:frontmatter 之后到文件末尾,去掉文件末尾那一个换行(文件按惯例以换行结尾,它不属于提示词)
  let template = text.slice(end + 5);
  if (template.endsWith("\n")) template = template.slice(0, -1);
  if (!template.trim()) fail(file, "正文是空的");

  const used = new Set<string>();
  for (const m of template.matchAll(PLACEHOLDER)) {
    const name = m[1]!;
    if (!VAR_NAME.test(name)) fail(file, `占位 {{${name}}} 不是合法变量名(模板不支持表达式和分支)`);
    used.add(name);
  }
  if (template.replace(PLACEHOLDER, "").includes("{{")) fail(file, "正文里有没配对的 {{");
  const undeclared = [...used].filter((n) => !variables.includes(n));
  if (undeclared.length) fail(file, `正文用了没声明的变量:${undeclared.join("、")}`);
  const unused = variables.filter((n) => !used.has(n));
  if (unused.length) fail(file, `声明了但正文没用到的变量:${unused.join("、")}`);

  const sha256 = crypto.createHash("sha256").update(text).digest("hex");
  const version = Number(meta.version);
  return Object.freeze({
    id: meta.id!, version, description: meta.description!, variables: Object.freeze(variables), file, sha256,
    ref: `${meta.id}@${version}#${sha256.slice(0, 8)}`, template,
  });
}

function walk(dir: string, rel: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new PromptCatalogError("prompt_catalog_invalid", `prompts/${r}:目录里不许有符号链接`);
    if (e.isDirectory()) {
      if (!SEGMENT.test(e.name)) throw new PromptCatalogError("prompt_catalog_invalid", `prompts/${r}:目录名只能用小写字母、数字和连字符`);
      walk(path.join(dir, e.name), r, out);
    } else if (e.name.endsWith(".md") && rel) {
      // 根目录下的 .md 是说明文档(README / CHANGELOG),不是提示词
      if (!SEGMENT.test(e.name.slice(0, -3))) throw new PromptCatalogError("prompt_catalog_invalid", `prompts/${r}:文件名只能用小写字母、数字和连字符`);
      out.push(r);
    }
  }
}

/** 读整个目录并逐份校验。不缓存:测试和体检用它查任意目录。 */
export function readPromptCatalog(dir: string = PROMPTS_DIR): Map<string, PromptEntry> {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new PromptCatalogError("prompt_catalog_missing", `提示词目录不存在:${dir}(安装包缺了 prompts/,请重新下载或从仓库恢复)`);
  }
  const files: string[] = [];
  walk(dir, "", files);
  const out = new Map<string, PromptEntry>();
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n");
    const entry = parsePromptFile(file, text);
    out.set(entry.id, entry);
  }
  if (!out.size) throw new PromptCatalogError("prompt_catalog_missing", `提示词目录是空的:${dir}`);
  return out;
}

let cached: Map<string, PromptEntry> | null = null;

/** 默认目录的目录表:进程内首次用到时读一次、全部校验,之后复用。 */
export function promptCatalog(): Map<string, PromptEntry> {
  cached ??= readPromptCatalog(PROMPTS_DIR);
  return cached;
}

/** 启动 / 体检时调用:目录不合规就抛错。返回份数与全部 promptRef。 */
export function validatePromptCatalog(dir?: string): { count: number; refs: string[] } {
  const catalog = dir === undefined ? promptCatalog() : readPromptCatalog(dir);
  return { count: catalog.size, refs: [...catalog.values()].map((e) => e.ref) };
}

/** 测试用:丢掉缓存,下次重新读盘 */
export function resetPromptCatalogCache(): void { cached = null; }

/** 目录是否已经读进来了(测试用:确认各模块 import 时不读目录) */
export function promptCatalogLoaded(): boolean { return cached !== null; }

function entryOf(id: string, catalog: Map<string, PromptEntry>): PromptEntry {
  const e = catalog.get(id);
  if (!e) throw new PromptCatalogError("prompt_not_found", `提示词目录里没有 ${id}`);
  return e;
}

/** 用给定变量渲染一份模板。变量必须正好是声明的那几个,且都是字符串。 */
export function renderTemplate(entry: PromptEntry, vars: Readonly<Record<string, string>>): string {
  const given = Object.keys(vars);
  const missing = entry.variables.filter((n) => !Object.hasOwn(vars, n));
  const extra = given.filter((n) => !entry.variables.includes(n));
  if (missing.length || extra.length) {
    throw new PromptCatalogError("prompt_variables_mismatch",
      `${entry.id}:${missing.length ? `缺变量 ${missing.join("、")}` : ""}${missing.length && extra.length ? ";" : ""}${extra.length ? `多了变量 ${extra.join("、")}` : ""}`);
  }
  for (const n of given) {
    if (typeof vars[n] !== "string") throw new PromptCatalogError("prompt_variables_mismatch", `${entry.id}:变量 ${n} 必须是字符串`);
  }
  // 一次替换完:变量值里即使有 {{…}} 也不会被当成占位再展开
  return entry.template.replace(PLACEHOLDER, (_m, name: string) => vars[name]!);
}

/** 渲染默认目录里的一份提示词,连同它的 promptRef */
export function renderPromptWithRef(id: string, vars: Readonly<Record<string, string>> = {}): { text: string; ref: string } {
  const e = entryOf(id, promptCatalog());
  return { text: renderTemplate(e, vars), ref: e.ref };
}

/** 渲染默认目录里的一份提示词 */
export function renderPrompt(id: string, vars: Readonly<Record<string, string>> = {}): string {
  return renderPromptWithRef(id, vars).text;
}

/** 一份提示词的 promptRef(`id@version#sha8`) */
export function promptRef(id: string): string {
  return entryOf(id, promptCatalog()).ref;
}

/** 一组提示词的 promptRef,去重、按 id 排序 */
export function promptRefs(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort().map(promptRef);
}

/** id 以某个前缀开头的全部提示词的 promptRef(按 id 排序) */
export function promptRefsWithPrefix(prefix: string): string[] {
  return [...promptCatalog().keys()].filter((id) => id.startsWith(prefix)).sort().map(promptRef);
}
