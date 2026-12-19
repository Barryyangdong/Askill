import crypto from "node:crypto";
import path from "node:path";
import { chatSend, ChatError } from "./chat.ts";
import type { AssistantTool } from "./assistant_bridge.ts";
import { NUMBER_GATE_RULE } from "./number_gate.ts";
import { chatLengthProblem, MAX_WITH_PAGE, splitPageContext } from "./page_context.ts";
import { PRODUCT_NAME } from "./brand.ts";
import { renderPrompt } from "./prompt_catalog.ts";
import { coordination } from "./coordination.ts";
import { loadProductConfig } from "./productConfig.ts";
import { declareDocKind, userStore } from "./user_store.ts";

/** Agent 对话历史:`sessions/assistant/<编号>.json`,可能引用用户资料,不外传 */
const HISTORY_KIND = "assistant-history";
declareDocKind(HISTORY_KIND, { dir: "sessions/assistant", sealed: true });
const IDLE_MS = 7_200_000;
/** 历史一共留多少字、每条旧回答留多少字:历史每轮都要重发,留太多只是花钱 */
export const HISTORY_CHARS = 12_000;
export const HISTORY_REPLY_CHARS = 1_500;
const HISTORY_TURNS = 24;
const REPLY_CUT_NOTE = "……（这条回答较长，后面省略）";
const MAX_HISTORIES = 64;
type Turn = { role: string; text: string };
const busyName = (id: string) => `sessions/busy/assistant-${id}`;

async function loadHistory(dataRoot: string, id: string): Promise<Turn[] | null> {
  const doc = await userStore(dataRoot).docs.get(HISTORY_KIND, id);
  if (!doc || Date.now() - doc.updatedAt > IDLE_MS) return null;
  try {
    const turns = (JSON.parse(doc.body) as { turns?: unknown }).turns;
    return Array.isArray(turns) ? turns as Turn[] : null;
  } catch { return null; }
}

/** 清掉这个使用者空闲超时的历史;新开一个前,满了就淘汰最旧的空闲历史 */
async function reserveSlot(dataRoot: string, self: string): Promise<void> {
  const docs = userStore(dataRoot).docs;
  const coord = coordination(dataRoot);
  const now = Date.now();
  const live: { id: string; updatedAt: number }[] = [];
  for (const d of await docs.list(HISTORY_KIND)) {
    if (d.id === self) continue;
    if (now - d.updatedAt > IDLE_MS && !(await coord.held(busyName(d.id)))) await docs.remove(HISTORY_KIND, d.id);
    else live.push(d);
  }
  live.sort((a, b) => a.updatedAt - b.updatedAt);
  let count = live.length;
  for (const d of live) {
    if (count < MAX_HISTORIES) break;
    if (await coord.held(busyName(d.id))) continue;
    await docs.remove(HISTORY_KIND, d.id);
    count--;
  }
  if (count >= MAX_HISTORIES) throw new ChatError("chat_busy", "当前会话繁忙，请稍后重试");
}
/** 记进历史的回答只留开头,截断处写明 */
export const clipReply = (text: string): string => (text.length > HISTORY_REPLY_CHARS ? `${text.slice(0, HISTORY_REPLY_CHARS)}${REPLY_CUT_NOTE}` : text);

/** 历史限量:旧回答只留开头,超过条数或字数从最老的一问一答删起 */
export function boundHistory(turns: Turn[]): Turn[] {
  const out = turns.map((t) => (t.role === "assistant" ? { ...t, text: clipReply(t.text) } : t));
  while (out.length > 2 && (out.length > HISTORY_TURNS || JSON.stringify(out).length > HISTORY_CHARS)) out.splice(0, 2);
  return out;
}

/** Agent 对话的开发者指令(prompts/core/chat/assistant.md) */
export const assistantPrompt = (): string => renderPrompt("core.chat.assistant", { product_name: PRODUCT_NAME, number_gate_rule: NUMBER_GATE_RULE });

/**
 * 普通 Agent 的一轮:产品工具交给 chatSend(本机 Agent 走一次性 MCP 桥,模型 API 在本进程里调用),
 * 对话历史按「数据根 + 来源 + 资料范围 + 会话」隔离、限量存进使用者的数据存储;同一会话同一时刻只答一条(占位)。
 */
export async function assistantTurn(
  opts: Parameters<typeof chatSend>[0] & { tools: AssistantTool[]; sourceKey: string },
  req: Parameters<typeof chatSend>[1],
  complete: typeof chatSend = chatSend,
) {
  const session = req.session ?? "default";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(session)) throw new ChatError("bad_session", "非法会话名");
  if (typeof req.message !== "string") throw new ChatError("bad_message", "消息不能为空");
  const problem = chatLengthProblem(req.message);
  if (problem) throw new ChatError("bad_message", problem);
  const { question } = splitPageContext(req.message);
  const dataRoot = path.resolve(opts.dataRoot ?? loadProductConfig(opts.repoRoot, { env: process.env }).resolved.dataRoot);
  const key = crypto.createHash("sha256").update(JSON.stringify([opts.sourceKey, opts.reportSources ?? [], session])).digest("hex");
  const release = await coordination(dataRoot).tryHold(busyName(key));
  if (!release) throw new ChatError("chat_busy", "这个会话正在回答上一条消息");
  try {
    let turns = await loadHistory(dataRoot, key);
    if (!turns) { await reserveSlot(dataRoot, key); turns = []; }
    turns = boundHistory(turns);
    const { sourceKey: _sourceKey, ...chatOptions } = opts;
    const turn = await complete({
      ...chatOptions, persistent: false, timeoutMs: 600_000, maxMessage: MAX_WITH_PAGE,
      developerInstructions: assistantPrompt(), preambleText: "",
      // 走模型 API 时缺省少想、限制输出长度(调用方自己指定了就按调用方的)
      apiDefaults: opts.apiDefaults ?? { reasoningEffort: "low", maxTokens: 12_000 },
      history: turns.map((t) => ({ role: t.role === "assistant" ? "assistant" as const : "user" as const, text: t.text })),
    }, req);
    // 历史只记问题:页面数据每轮都会重新带上,记进去只会把历史挤满、把早先的对话挤掉。旧回答只留开头
    turns = boundHistory([...turns, { role: "user", text: question }, { role: "assistant", text: turn.reply }]);
    await userStore(dataRoot).docs.put(HISTORY_KIND, key, JSON.stringify({ turns }));
    return { ...turn, tool_activity: turn.tool_activity ?? [] };
  } finally {
    await release();
  }
}
