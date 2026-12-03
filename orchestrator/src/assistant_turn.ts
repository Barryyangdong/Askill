import crypto from "node:crypto";
import { chatSend, ChatError } from "./chat.ts";
import type { AssistantTool } from "./assistant_bridge.ts";
import { NUMBER_GATE_RULE } from "./number_gate.ts";
import { chatLengthProblem, MAX_WITH_PAGE, splitPageContext } from "./page_context.ts";
import { PRODUCT_NAME } from "./brand.ts";
import { renderPrompt } from "./prompt_catalog.ts";

const history = new Map<string, { turns: { role: string; text: string }[]; used: number; busy: boolean }>();
/** Agent 对话的开发者指令(prompts/core/chat/assistant.md) */
export const assistantPrompt = (): string => renderPrompt("core.chat.assistant", { product_name: PRODUCT_NAME, number_gate_rule: NUMBER_GATE_RULE });

/**
 * 普通 Agent 的一轮:产品工具交给 chatSend(本机 Agent 走一次性 MCP 桥,模型 API 在本进程里调用),
 * 对话历史在这里按「数据根 + 来源 + 资料范围 + 会话」隔离、限量保存。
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
  const key = crypto.createHash("sha256").update(JSON.stringify([opts.dataRoot, opts.sourceKey, opts.reportSources ?? [], session])).digest("hex");
  for (const [k, v] of history) if (!v.busy && Date.now() - v.used > 7_200_000) history.delete(k);
  let previous = history.get(key);
  if (previous?.busy) throw new ChatError("chat_busy", "这个会话正在回答上一条消息");
  if (!previous) {
    if (history.size >= 64) {
      const oldest = [...history.entries()].filter(([, v]) => !v.busy).sort((a, b) => a[1].used - b[1].used)[0];
      if (!oldest) throw new ChatError("chat_busy", "当前会话繁忙，请稍后重试");
      history.delete(oldest[0]);
    }
    previous = { turns: [], used: Date.now(), busy: false };
    history.set(key, previous);
  }
  previous.busy = true;
  try {
    const { sourceKey: _sourceKey, ...chatOptions } = opts;
    const turn = await complete({
      ...chatOptions, persistent: false, timeoutMs: 600_000, maxMessage: MAX_WITH_PAGE,
      developerInstructions: assistantPrompt(), preambleText: "",
      contextText: [opts.contextText ?? "", previous.turns.length ? `【历史对话，仅作上下文】\n${JSON.stringify(previous.turns)}` : ""].filter(Boolean).join("\n\n"),
    }, req);
    // 历史只记问题:页面数据每轮都会重新带上,记进去只会把历史挤满、把早先的对话挤掉
    previous.turns.push({ role: "user", text: question }, { role: "assistant", text: turn.reply });
    while (previous.turns.length > 24 || JSON.stringify(previous.turns).length > 32_000) previous.turns.splice(0, 2);
    return { ...turn, tool_activity: turn.tool_activity ?? [] };
  } finally {
    previous.busy = false;
    previous.used = Date.now();
  }
}
