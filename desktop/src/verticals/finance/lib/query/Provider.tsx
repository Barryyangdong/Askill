import { lazy, Suspense, type ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { queryClient } from "./client.ts";

// Devtools 只在开发构建里、且本机手动打开（localStorage askill-query-devtools = 1）时加载：
// 日常用的也是开发服务器，默认挂着的那颗圆形按钮会压在侧栏左下角。正式打包时这段连同依赖一起被摇掉
const devtoolsWanted = () => { try { return window.localStorage.getItem("askill-query-devtools") === "1"; } catch { return false; } };
const Devtools = import.meta.env?.DEV && typeof window !== "undefined" && devtoolsWanted()
  ? lazy(() => import("@tanstack/react-query-devtools").then(m => ({ default: m.ReactQueryDevtools })))
  : null;

/** 应用根：全站共用一个查询客户端（测试里可以传自己的） */
export function QueryProvider({ children, client = queryClient }: { children: ReactNode; client?: QueryClient }) {
  return (
    <QueryClientProvider client={client}>
      {children}
      {Devtools && <Suspense fallback={null}><Devtools buttonPosition="bottom-right" /></Suspense>}
    </QueryClientProvider>
  );
}
