import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { router } from "./verticals/finance/router";
import { PRODUCT_NAME } from "./verticals/finance/lib/brand";
import { QueryProvider } from "./verticals/finance/lib/query/Provider";
import { prefetchRoutes } from "./verticals/finance/lib/routePrefetch";
import { hydrateLastSeen } from "./verticals/finance/lib/query/lastSeen";

document.title = PRODUCT_NAME;
const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
// 先把浏览器记住的上一次读数读进内存（IndexedDB，最多等 400ms），页面一画出来就有数
void hydrateLastSeen().then(() => {
  createRoot(root).render(<StrictMode><QueryProvider><RouterProvider router={router} /></QueryProvider></StrictMode>);
  // 空闲时先把各页面的代码取下来，换页不用等（lib/routePrefetch.ts）
  if (import.meta.env.PROD) void prefetchRoutes(router.routes);
});
