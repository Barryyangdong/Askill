/**
 * 一次对话请求的实时进度(在等模型 / 在调哪个工具、已完成几次工具调用)。
 * 存在使用者的数据存储里(`sessions/chat-progress/<编号>.json`),别的服务进程也查得到;15 分钟没更新作废,每人至多 128 条。
 * 写入节流:同一条至多每 400ms 落一次,结束状态立即落。
 */
import type { ChatProgress } from "./contract/chat.ts";
import { declareDocKind, userStore, UserStoreError } from "./user_store.ts";
export type { ChatProgress };
type Phase = ChatProgress["phase"];

const KIND = "chat-progress";
declareDocKind(KIND, { dir: "sessions/chat-progress" });
const TTL_MS = 900_000;
const MAX_ENTRIES = 128;
const WRITE_EVERY_MS = 400;
const ID_RE = /^[a-f0-9-]{36}$/;
/** 工具名只收这种形状:它会原样回给页面 */
const TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
/** 本进程正在跑的,查询时直接给(比落盘的新) */
const live = new Map<string, ChatProgress>();
const keyOf = (root: string, id: string) => JSON.stringify([root, id]);
const ended = (p: ChatProgress) => p.phase === "complete" || p.phase === "failed";

/** 登记一条新进度;编号不合法、已占用或这个使用者已满时抛错 */
export async function beginChatProgress(root: string, id: unknown): Promise<(phase: Phase, tool?: string) => Promise<void>> {
  if (typeof id !== "string" || !ID_RE.test(id)) throw new Error("Invalid progress id");
  const docs = userStore(root).docs;
  const now = Date.now();
  const all = await docs.list(KIND);
  const stale = all.filter((d) => now - d.updatedAt > TTL_MS);
  if (stale.length) await docs.removeMany(KIND, stale.map((d) => d.id));
  if (all.length - stale.length >= MAX_ENTRIES) throw new Error("Progress capacity or duplicate id");
  const value: ChatProgress = { phase: "waiting", completed: 0 };
  try { await docs.put(KIND, id, JSON.stringify(value), { ifVersion: 0 }); }
  catch (e) { if (e instanceof UserStoreError && e.code === "conflict") throw new Error("Progress capacity or duplicate id"); throw e; }
  const key = keyOf(root, id);
  live.set(key, value);

  let lastWrite = Date.now();
  let timer: NodeJS.Timeout | null = null;
  let chain = Promise.resolve();
  const flush = (): Promise<void> => {
    if (timer) { clearTimeout(timer); timer = null; }
    lastWrite = Date.now();
    const snapshot = JSON.stringify(value);
    const finished = ended(value);
    chain = chain.then(async () => {
      try { await docs.put(KIND, id, snapshot); } catch { /* 进度写不进去不影响对话本身 */ }
      if (finished) live.delete(key);
    });
    return chain;
  };
  return (phase: Phase, tool?: string) => {
    if (ended(value)) return chain;
    if (phase === "waiting" && value.phase === "tool") value.completed++;
    value.phase = phase;
    if (phase === "tool" && tool && TOOL_RE.test(tool)) value.tool = tool; else delete value.tool;
    if (ended(value) || Date.now() - lastWrite >= WRITE_EVERY_MS) return flush();
    timer ??= setTimeout(() => { void flush(); }, WRITE_EVERY_MS - (Date.now() - lastWrite));
    timer.unref?.();
    return chain;
  };
}

/** 这条进度现在的样子;没有、编号不合法或过期是 null */
export async function readChatProgress(root: string, id: string): Promise<ChatProgress | null> {
  if (!ID_RE.test(id)) return null;
  const mine = live.get(keyOf(root, id));
  if (mine) return { ...mine };
  const doc = await userStore(root).docs.get(KIND, id);
  if (!doc || Date.now() - doc.updatedAt > TTL_MS) return null;
  try {
    const p = JSON.parse(doc.body) as ChatProgress;
    return { phase: p.phase, completed: p.completed, ...(typeof p.tool === "string" && TOOL_RE.test(p.tool) ? { tool: p.tool } : {}) };
  } catch { return null; }
}

/** 测试用:忘掉本进程正在跑的进度(模拟另一个进程) */
export function resetChatProgressForTest(): void { live.clear(); }
