/**
 * 开源音色(语音合成)接口:状态、下载模型、本机合成、给浏览器合成用的模型文件。实现见 ../voice_tts.ts。
 * - GET  /voice-tts             状态(合成方式、模型齐没齐、下载进度、可选音色、来源与许可证)
 * - POST /voice-tts/prepare     开始下载模型(固定版本、校验 sha256);马上返回状态
 * - POST /voice-tts/speak       {voice, text} → audio/wav(本机合成,按文字缓存;文字放请求体里,不进地址和日志)
 * - GET  /voice-tts/files/:name 浏览器合成要的模型和运行库文件(白名单)
 */
import fs from "node:fs";
import type { Hono } from "hono";
import { handled, jsonBody, on, reply, type ApiEnv } from "../http/router.ts";
import { sendBytes, sendStream } from "../http/respond.ts";
import { VoiceTtsError, prepareVoiceTts, speakVoiceTts, voiceTtsFile, voiceTtsStatus } from "../voice_tts.ts";
import type { RouteDeps } from "./deps.ts";

export function voiceRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  on(app, "GET", "/voice-tts", async (c) => reply(c, 200, await voiceTtsStatus(ctx)));
  on(app, "POST", "/voice-tts/prepare", async (c) => reply(c, 200, await prepareVoiceTts(ctx)));
  on(app, "POST", "/voice-tts/speak", jsonBody({ limit: 4096 }), async (c) => {
    try {
      const file = await speakVoiceTts(ctx, c.var.body.voice, c.var.body.text);
      sendBytes(c.env.outgoing, fs.readFileSync(file), "audio/wav");
      return handled();
    } catch (e) {
      if (e instanceof VoiceTtsError) return reply(c, e.code === "bad_voice" || e.code === "empty_text" ? 400 : 409, { error: e.message, code: e.code });
      return reply(c, 500, { error: e instanceof Error ? e.message : String(e), code: "tts_failed" });
    }
  });
  on(app, "GET", "/voice-tts/files/:name", (c) => {
    let name = "";
    try { name = decodeURIComponent(c.var.parts[2] ?? ""); } catch { /* 坏的转义当没有这个文件 */ }
    const hit = voiceTtsFile(ctx, name);
    if (!hit) return reply(c, 404, { error: "not found" });
    sendStream(c.env.outgoing, hit.file, hit.type);
    return handled();
  });
}
