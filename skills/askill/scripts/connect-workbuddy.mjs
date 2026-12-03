import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, requireCompatibleRuntime } from './configure-workbuddy.mjs';
import { installCLI, installedEntry, PACKAGE } from './install-codebuddy.mjs';

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}

export function parseConnectArgs(args) {
  const common = [];
  const seen = new Set();
  let site = 'cn', launch = 'skill', installCli = 'yes';
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if (!['--repo', '--ui-url', '--cli-path', '--site', '--launch', '--install-cli'].includes(flag) || seen.has(flag) || !value || value.startsWith('--'))
      throw new Error('Usage: --repo ABS_REPO --ui-url LOOPBACK_ORIGIN [--cli-path ABS_CLI] [--site cn|international] [--launch skill|page] [--install-cli yes|no]');
    seen.add(flag);
    if (flag === '--site') site = value;
    else if (flag === '--launch') launch = value;
    else if (flag === '--install-cli') installCli = value;
    else common.push(flag, value);
  }
  if (!seen.has('--ui-url')) throw new Error('--ui-url must be the actual running Askill UI origin');
  if (!['cn', 'international'].includes(site)) throw new Error('--site must be cn or international');
  if (!['skill', 'page'].includes(launch)) throw new Error('--launch must be skill or page');
  if (!['yes', 'no'].includes(installCli)) throw new Error('--install-cli must be yes or no');
  return { ...parseArgs(common), site, launch, installCli };
}

const key = file => process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);

export async function connectWorkBuddy(options, deps) {
  let stage = 'instance';
  let handoff;
  let workspaceURL;
  const browserInfo = () => workspaceURL ? { workspace_url: workspaceURL, ...(handoff ? { browser_opened: handoff.browser_opened } : {}) } : {};
  async function failed(result) {
    if (handoff) await handoff.failed().catch(() => {});
    return { ...result, ...browserInfo() };
  }
  try {
    const instance = await deps.instance(options);
    if (!instance?.ok) return { ...instance, ok: false, verified: false, browser_saved: false };
    // Started from the open workspace page: that page shows progress and saves the result itself.
    const fromPage = options.launch === 'page';
    if (!fromPage) {
      workspaceURL = new URL('/watch', options.uiURL).href;
      if (instance.capabilities?.workbuddy_browser_handoff && deps.beginHandoff) {
        try { handoff = await deps.beginHandoff(instance); }
        catch { deps.onProgress?.('工作台已启动，可先浏览：' + workspaceURL); }
        if (handoff) workspaceURL = handoff.workspace_url;
      } else deps.onProgress?.('工作台已启动，可先浏览：' + workspaceURL);
    }
    stage = 'discovery';
    deps.onProgress?.('正在检测本机 WorkBuddy / CodeBuddy 命令行…');
    const requested = options.cliPath ? deps.resolve(options.cliPath) : undefined;
    const locked = deps.lockedCli;
    if (requested && locked && key(requested) !== key(locked))
      throw problem('agent_path_env_locked', 'CODEBUDDY_BIN 已指定其他 CLI，请核对当前环境。');
    const pinned = requested || locked;
    let candidate = await deps.discover(pinned);
    if (requested && candidate && key(requested) !== key(candidate.path))
      throw problem('unexpected_candidate', '检测结果与用户选定的 CLI 不一致。');
    let persist = Boolean(requested && !locked);

    async function verify() {
      stage = 'verification';
      if (!candidate) return 'agent_not_installed';
      deps.onProgress?.('正在用一条简短探针实测连接…');
      try {
        const result = await deps.verify(candidate.path);
        if (result?.ok !== true) throw problem('probe_failed', '模型未通过真实连接验证。');
        return 'ready';
      } catch (error) {
        if (['agent_not_authenticated', 'agent_cli_too_old', 'agent_not_installed'].includes(error?.code)) return error.code;
        throw error;
      }
    }

    async function verifyAndAuthorize() {
      const status = await verify();
      if (status !== 'agent_not_authenticated') return status;
      stage = 'authorization';
      try {
        await deps.authorize({ repo: options.repo, cliPath: candidate.path, site: options.site ?? 'cn',
          realAuthRejected: true, onProgress: deps.onProgress, onWaiting: deps.onAuthWaiting });
      } catch (error) {
        if (error?.code === 'auth_unsupported') return 'auth_unsupported';
        if (error?.code !== 'auth_session_exists') throw error;
      }
      if (candidate.kind === 'standalone' && !locked) persist = true;
      return verify();
    }

    let status = await verifyAndAuthorize();
    if (!pinned && !candidate?.saved && ['agent_not_installed', 'agent_cli_too_old', 'auth_unsupported'].includes(status)) {
      stage = 'cli_install';
      if (options.installCli === 'no')
        throw problem('install_consent_required', '需要先安装腾讯官方独立 CodeBuddy 命令行（npm 包 ' + PACKAGE + '）。');
      deps.onProgress?.('正在安装腾讯官方独立 CodeBuddy 命令行…');
      const installed = await deps.install(instance.dataRoot, { onProgress: deps.onProgress });
      const selected = deps.resolve(installed.cli_path);
      if (candidate && key(selected) === key(candidate.path) && installed.reused)
        throw problem(status, '已安装的官方独立 CLI 也未提供所需能力，请更新该 CLI。');
      candidate = await deps.discover(selected);
      if (!candidate || key(candidate.path) !== key(selected) || candidate.kind !== 'standalone')
        throw problem('unexpected_candidate', '无法在官方安装目录确认独立 CLI。');
      persist = true;
      status = await verifyAndAuthorize();
    }
    if (status !== 'ready') {
      const detail = { agent_not_installed: '未找到选定的 CLI。', agent_cli_too_old: '选定的 CLI 版本不支持工作台的受限对话。',
        auth_unsupported: '选定的 CLI 未提供所选站点的官方 ACP 浏览器授权。',
        agent_not_authenticated: '选定的 CLI 仍未通过真实模型验证，请核对官方账号状态。' };
      throw problem(status, detail[status]);
    }
    stage = 'handoff';
    const result = await deps.finish({ repo: options.repo, uiURL: options.uiURL,
      ...(handoff ? { handoff: handoff.id, openBrowser: false } : fromPage ? { openBrowser: false } : {}),
      ...(locked ? { expectedCliPath: candidate.path } : persist ? { cliPath: candidate.path } : {}) });
    return result.ok ? { ...result, ...browserInfo(), ...(handoff ? { setup_url: workspaceURL } : {}) } : await failed(result);
  } catch (error) {
    return failed({ ok: false, verified: false, browser_saved: false, stage: error?.stage ?? stage,
      code: error?.code ?? 'setup_failed', detail: error instanceof Error ? error.message : '接入失败。' });
  }
}

async function installStandalone(dataRoot, { onProgress } = {}) {
  const base = process.platform === 'win32' ? (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')) :
    (process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'));
  if (!path.isAbsolute(base)) throw new Error('用户工具目录必须是绝对路径。');
  const prefix = path.join(base, 'Askill', 'tools', 'codebuddy');
  let existing = prefix;
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  const target = path.resolve(fs.realpathSync.native(existing), path.relative(existing, prefix));
  const relative = path.relative(fs.realpathSync.native(dataRoot), target);
  if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)))
    throw new Error('独立 CLI 工具目录必须位于项目数据目录之外。');
  const nodeDir = path.dirname(process.execPath);
  const sources = [path.join(nodeDir, 'node_modules/npm/bin/npm-cli.js'), path.resolve(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js')];
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir))) {
    if (process.platform === 'win32') sources.push(path.join(dir, 'node_modules/npm/bin/npm-cli.js'));
    else {
      const link = path.join(dir, 'npm');
      if (fs.existsSync(link)) sources.push(fs.realpathSync(link));
    }
  }
  const npm = sources.find(file => path.basename(file) === 'npm-cli.js' && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!npm) {
    try { return installedEntry(prefix); } catch { throw problem('npm_not_found', '请安装包含 npm 的官方 Node.js 发行版后重试。'); }
  }
  return installCLI(prefix, npm, undefined, { onProgress });
}

async function main() {
  const options = parseConnectArgs(process.argv.slice(2));
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18) || !process.features.typescript)
    throw new Error('请使用支持原生 TypeScript 的 Node.js 22.18 或更高版本。');
  const module = file => import(pathToFileURL(path.join(options.repo, 'orchestrator/src', file)).href);
  await module('finance/register.ts');
  const runtime = await module('local_agent_runtime.ts');
  requireCompatibleRuntime(runtime);
  const service = await module('service.ts');
  const { verifyWorkBuddyInstance, finishWorkBuddy, beginBrowserHandoff } = await import('./finish-workbuddy.mjs');
  const { authorizeWorkBuddy } = await import('./auth-workbuddy.mjs');
  const ctx = service.serviceContext({ repoRoot: options.repo });
  runtime.loadSavedAgentPaths(ctx.dataRoot);
  const initialBin = process.env.CODEBUDDY_BIN;
  const resolve = file => runtime.resolveSavableCodeBuddyLocation(ctx.dataRoot, file, {});
  const result = await connectWorkBuddy(options, {
    instance: verifyWorkBuddyInstance,
    beginHandoff: instance => beginBrowserHandoff(instance, { onProgress: message => console.error(message) }),
    lockedCli: initialBin?.trim() || undefined, resolve,
    async discover(file) {
      const env = file ? { ...process.env, CODEBUDDY_BIN: file } : process.env;
      const status = await runtime.probeCodeBuddyForSetup(env);
      if (status.status === 'not_installed') return null;
      // Even when discovery metadata is stale, let the real, pinned conversation decide.
      const selected = status.cli_path || file || await runtime.locateCodeBuddy(env);
      if (!selected) throw problem('probe_failed', '无法确认本次检测到的 CLI 路径。');
      return { path: selected, kind: runtime.isWorkBuddyBundledCli(selected) ? 'bundled' : 'standalone', saved: status.custom_path === true };
    },
    async verify(file) {
      process.env.CODEBUDDY_BIN = file;
      try { return await service.llmProbe(ctx, { llm: { provider: 'cli-codebuddy' } }, AbortSignal.timeout(180_000)); }
      finally {
        if (initialBin === undefined) delete process.env.CODEBUDDY_BIN;
        else process.env.CODEBUDDY_BIN = initialBin;
      }
    },
    install: installStandalone, authorize: authorizeWorkBuddy, finish: finishWorkBuddy,
    onProgress: message => console.error(message),
    // 给本机服务的结构化事件（不含网址和账号）：页面据此显示扫码倒计时
    onAuthWaiting: ({ timeoutMs }) => console.error(JSON.stringify({ event: 'auth_waiting', timeout_ms: timeoutMs })),
  });
  console.log(JSON.stringify(result));
  if (!result?.ok) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(JSON.stringify({ ok: false, verified: false, stage: 'setup', code: error?.code ?? 'setup_failed', detail: error.message })); process.exitCode = 1; });
}
