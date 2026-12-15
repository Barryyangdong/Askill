/**
 * 各页的公开读数预取登记（框架见 lib/pagePrefetch.ts）。一页一行；预取函数放在页面自己的文件里导出，
 * 用 fromModule 懒加载（取预取函数时顺带取下那一页的代码，不把页面代码打进首屏）。
 * 只登记全市场公开读数；个人数据（持仓、自选、台账、模式、资料）不登记——登记了也会被 publicOnly 拦下。
 */
import { fromModule, registerNeighbors, registerPagePrefetch } from "./pagePrefetch";

const review = () => import("./reviewPrefetch");

registerPagePrefetch("/shortline", fromModule(review, m => m.prefetchReviewToday));
registerPagePrefetch("/shortline/themes", fromModule(review, m => m.prefetchThemes));
registerPagePrefetch("/shortline/history", fromModule(review, m => m.prefetchStats));
registerPagePrefetch("/shortline/review", fromModule(review, m => m.prefetchReviewDay));

// 进复盘任何一页，空闲时顺手把题材、历史与统计取上
for (const path of ["/shortline", "/shortline/themes", "/shortline/review", "/shortline/history"]) {
  registerNeighbors(path, ["/shortline/themes", "/shortline/history"]);
}
