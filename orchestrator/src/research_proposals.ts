/**
 * 对话里提出、等用户确认的研究任务。每个使用者一份文档(`sessions/proposals.json`),
 * 几个服务进程都看得到;登记与确认都是一次原子的读-改-写,同一个提案只能确认成功一次。
 * 来源指纹含密钥派生值,只存加盐后的哈希。
 */
import crypto from "node:crypto";
import type { ResearchProposal } from "./contract/chat.ts";
import { declareDocKind, userStore } from "./user_store.ts";

const KIND = "research-proposal";
declareDocKind(KIND, { dir: "sessions", sealed: true });
const DOC_ID = "proposals";
/** 一个提案等多久 */
export const PROPOSAL_TTL_MS = 600_000;
/** 每个使用者同时待确认的上限 */
export const MAX_PROPOSALS = 128;

interface Item { proposal: ResearchProposal; salt: string; source: string; expires: number }

const sourceHash = (salt: string, source: string) => crypto.createHash("sha256").update(`${salt}\u0000${source}`).digest("hex");

function parse(body: string | null, now: number): Item[] {
  if (!body) return [];
  try {
    const items = (JSON.parse(body) as { items?: unknown }).items;
    return Array.isArray(items) ? (items as Item[]).filter((x) => x && typeof x.expires === "number" && x.expires >= now) : [];
  } catch { return []; }
}
const text = (items: Item[]) => (items.length ? JSON.stringify({ items }) : null);

/** 登记一个提案;满了返回 false(不登记)。顺手清掉过期的 */
export function addProposal(dataRoot: string, proposal: ResearchProposal, source: string): Promise<boolean> {
  const now = Date.now();
  const salt = crypto.randomBytes(12).toString("hex");
  return userStore(dataRoot).docs.update(KIND, DOC_ID, (cur) => {
    const items = parse(cur, now);
    if (items.length >= MAX_PROPOSALS) return { body: text(items), result: false };
    items.push({ proposal, salt, source: sourceHash(salt, source), expires: now + PROPOSAL_TTL_MS });
    return { body: text(items), result: true };
  });
}

/** 还在等确认的那个提案;没有或过期是 null */
export async function peekProposal(dataRoot: string, id: string): Promise<ResearchProposal | null> {
  const doc = await userStore(dataRoot).docs.get(KIND, DOC_ID);
  return parse(doc?.body ?? null, Date.now()).find((x) => x.proposal.id === id)?.proposal ?? null;
}

type Taken = { ok: true; proposal: ResearchProposal } | { ok: false; reason: "expired" | "source_changed" };
/** 确认:来源对得上就取出并删掉(只成功一次);对不上留着 */
export function takeProposal(dataRoot: string, id: string, source: string): Promise<Taken> {
  const now = Date.now();
  return userStore(dataRoot).docs.update<Taken>(KIND, DOC_ID, (cur) => {
    const items = parse(cur, now);
    const at = items.findIndex((x) => x.proposal.id === id);
    if (at < 0) return { result: { ok: false, reason: "expired" } };
    const item = items[at]!;
    if (item.source !== sourceHash(item.salt, source)) return { result: { ok: false, reason: "source_changed" } };
    items.splice(at, 1);
    return { body: text(items), result: { ok: true, proposal: item.proposal } };
  });
}
