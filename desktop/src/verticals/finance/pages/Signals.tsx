import { Navigate } from "react-router-dom";

/**
 * 「产业信号」独立页已撤：唯一的小栏目 GPU 租金是 AI 算力的产业事实，并进「产业链 · AI 算力」的「产业信号」视图。
 * 旧地址 /signals、/signals/gpu-rent（收藏、AI 回答里的链接）跳过去，不留死链。
 */
export function Signals() {
  return <Navigate replace to="/sectors/ai-computing?view=signal" />;
}
