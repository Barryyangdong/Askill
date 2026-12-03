import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const PACKAGE = '@tencent-ai/codebuddy-code';
export const OFFICIAL_REGISTRY = 'https://registry.npmjs.org';
// 中国大陆连官方源常常很慢或连不上：官方源失败时改用 npmmirror（阿里云维护的 npm 全量镜像）。
export const MIRROR_REGISTRY = 'https://registry.npmmirror.com';
const OFFICIAL_ATTEMPT_MS = 120_000;
const MIRROR_ATTEMPT_MS = 300_000;
const NETWORK_CODES = ['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ESOCKETTIMEDOUT'];
const LOCAL_CODES = ['EACCES', 'EPERM', 'ENOSPC'];

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}

export function installedEntry(prefix, platform = process.platform) {
  const root = path.join(prefix, 'node_modules', '@tencent-ai', 'codebuddy-code');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (manifest.name !== PACKAGE) throw new Error('Unexpected CLI package');
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.codebuddy;
  if (typeof bin !== 'string' || !bin.trim()) {
    throw Object.assign(new Error('Official package has no codebuddy entry'), { code: 'MISSING_ENTRY' });
  }
  const entry = path.resolve(root, bin);
  const declared = path.relative(root, entry);
  if (!declared || declared === '..' || declared.startsWith(`..${path.sep}`) || path.isAbsolute(declared)) throw new Error('CLI entry must stay inside the package');
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(entry));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !fs.statSync(entry).isFile()) throw new Error('CLI entry must stay inside the package');
  // Windows cannot execute a shebang file directly. Use npm's standard PowerShell
  // shim, which the existing adapter validates and resolves without running a shell.
  const launcher = path.join(prefix, 'node_modules', '.bin', platform === 'win32' ? 'codebuddy.ps1' : 'codebuddy');
  if (!fs.statSync(launcher, { throwIfNoEntry: false })?.isFile()) {
    throw Object.assign(new Error('Official CLI launcher is missing; repair this installation'), { code: 'MISSING_SHIM' });
  }
  if (platform !== 'win32' && fs.realpathSync(launcher) !== fs.realpathSync(entry)) {
    throw new Error('Official CLI launcher must resolve to the package entry');
  }
  return { cli_path: launcher, version: manifest.version, entry: fs.realpathSync(entry) };
}

const npmOptionsFor = (prefix, registry) => ['--prefix', prefix, '--registry=' + registry, '--no-audit', '--no-fund'];
const located = ({ entry, ...rest }) => rest;

/**
 * 装腾讯官方独立 CodeBuddy 命令行。先走 npm 官方源；官方源超时或网络不通时改从 npmmirror 镜像装。
 * 不论从哪里装，装完都核对：包名正好是 @tencent-ai/codebuddy-code、入口留在包里（installedEntry），命令行能跑通 --version。
 * 从镜像装的再多核一步：npm 实际装下的每个包（锁文件里的 integrity，npm 下载压缩包时已按它校验过字节）
 * 都要和官方源同版本的 dist.integrity 一致；有一个不一致就卸掉、报错。官方源的元数据连不上时照实记为「未核对」。
 * 进度只写中文、不带网址（本机服务只转这种行）。不读、不碰命令行的登录文件。
 */
export async function installCLI(prefix, npmCLI, run = runNode, opts = {}) {
  if (!path.isAbsolute(prefix) || !path.isAbsolute(npmCLI)) throw new Error('Use absolute --prefix and --npm-cli paths');
  const progress = opts.onProgress ?? (() => {});
  const checkCli = opts.checkCli ?? runVersion;
  const fetchJson = opts.fetchJson ?? fetchOfficialJson;
  // Idempotent: a previous successful install does not need another download.
  const npmOptions = npmOptionsFor(prefix, OFFICIAL_REGISTRY);
  if (fs.existsSync(path.join(prefix, 'node_modules', '@tencent-ai', 'codebuddy-code'))) {
    try {
      return { ok: true, reused: true, ...located(installedEntry(prefix)), verified: false };
    } catch (error) {
      if (error.code === 'MISSING_SHIM') {
        // A satisfied dependency may be skipped by npm install even if .bin was lost.
        await run(npmCLI, ['rebuild', ...npmOptions, '--bin-links=true', '--ignore-scripts', PACKAGE]);
        return { ok: true, reused: false, ...located(installedEntry(prefix)), verified: false };
      }
      if (!(error instanceof SyntaxError) && !['ENOENT', 'ENOTDIR', 'MISSING_ENTRY'].includes(error.code)) throw error;
      // Remove the incomplete dependency from npm's installed tree before reinstalling.
      await run(npmCLI, ['uninstall', ...npmOptions, '--ignore-scripts', '--no-save', PACKAGE]);
    }
  }
  fs.mkdirSync(prefix, { recursive: true });
  const install = registry => ['install', ...npmOptionsFor(prefix, registry), '--bin-links=true', '--save-exact', PACKAGE];
  const remove = () => run(npmCLI, ['uninstall', ...npmOptions, '--ignore-scripts', '--no-save', PACKAGE]).catch(() => {});
  let source = 'official', integrity = 'official';
  try {
    await run(npmCLI, install(OFFICIAL_REGISTRY), { timeoutMs: opts.officialTimeoutMs ?? OFFICIAL_ATTEMPT_MS });
  } catch (error) {
    // 只有网络类失败（超时、连不上）才换镜像；权限、磁盘等本机问题换源也没用
    if (!error?.network) throw error;
    source = 'mirror';
    progress('npm 官方源下载太慢或连不上，改从国内镜像 npmmirror 下载，装好后和官方源核对…');
    try {
      await run(npmCLI, install(MIRROR_REGISTRY), { timeoutMs: opts.mirrorTimeoutMs ?? MIRROR_ATTEMPT_MS });
    } catch (mirrorError) {
      if (mirrorError?.network) throw problem('cli_download_failed', 'npm 官方源和国内镜像都没下载成功，请检查网络后重试。');
      throw mirrorError;
    }
    progress('正在和 npm 官方源核对镜像下载的安装包…');
    const report = await compareWithOfficial(prefix, fetchJson);
    if (report.mismatched.length) {
      await remove();
      throw problem('mirror_integrity_mismatch', '镜像下载的安装包和 npm 官方源的校验值不一致，已删除、没有使用。请稍后重试。');
    }
    integrity = report.unchecked === 0 ? 'official_match' : 'unchecked';
    progress(integrity === 'official_match'
      ? `镜像下载的 ${report.checked} 个安装包与 npm 官方源校验值一致。`
      : `npm 官方源暂时连不上，有 ${report.unchecked} 个安装包没能与官方核对；包名和命令行已核对。`);
  }
  const installed = installedEntry(prefix);
  try { await checkCli(installed.entry); }
  catch {
    if (source === 'mirror') await remove();
    throw problem('cli_not_runnable', '官方独立 CodeBuddy 命令行装好了但运行不起来，请重试，或改用 WorkBuddy 桌面版。');
  }
  return { ok: true, reused: false, ...located(installed), verified: false, source, integrity };
}

/** npm 实际装下的包：锁文件里记的名字、版本和 integrity。 */
export function installedPackages(prefix) {
  let lock;
  for (const file of [path.join(prefix, 'node_modules', '.package-lock.json'), path.join(prefix, 'package-lock.json')]) {
    try { lock = JSON.parse(fs.readFileSync(file, 'utf8')); break; } catch { /* try the next lockfile */ }
  }
  const out = [];
  for (const [where, meta] of Object.entries(lock?.packages ?? {})) {
    // 包内自带的依赖已经算在上层压缩包的校验值里；本地链接不是从源下载的
    // 前缀经过符号链接（如 macOS 的 /var → /private/var）时，npm 会把键写成带 ../ 的相对路径，只认最后一段 node_modules/
    if (!where.includes('node_modules/') || meta?.link || meta?.inBundle) continue;
    const name = meta.name ?? where.slice(where.lastIndexOf('node_modules/') + 'node_modules/'.length);
    out.push({ name, version: meta.version, integrity: meta.integrity });
  }
  return out;
}

const hashes = value => new Set(String(value ?? '').split(/\s+/).filter(Boolean));

/** 逐个取官方源同版本的 dist.integrity 来比。锁文件里没有主包时一律算未核对；取不到的记未核对，不一致的列出来。 */
export async function compareWithOfficial(prefix, fetchJson) {
  const packages = installedPackages(prefix);
  if (!packages.some(p => p.name === PACKAGE)) return { checked: 0, unchecked: Math.max(1, packages.length), mismatched: [] };
  let checked = 0, unchecked = 0;
  const mismatched = [];
  const queue = [...packages];
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (!item.version || !item.integrity) { unchecked++; continue; }
      let official;
      try {
        const meta = await fetchJson(OFFICIAL_REGISTRY + '/' + item.name.replace('/', '%2f') + '/' + encodeURIComponent(item.version));
        official = meta?.dist?.integrity;
      } catch { /* official metadata unreachable */ }
      if (typeof official !== 'string' || !official) { unchecked++; continue; }
      const mine = hashes(item.integrity);
      if ([...hashes(official)].some(h => mine.has(h))) checked++;
      else mismatched.push(item.name + '@' + item.version);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  return { checked, unchecked, mismatched };
}

async function fetchOfficialJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

/** 用当前 Node 直接跑包里的入口 --version，确认命令行能启动。不经 shell，不碰登录文件。 */
function runVersion(entry) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--version'], { shell: false, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, DISABLE_AUTOUPDATER: '1' } });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 30_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('exit ' + code)); });
  });
}

export function runNode(entry, args, { timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    // No shell interpolation: spaces and non-ASCII user directories remain literal.
    const child = spawn(process.execPath, [entry, ...args, '--fetch-retries=1', '--fetch-timeout=30000'], { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const codes = new Set();
    // Keep only known error categories, never echo npm output containing user paths or credentials.
    child.stderr.on('data', chunk => {
      for (const code of [...LOCAL_CODES, ...NETWORK_CODES]) {
        if (String(chunk).includes(code)) codes.add(code);
      }
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(Object.assign(new Error(`Official CLI installation timed out after ${Math.round(timeoutMs / 1000)} seconds; inspect network access before retrying`), { network: true }));
    }, timeoutMs);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const network = NETWORK_CODES.some(c => codes.has(c)) && !LOCAL_CODES.some(c => codes.has(c));
      reject(Object.assign(new Error(`Official CLI installation failed (exit ${code}; ${[...codes].join(',') || 'npm_error'}); check npm connectivity and directory permissions`), { network }));
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--prefix', '--npm-cli'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Usage: --prefix ABS_DIRECTORY --npm-cli ABS_NPM_CLI_JS');
    values[args[i]] = args[i + 1];
  }
  const npmCLI = values['--npm-cli'] ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!fs.existsSync(npmCLI)) throw new Error('Locate the npm-cli.js belonging to the selected Node installation and supply --npm-cli');
  console.log(JSON.stringify(await installCLI(values['--prefix'] ?? '', npmCLI, runNode, { onProgress: message => console.error(message) })));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(JSON.stringify({ ok: false, stage: 'cli_install', error: error.message })); process.exitCode = 1; });
}
