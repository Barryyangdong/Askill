/**
 * AI 复盘 / 周报里只用公开数据写的段落,同一份资料包再写一版时直接用上一次写好的。
 *
 * 日复盘的情绪周期、主线、龙头、资金四段,周报的情绪走势、题材轮动两段,资料包只有全市场公开数据:
 * 同一天、同一份资料包、同一版提示词、同一个模型,再写一版也是同一段话。写过一次就存在数据目录下,
 * 下一次直接用这段(照样在新的这一版里过一遍数字核对、证据编号核对),不再调模型。
 * 🔴 带个人内容的段(汇总段的自选、明日验证对账,周报的验证回看)一律不复用:它们不在 sections 名单里。
 *
 * 键:整段提示词(里面有复盘日、提示词原文、资料包和缺口)加模型名的摘要 —— 盘中数据还在变,资料包一变就对不上,自然重写。
 * 只收核对干净的段(没有算错的算式、没有编出来的证据编号、没被截断),免得一段有毛病的话被下一版照搬。
 * 目录:<数据目录>/review-public/<种类>/<复盘日>/<段>-<摘要>.json;按写入时间只留近 KEEP_DAYS 天。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonIfExists, writeJson } from "../../fsutil.ts";

export const SHARED_DIR = "review-public";
export const KEEP_DAYS = 10;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 一种稿的复用设置:存在哪(数据目录)、哪种稿、哪个模型、哪几段能复用 */
export interface SharedPlace { root: string; kind: string; model: string; sections: readonly string[] }
interface SharedEntry { text: string; model: string; at: string }

const digest = (message: string, model: string): string => crypto.createHash("sha256").update(`${model}\u0000${message}`).digest("hex").slice(0, 32);
const dirOf = (root: string, kind: string) => path.join(root, SHARED_DIR, kind);
const fileOf = (p: SharedPlace, date: string, section: string, message: string): string | null =>
  DAY.test(date) && /^[a-z]+$/.test(section) && /^[a-z_]+$/.test(p.kind) ? path.join(dirOf(p.root, p.kind), date, `${section}-${digest(message, p.model)}.json`) : null;

/** 这一段能不能复用:设了复用、模型认得出、段在名单里 */
export const sharable = (p: SharedPlace | undefined, section: string): p is SharedPlace => !!p && !!p.model && p.sections.includes(section);

/** 同一段提示词、同一个模型写过的那段正文;没有就 null */
export function readShared(p: SharedPlace, date: string, section: string, message: string): string | null {
  const f = fileOf(p, date, section, message);
  const v = f ? readJsonIfExists<SharedEntry>(f) : null;
  return v && typeof v.text === "string" && v.text.trim() && v.model === p.model ? v.text : null;
}

/** 存一段(写坏了不影响这一版:复用只是省钱) */
export function writeShared(p: SharedPlace, date: string, section: string, message: string, text: string, now = new Date()): void {
  const f = fileOf(p, date, section, message);
  if (!f) return;
  try {
    writeJson(f, { text, model: p.model, at: now.toISOString() } satisfies SharedEntry);
    pruneShared(p.root, now.getTime());
  } catch { /* 下一次照常自己写 */ }
}

/** 只留近 KEEP_DAYS 天写进来的:按每个复盘日目录的最后写入时间算(复盘很久以前的日子也是新写的) */
export function pruneShared(root: string, now = Date.now()): void {
  const base = path.join(root, SHARED_DIR);
  if (!fs.existsSync(base)) return;
  for (const kind of fs.readdirSync(base)) {
    const k = path.join(base, kind);
    let days: string[];
    try { days = fs.readdirSync(k).filter((d) => DAY.test(d)); } catch { continue; }
    for (const d of days) {
      const dir = path.join(k, d);
      try { if (now - fs.statSync(dir).mtimeMs > KEEP_DAYS * DAY_MS) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 别的进程刚删 */ }
    }
  }
}
