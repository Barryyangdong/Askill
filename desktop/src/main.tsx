// 旧手机、旧浏览器缺的几样先补上，要排在最前
import "./core/lib/oldBrowser";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { router } from "./verticals/finance/router";
import { PRODUCT_NAME } from "./verticals/finance/lib/brand";
import { QueryProvider } from "./verticals/finance/lib/query/Provider";
import { COMMON_PAGES, prefetchRoutes, setRouteTable } from "./verticals/finance/lib/routePrefetch";
import { hydrateLastSeen } from "./verticals/finance/lib/query/lastSeen";
import { whenIdle } from "./verticals/finance/lib/query/idle";

document.title = PRODUCT_NAME;
const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
// 先把浏览器记住的上一次读数读进内存（IndexedDB，最多等 400ms），页面一画出来就有数
void hydrateLastSeen().then(() => {
  // 悬停导航入口时按地址取那一页的代码（lib/pagePrefetch.ts）
  setRouteTable(router.routes);
  createRoot(root).render(<StrictMode><QueryProvider><RouterProvider router={router} /></QueryProvider></StrictMode>);
  // 空闲时先把常用那几页的代码取下来，换页不用等（lib/routePrefetch.ts）；开发服务器取一页要现编译，不做
  if (import.meta.env.PROD) void prefetchRoutes(COMMON_PAGES);
  // 空闲时把搜索要用的名单取好（记在浏览器里的那份当场就能用），敲字时在本机匹配、不等网络（lib/useSymbolSuggest.ts）
  whenIdle(() => { void import("./verticals/finance/lib/useSymbolSuggest").then((m) => m.loadSymbolIndex()); });
});
