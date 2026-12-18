/**
 * **方法论注入**(finance 插件):每个阶段的提示词都带上研究宪法全文 + 计算函数契约(calc/SPEC.md) + 本阶段要用的 SOP skill 全文。
 *
 * v1 靠旧引擎按目录约定自己去发现 AGENTS.md 与 .agents/skills;v2 的大脑五花八门(本机订阅 Agent / 任意模型 API),
 * 没有一个能保证"自己会去读",而且研究线程只有受控工具、根本读不到仓库文件 ⇒ 由产品显式放进提示词,
 * 对所有大脑一视同仁(manifest 里 capabilities.methodology = constitution_and_skills 说的就是这件事)。
 *
 * ⚠️ 走提示词正文(本机 Agent = stdin,模型 API = 用户消息),不走 CLI 的系统提示参数:
 *    几十 KB 的文本放进 argv,Windows 的命令行上限(32,767 字符)会直接拉不起进程。
 */
import fs from "node:fs";
import path from "node:path";

import type { RunConfig, Stage } from "../config.ts";
import { renderPrompt } from "../prompt_catalog.ts";

/**
 * 每个阶段带哪些 skill:company-research 是六阶段总流程(每阶段都带),第二个是本阶段的专业口径手册。
 * data-access 不带:取数由编排器在阶段开始前执行完毕,研究线程只读结果。
 */
export const STAGE_SKILLS: Record<string, readonly string[]> = {
  profile: ["company-research", "industry-chain"],
  financials: ["company-research", "earnings-analysis"],
  estimates: ["company-research", "valuation"],
  valuation: ["company-research", "valuation"],
  risk: ["company-research", "catalyst-risk"],
  report: ["company-research", "catalyst-risk"],
};

/** skills 根目录。scriptsRel 恒为 `<paths.skills>/data-access/scripts`(productConfig 按这个形状生成),往上两级即是 */
export function skillsDirOf(cfg: Pick<RunConfig, "repoRoot" | "scriptsRel">): string {
  return path.resolve(cfg.repoRoot, cfg.scriptsRel, "..", "..");
}

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** 读一份方法论文件;缺失直接抛错 —— 少了宪法或 SOP 的研究不能照常跑完,更不能看起来照常跑完 */
function readMethodologyFile(file: string, what: string): string {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { throw new Error(`方法论文件缺失:${what}(${file})`); }
  if (!text.trim()) throw new Error(`方法论文件是空的:${what}(${file})`);
  return text.replace(FRONTMATTER_RE, "").trim();
}

/** 防止文件正文里出现同名分隔符把块提前"关掉"(文件是仓库自带的,这里只防误伤,不是安全边界) */
const neutralize = (text: string) => text.replace(/<<<(?:CONSTITUTION|SKILL|CALC_SPEC)_(?:BEGIN|END)[^>]*>>>/g, "<<method-marker-removed>>");

export function constitutionBlock(cfg: Pick<RunConfig, "constitutionPath">): string {
  const text = readMethodologyFile(cfg.constitutionPath, "研究宪法");
  return renderPrompt("finance.research.constitution-block", { constitution: neutralize(text) });
}

/** 每个阶段都带的手册(company-research 总流程)。由 STAGE_SKILLS 推出,不另写一份名单 */
export const COMMON_SKILLS: readonly string[] = Object.values(STAGE_SKILLS)
  .reduce<string[]>((acc, names, i) => (i === 0 ? [...names] : acc.filter((n) => names.includes(n))), []);

function skillItems(cfg: Pick<RunConfig, "repoRoot" | "scriptsRel">, names: readonly string[]): string {
  const dir = skillsDirOf(cfg);
  return names.map((name) => renderPrompt("finance.research.skill-item", { name, body: neutralize(readMethodologyFile(path.join(dir, name, "SKILL.md"), `skill ${name}`)) })).join("\n\n");
}

/**
 * 方法手册分两块:各阶段通用的(逐字节相同)在前,本阶段专业手册在后。
 * 🔴 通用那块不能带阶段名:模型 API 的缓存按「从开头起完全相同的前缀」命中,
 *    阶段名一旦出现在通用手册之前,六个阶段这一万多字就各算一次全价。
 */
export function stageSkillsBlock(cfg: Pick<RunConfig, "repoRoot" | "scriptsRel">, stage: Stage): string {
  const names = STAGE_SKILLS[stage] ?? COMMON_SKILLS;
  const common = names.filter((n) => COMMON_SKILLS.includes(n));
  const own = names.filter((n) => !COMMON_SKILLS.includes(n));
  const blocks = [renderPrompt("finance.research.skills-block", { names: common.join("、"), bodies: skillItems(cfg, common) })];
  if (own.length) blocks.push(renderPrompt("finance.research.stage-skills-block", { names: own.join("、"), bodies: skillItems(cfg, own) }));
  return blocks.join("\n\n");
}

/**
 * 计算函数契约:函数签名、参数名、单位与序列输入写法(calc/SPEC.md)。
 * 🔴 v1 的 Codex 能自己去读这份文件;v2 的研究线程读不到仓库,不给就只能猜参数名 ——
 *    2026-10-07 六阶段实跑,Claude 与 Codex 都把 pe_ttm_from_parts 的 ttm_profit 猜成别的名字,
 *    留下一条失败的计算记录,各自多花一次整阶段补跑。
 * 「## 4. 测试」一节是写给维护者的,不进提示词。
 */
export function calcContractBlock(cfg: Pick<RunConfig, "repoRoot" | "calcCliRel">): string {
  const file = path.join(cfg.repoRoot, path.dirname(cfg.calcCliRel), "SPEC.md");
  const text = readMethodologyFile(file, "计算函数契约").replace(/\n## 4\. 测试[\s\S]*$/, "").trim();
  return renderPrompt("finance.research.calc-spec-block", { spec: neutralize(text) });
}

/**
 * 方法论全文。顺序 = 宪法 → 计算函数契约 → 通用手册 → 本阶段手册:越往前越是各阶段、各次运行都一样的内容,
 * 让模型 API 的前缀缓存尽量长(命中缓存的输入价约为全价的 1/50)。只调顺序,一个字不删。
 */
export function methodologyBlock(cfg: Pick<RunConfig, "constitutionPath" | "repoRoot" | "scriptsRel" | "calcCliRel">, stage: Stage): string {
  return `${constitutionBlock(cfg)}\n\n${calcContractBlock(cfg)}\n\n${stageSkillsBlock(cfg, stage)}`;
}
