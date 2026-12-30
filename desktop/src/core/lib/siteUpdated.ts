/**
 * 页面开着的时候换过版本：旧页面第一次点进还没下过的那一页，要的旧文件已经没有了，只能看到出错页、自己点重新加载。
 *
 * 认出来是这种就替人重开：把这个地址的网页重新取一份，入口脚本的文件名（每次打包都不一样）和正开着的对不上，就是换过。
 * 对得上的是断网、服务器一时没回，重开也没用，照常显示出错页。
 * 同一个新版本在一个标签页里只重开一次：重开完还打不开的留给出错页说明，不来回刷新。
 */
const KEY = "askill-reopened-for";

const entryOf = (doc: Document): string | null => doc.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;

/** 换过版本就整页重开，返回 true；不是这种情况（或没法判断）返回 false */
export async function reopenIfUpdated(): Promise<boolean> {
  try {
    const res = await fetch(window.location.pathname, { cache: "no-store", headers: { Accept: "text/html" }, signal: AbortSignal.timeout(5000) });
    const latest = res.ok ? entryOf(new DOMParser().parseFromString(await res.text(), "text/html")) : null;
    if (!latest || latest === entryOf(document) || sessionStorage.getItem(KEY) === latest) return false;
    sessionStorage.setItem(KEY, latest);
  } catch { return false; } // 断网、等太久，或这个浏览器不让存
  window.location.reload();
  return true;
}
