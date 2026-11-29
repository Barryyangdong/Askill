/** Check the UI and its authenticated API proxy without exposing the bearer token. */
import fs from "node:fs";
import path from "node:path";
import { readConfiguredDataRoot, resolveDataRoot } from "./data_root.ts";
import { fileURLToPath } from "node:url";

import { UI_PORT } from "./brand.ts";

export async function productUiReady(baseUrl = `http://127.0.0.1:${UI_PORT}`, timeoutMs = 1_000): Promise<boolean> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const [ui, api] = await Promise.all([
      fetch(`${baseUrl}/`, { signal, redirect: "error" }), fetch(`${baseUrl}/api/health`, { signal, redirect: "error" }),
    ]);
    if (!ui.ok || !api.ok || !ui.headers.get("content-type")?.includes("text/html")) return false;
    const [html, health] = await Promise.all([ui.text(), api.json()]);
    return /<div\b[^>]*\bid=["']root["']/.test(html) && health?.ok === true &&
      typeof health.version === "string" && health.version.length > 0;
  } catch {
    return false;
  }
}

/** Follow aliases on both sides. Compare the directory itself so two installations
 * sharing a configuration file and a data root still remain distinct. */
function sameDirectory(candidate: unknown, expected: string) {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return false;
  if (process.platform === "win32") {
    const root = path.parse(candidate).root;
    // Do not open an unsolicited network share named by another process on the port.
    if (!/^[a-z]:[\\/]$/i.test(root) && root.toLowerCase() !== path.parse(expected).root.toLowerCase()) return false;
  }
  try {
    const a = fs.statSync(candidate, {bigint: true}), b = fs.statSync(expected, {bigint: true});
    if (!a.isDirectory() || !b.isDirectory()) return false;
    if (a.ino && b.ino) return a.dev === b.dev && a.ino === b.ino;
    return fs.realpathSync.native(candidate) === fs.realpathSync.native(expected);
  } catch { return false; }
}

/** Reuse an occupied UI only when its API identifies this installation and data directory. */
export async function sameProductWorkspace(baseUrl: string, repoRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  try {
    const response = await fetch(baseUrl + "/api/product", {
      signal: AbortSignal.timeout(1500), redirect: "error",
    });
    if (!response.ok) return false;
    const info = await response.json();
    return Array.isArray(info?.sources)
      && fs.statSync(path.join(repoRoot, "vibe-research.config.json")).isFile()
      && info.sources.some((source: unknown) => typeof source === "string" && path.isAbsolute(source)
        && path.basename(source) === "vibe-research.config.json" && sameDirectory(path.dirname(source), repoRoot))
      && sameDirectory(info.paths?.data_root, resolveDataRoot(repoRoot, readConfiguredDataRoot(repoRoot), env));
  } catch { return false; }
}

// Windows 启动器用:页面端口由它选好后经 VRA_UI_PORT 传进来(默认 UI_PORT)。
// 按真实路径比:仓库在符号链接 / 目录联接 / subst 盘符下时两边写法不同,比不上就什么都不做、退出码 0,启动器会误以为已就绪
const realPath = (p: string) => { try { return fs.realpathSync.native(p); } catch { return p; } };
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) {
  const port = /^\d{1,5}$/.test(process.env.VRA_UI_PORT ?? "") ? process.env.VRA_UI_PORT : String(UI_PORT);
  process.exitCode = await productUiReady(`http://127.0.0.1:${port}`) ? 0 : 2;
}
