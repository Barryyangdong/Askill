import { chatSend } from "./chat.ts";
import { NUMBER_GATE_RULE } from "./number_gate.ts";
import { MAX_WITH_PAGE } from "./page_context.ts";
import { renderPrompt } from "./prompt_catalog.ts";

/** 轻量对话的开发者指令;按指定结构返回时换成结构化那份(prompts/core/chat/) */
export const lightPrompt = (structured: boolean): string => structured
  ? renderPrompt("core.chat.light-structured")
  : renderPrompt("core.chat.light", { number_gate_rule: NUMBER_GATE_RULE });

/** 沿用所选大脑(本机订阅 Agent 或模型 API),但不挂任何产品工具、不起长流程。 */
export async function lightChatTurn(
  opts: Pick<Parameters<typeof chatSend>[0], "repoRoot" | "dataRoot" | "python" | "signal" | "contextText" | "reportSources" | "numberGate" | "outputSchema" | "timeoutMs" | "skipGate" | "thinkingEnabled" | "reasoningEffort" | "maxTokens" | "modelApiEffort">,
  req: Parameters<typeof chatSend>[1],
  complete: typeof chatSend = chatSend,
) {
  const response=await complete({
    // 带页面数据的消息与 Agent 路径同一个上限(长度在服务层先查过)
    // 轻任务照着给的材料写,模型 API 不要思考过程(它按输出计费、比成品长得多);确实要多想的调用方自己给档位。
    // 只改模型 API 的档位:本机 CLI 大脑照旧按使用者自己的设置
    ...(opts.thinkingEnabled === undefined && !opts.reasoningEffort && !opts.modelApiEffort ? { modelApiEffort: "none" as const } : {}),
    ...opts, tools: undefined, persistent: false, timeoutMs: opts.timeoutMs ?? 120_000, maxMessage: MAX_WITH_PAGE,
    preambleText: "", developerInstructions: lightPrompt(opts.outputSchema !== undefined),
  }, req);
  // Some WorkBuddy versions place the native StructuredOutput tool input under
  // a sole "data" key. Keep a caller's own schema with a "data" field intact.
  const schema=opts.outputSchema as {type?:unknown;properties?:Record<string,unknown>} | undefined;
  if (req.llm?.provider==="cli-codebuddy" && schema?.type==="object" && schema.properties && !Object.hasOwn(schema.properties,"data")) {
    try {
      const envelope:unknown=JSON.parse(response.reply);
      if (envelope && typeof envelope==="object" && Object.keys(envelope).length===1 && "data" in envelope &&
        envelope.data && typeof envelope.data==="object" && !Array.isArray(envelope.data)) {
        return {...response,reply:JSON.stringify(envelope.data)};
      }
    } catch { /* The consumer reports malformed or ungrounded output. */ }
  }
  return response;
}
