/**
 * 服务端状态层：全站共用一个 TanStack Query 客户端。
 *
 * 默认值按「本机工作台」定：
 * - 切回标签页 / 网络恢复不自动重取（盯盘等需要实时的地方自己设 refetchInterval，避免回到页面时一齐重取形成请求尖峰）；
 * - 只给幂等读取重试一次，且只在连不上 / 网关类错误时重试（4xx、业务错误、用户取消都不重试，原文报给页面）；
 * - 写操作（useMutation）一律不重试；
 * - 默认 30 秒内算新鲜；行情、复盘等按数据种类在各自的 queryOptions 里另给 staleTime。
 */
import { isServer, QueryClient } from "@tanstack/react-query";
import { ApiError, onBackendWrite } from "../backend.ts";
import { queryKeys } from "./keys.ts";

/** 被用户取消（换日子、离开页面）的请求不算失败 */
export function isAbort(error: unknown): boolean {
  return error instanceof DOMException ? error.name === "AbortError" : (error as { name?: unknown } | null)?.name === "AbortError";
}

/** 只对「连不上 / 本机服务暂时没回」重试一次；业务错误原样交给页面 */
export function retryable(error: unknown): boolean {
  if (isAbort(error)) return false;
  if (error instanceof ApiError) return error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504;
  return false;
}

/** 给页面看的报错文字：和以前各处手写的 `e instanceof Error ? e.message : String(e)` 一致 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // 服务端渲染（测试）里不留定时器；浏览器里离开页面后半小时内回来仍可直接用
        gcTime: isServer ? Infinity : 30 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: (failures, error) => failures < 1 && retryable(error),
        retryDelay: 1_000,
      },
      mutations: { retry: false },
    },
  });
}

/** 全站唯一的客户端：组件经 QueryClientProvider 拿到它；取数函数（loadEmotion 等非组件代码）直接用 */
export const queryClient = createQueryClient();

/**
 * 写个人数据的接口（台账、自选、持仓、交易日志、观察条件、提醒、研究归档……）成功以后：
 * 个人（own）的缓存和几份跟着写动作变的内容（研究归档、游资人物与圆桌）标成过期，不当场重取（写的那页自己用回包换掉）；
 * 别的页面下次打开先摆旧的、再取新的。kb 里别的（如游资研判，重取要花 AI）不动。
 */
const PERSONAL_WRITE = /^\/(ledger|notify\/|runs\/|research|debate|import|reports|preferences|mentors|view\/(watchlist|observation_checks|journal|holdings|va_import|shortline_verify|player_|plan_review))/;
const KB_FOLLOWS_WRITES = ["runs", "mentor-load", "mentor-board"] as const;
export function markPersonalStale(client: QueryClient, path: string): void {
  if (!PERSONAL_WRITE.test(path)) return;
  void client.invalidateQueries({ queryKey: queryKeys.own.all, refetchType: "none" });
  for (const name of KB_FOLLOWS_WRITES) void client.invalidateQueries({ queryKey: queryKeys.kb.any(name), refetchType: "none" });
}
onBackendWrite((path) => markPersonalStale(queryClient, path));
