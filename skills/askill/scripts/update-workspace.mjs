import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from './configure-workbuddy.mjs';

/**
 * Bring a running workbench up to the newest official release before connecting WorkBuddy.
 * The workbench service does the work (fast-forward to the release tag, reinstall changed
 * dependencies, roll back on failure, restart through its launcher); this script only asks
 * for it and waits. A failed or refused update leaves the current version running.
 */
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
