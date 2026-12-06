import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from './configure-workbuddy.mjs';

/**
 * Bring a running workbench up to the newest official release before connecting WorkBuddy.
 * The workbench service does the work (fast-forward to the release tag, reinstall changed
 * dependencies, roll back on failure, restart through its launcher); this script only asks
 * for it and waits. A failed or refused update leaves the current version running.
 */
const REPO_SLUG = 'Barryyangdong/Askill';
const MIRRORS = ['https://ghfast.top/', 'https://gh-proxy.com/'];
const DEPENDENCY_FILES = [
  'orchestrator/package-lock.json', 'orchestrator/package.json',
  'desktop/package-lock.json', 'desktop/package.json',
  '.agents/skills/data-access/scripts/requirements.txt', 'scripts/setup',
];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function call(fetcher, origin, route, body) {
  const response = await fetcher(new URL('/api/' + route, origin), {
    redirect: 'error', signal: AbortSignal.timeout(30_000),
    ...(body === undefined ? {} : { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { code: typeof json?.error === 'string' ? json.error : 'http_error' });
  return json;
}

/** The packaged Skill carries a copy of the workbench's file updater; in the repository it is the original. */
function fileUpdaterModule() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const found = [path.join(here, 'update-files.ts'), path.join(here, '../../../orchestrator/src/update_files.ts')].find(p => fs.existsSync(p));
  if (!found) throw new Error('file updater missing');
  return import(pathToFileURL(found).href);
}

function runSetup(repo) {
  const win = process.platform === 'win32';
  const [cmd, args] = win ? ['cmd.exe', ['/d', '/s', '/c', 'scripts\\setup-windows.cmd', '--skip-doctor']] : ['sh', ['scripts/setup', '--skip-doctor']];
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on('error', () => { clearTimeout(timer); resolve({ code: 1 }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1 }); });
  });
}

/**
 * Workbenches before 2.5.2 refuse to update an install that is not a git checkout (a ZIP or full-package install).
 * Then the Skill updates the files itself with the same updater the newer workbench uses: every file checked
 * against GitHub's official file list, local edits respected, a failed step rolled back. The running service
 * still has the old code, so the caller restarts it.
 */
async function updateByFiles(options, info, deps, say) {
  const from = info.current, to = info.latest.version, tag = info.latest.tag ?? 'v' + to;
  say('这个项目不是用 git 下载的，改为按文件更新（每个文件和 GitHub 官方清单核对）…');
  let result;
  try {
    const { applyFileUpdate } = await (deps.fileUpdater ?? fileUpdaterModule)();
    const archive = `https://github.com/${REPO_SLUG}/archive/refs/tags/${tag}.tar.gz`;
    result = await applyFileUpdate({
      repoRoot: path.resolve(options.repo), repoSlug: REPO_SLUG, fetchImpl: deps.fetchGitHub,
      archiveUrls: [`https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/tags/${tag}`, ...MIRRORS.map(m => m + archive)],
      installDependencies: deps.installDependencies ?? (() => runSetup(path.resolve(options.repo))),
      dependencyFiles: DEPENDENCY_FILES,
    }, from, to, tag, say);
  } catch (error) {
    return { ok: true, updated: false, current: from, latest: to, reason: 'update_failed', detail: String(error?.message ?? error) };
  }
  if (!result.ok) return { ok: true, updated: false, current: from, latest: to, reason: result.code, detail: result.detail };
  return { ok: true, updated: true, from, to, restart: 'manual', via: 'files' };
}

export async function updateWorkspace(options, deps = {}) {
  const fetcher = deps.fetch ?? fetch;
  const wait = deps.sleep ?? sleep;
  const origin = new URL(options.uiURL).origin;
  const say = deps.onProgress ?? (() => {});
  // Only update the instance that belongs to this project; never someone else's service on that port.
  const instance = await (deps.instance ?? (async o => (await import('./finish-workbuddy.mjs')).verifyWorkBuddyInstance(o)))(options)
    .catch(error => ({ ok: false, code: error?.code ?? 'instance_mismatch' }));
  if (!instance?.ok) return { ok: false, updated: false, reason: instance?.code ?? 'instance_mismatch' };
  let info;
  try { info = await call(fetcher, origin, 'update'); }
  catch { return { ok: true, updated: false, reason: 'check_unavailable' }; }
  if (!info?.update_available || !info.latest) return { ok: true, updated: false, current: info?.current, reason: info?.error ? 'check_failed' : 'up_to_date' };
  if (info.install !== 'source') return { ok: true, updated: false, current: info.current, latest: info.latest.version, reason: 'portable_install' };
  say(`发现新版本 ${info.latest.version}（当前 ${info.current}），正在更新…`);
  let job = await call(fetcher, origin, 'update', { action: 'apply' });
  const deadline = Date.now() + (deps.timeoutMs ?? 20 * 60_000);
  while (job?.state === 'running' && Date.now() < deadline) {
    if (job.step) say(job.step);
    await wait(2000);
    job = await call(fetcher, origin, 'update', { action: 'apply_status' });
  }
  if (job?.state === 'failed' && job.code === 'not_git') return updateByFiles(options, info, deps, say);
  if (job?.state !== 'done') {
    return { ok: true, updated: false, current: info.current, latest: info.latest.version,
      reason: job?.state === 'running' ? 'update_timeout' : job?.code ?? 'update_failed', detail: job?.detail };
  }
  if (job.restart !== 'auto') return { ok: true, updated: true, from: job.from, to: job.to, restart: 'manual' };
  say('已更新，等待工作台重启…');
  const restartDeadline = Date.now() + (deps.restartTimeoutMs ?? 5 * 60_000);
  while (Date.now() < restartDeadline) {
    await wait(2000);
    try { if ((await call(fetcher, origin, 'health'))?.version === job.to) return { ok: true, updated: true, from: job.from, to: job.to, restart: 'auto' }; }
    catch { /* The service is restarting. */ }
  }
  return { ok: false, updated: true, from: job.from, to: job.to, restart: 'auto', reason: 'restart_timeout' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = await updateWorkspace(options, { onProgress: message => console.error(message) });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  } catch (error) {
    console.error(JSON.stringify({ ok: false, reason: 'invalid_arguments', detail: error.message }));
    process.exitCode = 1;
  }
}
