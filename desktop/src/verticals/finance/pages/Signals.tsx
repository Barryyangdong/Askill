import { Navigate } from "react-router-dom";

/**
 * 「产业信号」独立页已撤。它唯一的栏目 GPU 租金先并进「产业链 · AI 算力」，2026-12-17 又因来源都没了整路撤掉。
 * 旧地址 /signals、/signals/gpu-rent（收藏、AI 回答里的链接）落到 AI 算力板块，那里写明撤掉的原因，不留死链。
 */
export function Signals() {
  return <Navigate replace to="/sectors/ai-computing" />;
}
