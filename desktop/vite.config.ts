import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, isFileLoadingAllowed, normalizePath, type Plugin, type ProxyOptions } from "vite";
import { apiTokenPath } from "./vite-token";
import { remoteAccessMiddlewares } from "./remote-access";
import { exposureFrom, gateTokenFor, isLocalClient, listenHost, sessionSecretFor } from "./access-mode";
import { API_PORT, UI_PORT } from "./src/verticals/finance/lib/brand";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
// 对外暴露方式只在 access-mode.ts 判一次:local(只听回环)/ lan(VRA_LAN=1,上游 #34)/ remote(scripts/start --remote)。
// 远程模式:先打包,再由 vite preview 对外,每个请求都要过访问口令(见 remote-access.ts),不把开发服务器暴露到公网。
// 局域网模式:同样过访问口令门(以前零鉴权,同一 Wi-Fi 的人即可读写全部数据);本机回环来的请求不需要口令。
const exposure = exposureFrom(process.env);
const lan = exposure === "lan";
const remote = exposure === "remote";
const gateToken = gateTokenFor(exposure, repoRoot, process.env);
// 远程 / 局域网模式口令缺失或不合格:remoteAccessMiddlewares 当场报错,绝不起一个没门的对外页面
const remoteGate = exposure !== "local" ? remoteAccessMiddlewares(gateToken, {
  publicUrl: process.env.VRA_PUBLIC_URL || null,
  sessionSecret: sessionSecretFor(repoRoot, process.env),
  allowLoopback: lan,
}) : [];

/** 启动器选好的端口经环境变量传进来（见 orchestrator/src/startup_ports.ts）；没给就用 brand 里的默认端口 */
function envPort(name: string, fallback: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || n < 1 || n > 65535) throw new Error(`${name} 要填 1–65535 之间的整数，现在是「${raw}」`);
  return n;
}
const uiPort = envPort("VRA_UI_PORT", UI_PORT);
const apiPort = envPort("VRA_API_PORT", API_PORT);

/**
 * 开发期鉴权:**Bearer token 只留在 Vite 进程里,不进浏览器**。
 * 前端一律打 `/api/*`(同源、无凭据),由这里补 Authorization 头转发到本机编排器 API。
 * 🔴 每次请求都重读 token 文件 —— API 重启会换 token(api.ts:resolveToken),
 *    缓存住就会在"看着还开着"的情况下整站 401,而且要重启前端才好,极难排查。
 *    文件是本机几十字节,重读的代价可以忽略。
 */
function apiToken(): string {
  const fromEnv = process.env.VRA_API_TOKEN;
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  const file = apiTokenPath(repoRoot);
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return t;
  } catch {
    /* 缺失时不补头,后端会以 401 明确拒绝,好过在这里静默放行 */
  }
  return "";
}

const apiProxy: Record<string, ProxyOptions> = {
  "/api": {
    target: `http://127.0.0.1:${apiPort}`,
    changeOrigin: false,
    rewrite: (p) => p.replace(/^\/api/, ""),
    configure(proxy) {
      proxy.on("proxyReq", (proxyReq, req) => {
        // 不是本机用户(远程模式的全部请求、局域网模式下非回环来的请求):告诉后端,本机专用操作一律拒绝
        if (!isLocalClient(exposure, req)) proxyReq.setHeader("x-askill-remote", "1");
        // LAN / 远程请求已经通过前置同源检查，此处才归一化为后端认可的回环 Origin。
        if (exposure !== "local") proxyReq.setHeader("origin", `http://127.0.0.1:${uiPort}`);
        // 访问 cookie 只给页面服务器看，不往后端带。
        if (exposure !== "local") proxyReq.removeHeader("cookie");
        const token = apiToken();
        if (token) proxyReq.setHeader("Authorization", `Bearer ${token}`);
        // 后端 crossSiteReject 只接受本机 Origin;浏览器带的是 127.0.0.1:<页面端口>,本机、放行。
      });
      proxy.on("error", (err, _req, res) => {
        // 默认错误页是一段 HTML,前端 res.json() 会炸在"Unexpected token <",把真正原因埋掉
        const msg = /ECONNREFUSED/.test(String(err))
          ? "本机服务没有启动或已经关闭。请按页面提示重新启动。"
          : `代理失败:${err.message}`;
        if ("writeHead" in res && !res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "api_unreachable", message: msg }));
        }
      });
    },
  },
};

// Vite 6 会在监听端口之前递归索引 public。只读顶层入口，具体档案按请求读取。
function onDemandPublic(): Plugin {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".jsonl": "application/x-ndjson", ".md": "text/markdown; charset=utf-8",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".svg": "image/svg+xml", ".webp": "image/webp", ".gif": "image/gif",
    ".css": "text/css", ".js": "text/javascript", ".pdf": "application/pdf",
  };
  return {
    name: "vra-on-demand-public",
    config(_, { command, isPreview }) {
      if (command === "serve" && !isPreview) return { publicDir: false };
    },
    configureServer(server) {
      const publicDir = path.join(server.config.root, "public");
      const root = fs.realpathSync(publicDir);
      const entries = new Set(fs.readdirSync(root));
      // post 钩子保留 Vite 自身的 Host、CORS 以及工作台的远程访问守卫。SPA 可能已改写 req.url。
      return () => server.middlewares.use(async (req, res, next) => {
        const pathname = (req.originalUrl ?? req.url ?? "").split("?", 1)[0] ?? "";
        if (!pathname.startsWith("/") || (req.method !== "GET" && req.method !== "HEAD")) return next();
        let parts: string[];
        try { parts = decodeURIComponent(pathname.slice(1)).split("/"); } catch { return next(); }
        if (!parts[0] || !entries.has(parts[0])) return next();
        if (parts.some(part => !part || part.startsWith(".") || /[\\:\x00-\x1f]/.test(part))) {
          res.writeHead(404).end();
          return;
        }
        try {
          const file = await fs.promises.realpath(path.join(root, ...parts));
          const relative = path.relative(root, file);
          // 包含关系用真实路径判（挡住指向 public 外的软链）；Vite 的 fs.allow 只按配置里的路径字面解析、不展开软链，
          // 所以放行名单要拿 public 在配置根下的同一位置去比。否则仓库在软链目录下（如 macOS 的 /var → /private/var）时档案全部 404。
          if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)
            || !isFileLoadingAllowed(server.config, normalizePath(path.join(publicDir, relative)))) {
            res.writeHead(404).end();
            return;
          }
          const stat = await fs.promises.stat(file);
          if (!stat.isFile()) { res.writeHead(404).end(); return; }
          const etag = `W/"${stat.size}-${stat.mtimeMs}"`;
          res.setHeader("ETag", etag);
          res.setHeader("Cache-Control", "no-cache");
          if (req.headers["if-none-match"] === etag) { res.writeHead(304).end(); return; }
          res.setHeader("Content-Type", types[path.extname(file).toLowerCase()] ?? "application/octet-stream");
          res.setHeader("Content-Length", stat.size);
          if (req.method === "HEAD") { res.end(); return; }
          const stream = fs.createReadStream(file);
          res.once("close", () => stream.destroy());
          stream.on("error", err => res.destroy(err)).pipe(res);
        } catch (err) {
          if (["ENOENT", "ENOTDIR", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) {
            res.writeHead(404).end();
          } else next(err);
        }
      });
    },
  };
}

/**
 * 旧手机认不出正则里的「往回看」（iOS 16.3 和更早），成品里只要有一处，载入那个文件的页面就整页起不来。
 * 自己的代码不写（src/core/lib/notAfter.ts）；remark-gfm 认邮箱的那条带着，它后面本来就会再核一遍前一个字，去掉结果不变。
 * 成品里再查一遍，还有就不让打包成功：哪个库升级后又带进来，当场就知道。
 */
function noLookBehind(): Plugin {
  return {
    name: "vra-no-look-behind",
    transform(code, id) {
      return id.includes("/mdast-util-gfm-autolink-literal/lib/index.js") ? { code: code.replace("(?<=^|\\s|\\p{P}|\\p{S})", ""), map: null } : null;
    },
    generateBundle(_, bundle) {
      const bad = Object.values(bundle).filter((f) => f.type === "chunk" && /\(\?<[!=]/.test(f.code)).map((f) => f.fileName);
      if (bad.length) this.error(`正则里有旧手机不认的「往回看」，会让整页打不开：${bad.join("、")}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), onDemandPublic(), noLookBehind(), {
    name: "vra-remote-access",
    // 直接在钩子里 use 的中间件排在 Vite 自己的静态文件与代理之前：没过口令什么都拿不到。
    configurePreviewServer(server) { for (const m of remoteGate) server.middlewares.use(m); },
    configureServer(server) { for (const m of remoteGate) server.middlewares.use(m); },
  }, {
    name: "vra-lan-origin-guard",
    configureServer(server) {
      if (!lan) return;
      // 在 Vite 代理（自动附加后端 token）之前拒绝跨站浏览器请求。
      // 不能无条件改 Origin：非安全 HTTP 上浏览器可能不发送 Sec-Fetch-Site。
      server.middlewares.use((req, res, next) => {
        const origin = req.headers.origin;
        const site = req.headers["sec-fetch-site"];
        const sameOrigin = `${server.config.server.https ? "https" : "http"}://${req.headers.host}`;
        if ((origin !== undefined && origin !== sameOrigin)
          || (site !== undefined && site !== "same-origin" && site !== "none")) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "forbidden_origin", message: "请从工作台自身页面发起请求。" }));
          return;
        }
        next();
      });
    },
  }],
  // 🔴 `@` 指向**垂类包**而不是 src:上游 UI 里写的是 `@/components`、`@/lib`、`@/data`,
  //    我们把它整套放进 verticals/finance/,别名这么指,上游代码一行都不用改。
  resolve: { alias: { "@": path.resolve(here, "src/verticals/finance") } },
  build: { rollupOptions: { output: {
    // 路由、查询库和几处共用的小模块合在一块；不改名的话，打包工具会随手拿其中一个小文件的名字当它的名字，看体积时认错
    chunkFileNames: (chunk) => !chunk.isDynamicEntry && chunk.moduleIds.some((id) => id.includes("/node_modules/react-router/")) ? "assets/base-[hash].js" : "assets/[name]-[hash].js",
  } } },
  // 原帖 HTML 是静态史料，首次启动只需从工作台入口发现前端依赖。
  optimizeDeps: { entries: ["index.html"] },
  server: {
    watch: { ignored: ["**/public", "**/public/**"] },
    fs: { allow: [here, path.join(repoRoot, "orchestrator/src/finance/market_symbol.ts"), path.join(repoRoot, "orchestrator/src/finance/readContestDay.js"), path.join(repoRoot, "orchestrator/src/finance/player_digest.ts"),
      path.join(repoRoot, "orchestrator/src/finance/contest_page_script.ts"),
      // 交易日志的导入复盘、个人报告与服务端共用同一套取整和求和（journal/importReviewModel.ts、tradeProfile.ts）
      path.join(repoRoot, "orchestrator/src/finance/journal/num.ts")] },
    // 🔴 必须写死 IPv4:默认 localhost 在本机解析成 [::1],而后端绑的是 127.0.0.1,对不上会 502
    host: listenHost(exposure, "dev"),
    port: uiPort,
    // 端口由启动器先选好（默认见 brand，被占时它换好再传进来），打开的就是这个地址；
    // 这里被占用时必须明确失败，不能静默漂到下一个端口让用户看到旧页面。
    strictPort: true,
    proxy: apiProxy,
  },
  // 远程访问模式(startup.ts 先 vite build 再 vite preview)和打包好的页面(--prebuilt / 免安装包)用。
  preview: {
    host: listenHost(exposure, "preview"),
    port: uiPort,
    strictPort: true,
    // 云平台分配的公网域名事先不知道；放行任意 Host，靠上面的访问口令把门(没口令连页面都拿不到)。
    allowedHosts: remote ? true : [],
    proxy: apiProxy,
  },
});
