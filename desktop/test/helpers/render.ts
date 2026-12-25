// 界面行为测试的公共件：用 vite 的 SSR 把 .tsx 组件真正渲染成 HTML，再断言用户看得到什么。
// 只渲染首屏：useEffect 不会跑。要测「拿到数据以后」的样子，就把数据当 props 传给展示组件，
// 或者先往查询客户端里放好数据（`r.queryClient()` + `client.setQueryData`），再把它传给 `html(..., { client })`。
// 每次 html() 都包在 QueryClientProvider 里：没传客户端就用一个新的空客户端（查询停在「加载中」）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// react-router 要和组件用同一份实例，否则 MemoryRouter 里的 Link 会报「不在路由里」
const SSR = { ssr: { noExternal: ["react-router-dom", "react-router"], resolve: { conditions: ["module-sync", "node", "import", "development"] } } };

export interface Renderer {
  /** 按 desktop 根目录下的路径加载模块，如 "/src/verticals/finance/components/BacktestCharts.tsx" */
  load(path: string): Promise<Record<string, any>>;
  /** 把组件渲染成静态 HTML（包在 QueryClientProvider 里） */
  html<P extends object>(component: ComponentType<P>, props: P, options?: { client?: QueryClient }): string;
  /** 新建一个和组件同一份 TanStack Query 实例的客户端，测试里可以先 setQueryData 再渲染 */
  queryClient(): QueryClient;
}

type QueryClient = { setQueryData(key: readonly unknown[], data: unknown): unknown; getQueryData(key: readonly unknown[]): unknown; clear(): void };

export async function withRenderer<T>(fn: (r: Renderer) => Promise<T>): Promise<T> {
  // 每次用自己的临时缓存目录：不写 node_modules/.vite（工作树里 node_modules 常是主检出的软链，
  // 共用那份缓存会把正在运行的页面服务的预构建依赖弄乱）
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-render-"));
  const server = await createServer({ root: ROOT, cacheDir, logLevel: "error", appType: "custom", optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, ...SSR });
  try {
    // 查询层要和组件用同一份模块实例（同一个 React context），所以经 vite 加载
    const provider = await server.ssrLoadModule("/src/verticals/finance/lib/query/Provider.tsx");
    const client = await server.ssrLoadModule("/src/verticals/finance/lib/query/client.ts");
    return await fn({
      load: (path) => server.ssrLoadModule(path),
      html: (component, props, options) => {
        const own = options?.client ? null : client.createQueryClient();
        try {
          return renderToStaticMarkup(createElement(provider.QueryProvider, { client: options?.client ?? own }, createElement(component, props)));
        } finally {
          own?.clear(); // 自带过期时间的查询（分时、日 K 留 5 分钟）会留下计时器，不清掉测试进程要干等到点才退出
        }
      },
      queryClient: () => client.createQueryClient(),
    });
  } finally {
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'", "&nbsp;": " " };

/** HTML 里用户看得到的文字：去掉标签、还原转义、合并空白。断言文案用它，不受标签拆分和换行影响 */
export function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot|#x27|nbsp);/g, (m) => ENTITIES[m] ?? m).replace(/\s+/g, " ").trim();
}
