/**
 * 打包好的页面（desktop/dist）还新不新鲜：本机启动默认用打包好的页面（vite preview），源码变了（更新、改代码）才重新打包。
 *
 * 为什么不用开发服务器：开发服务器每个页面第一次打开时现编译、可能现场重新预构建依赖再整页刷新，React 还是开发版（慢几倍、每个组件挂两遍），
 * 在慢一点的电脑上就是「点一下等好几秒」「切换卡一下」。开发者要热更新用 `scripts/start --dev`。
 *
 * 新鲜度只看文件路径、大小和修改时间（不读内容，几百毫秒内算完）：desktop 里除依赖和产物外的全部文件，加上页面会 import 的 orchestrator/src 和 knowledge/market。
 * git 拉新版本、按文件更新都会改到被换文件的修改时间。戳记写在 desktop/dist/.askill-build.json，打包会清空 dist，所以打包成功后再写。
 *
 * 命令行（Windows 启动脚本用）：`node orchestrator/src/ui_build.ts ensure` —— 不新鲜就打包，成功退出码 0。
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUILD_STAMP_FILE = ".askill-build.json";
/** desktop 下不算源码的目录 */
const SKIP_DIRS = new Set(["node_modules", "dist", ".vite", "coverage", "test", "test-results", ".turbo"]);

function walk(dir: string, rel: string, out: string[]): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".env.production") continue;
    const abs = path.join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(abs, r, out); }
    else if (e.isFile()) {
      try { const st = fs.statSync(abs); out.push(`${r}\t${st.size}\t${Math.trunc(st.mtimeMs)}`); } catch { /* 读的时候刚好被删 */ }
    }
  }
}

/** 页面源码的戳记：路径 + 大小 + 修改时间 */
export function uiBuildStamp(repoRoot: string): string {
  const lines: string[] = [];
  walk(path.join(repoRoot, "desktop"), "desktop", lines);
  walk(path.join(repoRoot, "orchestrator", "src"), "orchestrator/src", lines);
  walk(path.join(repoRoot, "knowledge", "market"), "knowledge/market", lines);
  lines.sort();
  return crypto.createHash("sha256").update(lines.join("\n")).digest("hex");
}

const stampPath = (repoRoot: string) => path.join(repoRoot, "desktop", "dist", BUILD_STAMP_FILE);

/** dist 在、戳记对得上 = 不用重新打包 */
export function uiBuildFresh(repoRoot: string, stamp = uiBuildStamp(repoRoot)): boolean {
  if (!fs.existsSync(path.join(repoRoot, "desktop", "dist", "index.html"))) return false;
  try {
    const saved = JSON.parse(fs.readFileSync(stampPath(repoRoot), "utf8")) as { stamp?: unknown };
    return saved.stamp === stamp;
  } catch {
    return false;
  }
}

export function writeUiBuildStamp(repoRoot: string, stamp: string, now = new Date()): void {
  fs.writeFileSync(stampPath(repoRoot), JSON.stringify({ stamp, built_at: now.toISOString() }) + "\n", "utf8");
}

export type RunBuild = (viteBin: string, desktopDir: string, env: NodeJS.ProcessEnv) => Promise<void>;

const defaultRunBuild: RunBuild = (viteBin, desktopDir, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [viteBin, "build"], { cwd: desktopDir, env, stdio: "inherit" });
  child.once("error", (error) => reject(new Error(`无法运行页面打包:${error.message}`)));
  child.once("exit", (code, signal) => code === 0 ? resolve()
    : reject(new Error(`页面打包失败（${code === null ? `信号 ${signal ?? "未知"}` : `退出码 ${code}`}），请查看上方日志。`)));
});

/**
 * 不新鲜就打包。返回是否真的打了包。
 * 戳记按打包前的源码算：打包期间又改了源码，下次启动会再打一次，不会把旧产物当新的。
 */
export async function ensureUiBuild(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: { log?: (line: string) => void; runBuild?: RunBuild } = {},
): Promise<boolean> {
  const stamp = uiBuildStamp(repoRoot);
  if (uiBuildFresh(repoRoot, stamp)) return false;
  const log = opts.log ?? ((line: string) => console.log(line));
  const first = !fs.existsSync(path.join(repoRoot, "desktop", "dist", "index.html"));
  log(`[start] ${first ? "第一次启动，先打包页面（约半分钟，之后只在更新后重新打包）…" : "页面代码有更新，重新打包（约半分钟）…"}`);
  const desktopDir = path.join(repoRoot, "desktop");
  await (opts.runBuild ?? defaultRunBuild)(path.join(desktopDir, "node_modules", "vite", "bin", "vite.js"), desktopDir, env);
  writeUiBuildStamp(repoRoot, stamp);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd !== "ensure") {
    console.error("用法: node orchestrator/src/ui_build.ts ensure");
    process.exit(2);
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  ensureUiBuild(repoRoot).then(() => process.exit(0), (error: unknown) => {
    console.error(`[start] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
