// 关掉以后留一小会儿做淡出（core/lib/useLingering.ts）：在真浏览器里看，关的那一刻里面的内容没有被拆掉重装。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {createServer} from "vite";

const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && fs.existsSync(p));

const PAGE = `<!doctype html><div id="root"></div><script type="module">
import React from "react";
import {flushSync} from "react-dom";
import {createRoot} from "react-dom/client";
import {useLingering} from "/src/core/lib/useLingering.ts";
window.mounts = 0; window.gaps = 0;
function Body({name}) { React.useLayoutEffect(() => { window.mounts += 1; }, []); return React.createElement("p", {id: "body"}, name); }
function Probe() {
  const [current, set] = React.useState(null);
  window.show = value => flushSync(() => set(value));
  const shown = useLingering(current, 140);
  // 每次提交以后看一眼：刚关掉（上一次有、这一次没有）时画面上不能是空的
  const before = React.useRef(null);
  React.useLayoutEffect(() => { if (before.current && !current && !document.getElementById("box")) window.gaps += 1; before.current = current; });
  if (!shown) return null;
  return React.createElement("aside", {id: "box", "data-leaving": current ? undefined : ""}, React.createElement(Body, {key: shown, name: shown}));
}
window.read = () => {
  const box = document.getElementById("box");
  return { text: box?.textContent ?? null, leaving: box?.hasAttribute("data-leaving") ?? false, mounts: window.mounts, gaps: window.gaps };
};
createRoot(document.getElementById("root")).render(React.createElement(Probe));
</script>`;

test("关掉以后留一小会儿：接着画原来那一块，不先拆掉再装回来；到点才没有；中途又打开就不走了", {skip: !chrome, timeout: 120_000}, async t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "askill-lingering-"));
  const server = await createServer({root, cacheDir: path.join(tmp, "vite"), logLevel: "error",
    server: {host: "127.0.0.1", port: 0, strictPort: false, hmr: false, open: false}, plugins: [{
      name: "lingering-test-page",
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url?.split("?")[0] !== "/lingering") return next();
          vite.transformIndexHtml("/lingering", PAGE).then(body => { res.setHeader("Content-Type", "text/html"); res.end(body); }).catch(next);
        });
      },
    }]});
  const {chromium} = createRequire(new URL("../../orchestrator/package.json", import.meta.url))("playwright-core");
  let browser;
  try {
    browser = await chromium.launch({executablePath: chrome, headless: true, chromiumSandbox: true});
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address === "object");
    const page = await browser.newPage();
    page.on("pageerror", error => t.diagnostic(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/lingering`);
    await page.waitForFunction(() => typeof (window as unknown as { show?: unknown }).show === "function");
    const read = () => page.evaluate(() => (window as unknown as { read: () => unknown }).read());
    // 改完在同一拍里就读：隔一趟再读，电脑忙时淡出那 140 毫秒可能已经过完了
    const show = (v: string | null) => page.evaluate((value) => {
      const w = window as unknown as { show: (v: string | null) => void; read: () => unknown };
      w.show(value);
      return w.read();
    }, v);

    assert.deepEqual(await read(), { text: null, leaving: false, mounts: 0, gaps: 0 });
    assert.deepEqual(await show("甲"), { text: "甲", leaving: false, mounts: 1, gaps: 0 });
    // 关：同一块内容还在（没有重装），标着正在走
    assert.deepEqual(await show(null), { text: "甲", leaving: true, mounts: 1, gaps: 0 }, "关的那一刻不拆不装");
    await page.waitForFunction(() => !document.getElementById("box"), undefined, { timeout: 10_000 });
    assert.deepEqual(await read(), { text: null, leaving: false, mounts: 1, gaps: 0 }, "到点才没有，期间没有重装过");
    // 关到一半又打开另一个：马上是新的，旧的那一段不会过一会儿把它带走
    await show("甲");
    await show(null);
    assert.deepEqual(await show("乙"), { text: "乙", leaving: false, mounts: 3, gaps: 0 });
    await page.waitForTimeout(260);
    assert.deepEqual(await read(), { text: "乙", leaving: false, mounts: 3, gaps: 0 }, "新的不会被旧的那段淡出带走");
    // 直接从一个换成另一个：不经过「走」
    assert.deepEqual(await show("丙"), { text: "丙", leaving: false, mounts: 4, gaps: 0 });
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
