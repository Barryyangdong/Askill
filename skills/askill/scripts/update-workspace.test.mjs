import assert from 'node:assert/strict';
import test from 'node:test';
import { updateWorkspace } from './update-workspace.mjs';

const options = { repo: '/repo', uiURL: 'http://127.0.0.1:5940' };
function server(script) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = url.pathname + (body ? ':' + body.action : '');
    calls.push(key);
    const next = script[key];
    const value = typeof next === 'function' ? next() : next;
    if (value instanceof Error) throw value;
    return new Response(JSON.stringify(value ?? {}), { status: value?.status ?? 200 });
  };
  return { calls, deps: { fetch, sleep: async () => {}, instance: async () => ({ ok: true }) } };
}

test('newest release: ask the workbench to update, follow progress and wait for the restarted version', async () => {
  let polls = 0, health = 0;
  const { calls, deps } = server({
    '/api/update': { update_available: true, install: 'source', current: '1.0.18', latest: { version: '1.0.19' } },
    '/api/update:apply': { state: 'running', step: '正在下载' },
    '/api/update:apply_status': () => (++polls < 2 ? { state: 'running', step: '正在切换' } : { state: 'done', from: '1.0.18', to: '1.0.19', restart: 'auto' }),
    '/api/health': () => (++health === 1 ? new Error('restarting') : { version: '1.0.19' }),
  });
  const said = [];
  const result = await updateWorkspace(options, { ...deps, onProgress: m => said.push(m) });
  assert.deepEqual(result, { ok: true, updated: true, from: '1.0.18', to: '1.0.19', restart: 'auto' });
  assert.ok(said.some(m => m.includes('1.0.19')));
  assert.equal(calls.filter(c => c === '/api/update:apply').length, 1);
});

test('nothing to do, portable installs and refused updates keep the current version running', async () => {
  const latest = server({ '/api/update': { update_available: false, current: '1.0.19' } });
  assert.deepEqual(await updateWorkspace(options, latest.deps), { ok: true, updated: false, current: '1.0.19', reason: 'up_to_date' });
  const portable = server({ '/api/update': { update_available: true, install: 'portable', current: '1', latest: { version: '2' } } });
  assert.equal((await updateWorkspace(options, portable.deps)).reason, 'portable_install');
  assert.ok(!portable.calls.includes('/api/update:apply'));
  const refused = server({ '/api/update': { update_available: true, install: 'source', current: '1', latest: { version: '2' } },
    '/api/update:apply': { state: 'failed', code: 'local_changes', detail: '本机改过 1 个项目文件' } });
  const result = await updateWorkspace(options, refused.deps);
  assert.deepEqual([result.ok, result.updated, result.reason], [true, false, 'local_changes']);
  const offline = server({ '/api/update': new Error('down') });
  assert.equal((await updateWorkspace(options, offline.deps)).reason, 'check_unavailable');
  const foreign = server({});
  assert.equal((await updateWorkspace(options, { ...foreign.deps, instance: async () => ({ ok: false, code: 'instance_mismatch' }) })).ok, false);
  assert.deepEqual(foreign.calls, [], 'never asks another project to update');
});

test('an instance check that throws is reported, not crashed', async () => {
  const { deps, calls } = server({});
  const result = await updateWorkspace(options, { ...deps, instance: async () => { throw Object.assign(new Error('x'), { code: 'instance_mismatch' }); } });
  assert.deepEqual([result.ok, result.reason, calls.length], [false, 'instance_mismatch', 0]);
});

test('an older workbench that refuses a non-git install: the Skill updates the files itself and asks for a restart', async () => {
  const { deps } = server({
    '/api/update': { update_available: true, install: 'source', current: '2.5.0', latest: { version: '2.5.2', tag: 'v2.5.2' } },
    '/api/update:apply': { state: 'running', step: '正在检查能否更新…' },
    '/api/update:apply_status': { state: 'failed', code: 'not_git', detail: '这个项目不是用 git 下载的，没法一键更新。' },
  });
  const seen = [];
  const fileUpdater = async () => ({ applyFileUpdate: async (d, from, to, tag) => { seen.push([d.repoRoot, d.repoSlug, from, to, tag, d.archiveUrls[0]]); return { ok: true, changed: 3 }; } });
  const result = await updateWorkspace(options, { ...deps, fileUpdater });
  assert.deepEqual(result, { ok: true, updated: true, from: '2.5.0', to: '2.5.2', restart: 'manual', via: 'files' });
  assert.deepEqual(seen, [['/repo', 'Barryyangdong/Askill', '2.5.0', '2.5.2', 'v2.5.2', 'https://codeload.github.com/Barryyangdong/Askill/tar.gz/refs/tags/v2.5.2']]);

  const refused = await updateWorkspace(options, { ...deps, fileUpdater: async () => ({ applyFileUpdate: async () => ({ ok: false, code: 'local_changes', detail: '本机改过 1 个程序文件' }) }) });
  assert.deepEqual([refused.updated, refused.reason, refused.current], [false, 'local_changes', '2.5.0']);
});

test('the real file updater loads from the Skill (packaged copy) or the repository', async () => {
  const { deps } = server({
    '/api/update': { update_available: true, install: 'source', current: '0.0.1', latest: { version: '0.0.2', tag: 'v0.0.2' } },
    '/api/update:apply': { state: 'failed', code: 'not_git' },
  });
  const fetchGitHub = async () => new Response('', { status: 503 });
  const result = await updateWorkspace(options, { ...deps, fetchGitHub });
  assert.deepEqual([result.updated, result.reason], [false, 'fetch_failed'], JSON.stringify(result));
});
