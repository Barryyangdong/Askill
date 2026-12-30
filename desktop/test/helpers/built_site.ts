// 在真浏览器里打开打包好的页面（desktop/dist）：接口由测试自己接（page.route），这里只发页面和静态文件。
// 没装 Chrome 或没打包过时 `ready` 是 false，用它跳过。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && fs.existsSync(p));
const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
const INDEX = path.join(DIST, "index.html");
export const ready = !!chrome && fs.existsSync(INDEX);

const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

/** 起页面服务和无界面浏览器，跑完一起关掉。browser 是 playwright-core 的，没有它的类型声明 */
export async function withBuiltSite(run: (site: { base: string; browser: any }) => Promise<void>): Promise<void> {
  const html = fs.readFileSync(INDEX, "utf8");
  const server = http.createServer((req, res) => {
    const file = path.join(DIST, path.normalize(decodeURIComponent((req.url ?? "/").split("?")[0]!)));
    if (file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile() && !file.endsWith(".html")) {
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" }); res.end(fs.readFileSync(file)); return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(html);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { chromium } = createRequire(new URL("../../../orchestrator/package.json", import.meta.url))("playwright-core");
  const browser = await chromium.launch({ executablePath: chrome, headless: true, chromiumSandbox: true });
  try {
    await run({ base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, browser });
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
