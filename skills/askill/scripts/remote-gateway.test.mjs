import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startGateway } from './remote-gateway.mjs';

const sourceRoot = fileURLToPath(new URL('../../../', import.meta.url));

// 网关运行时加载 desktop/remote-access.ts；临时仓库按它真实的相对导入链复制，
// 手写清单会在 remote-access 多导入一个模块（如 access_sessions.ts）后悄悄失效。
function importClosure(entry) {
  const seen = new Set();
  const visit = rel => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const text = fs.readFileSync(path.join(sourceRoot, rel), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/gm))
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  };
  visit(entry);
  return [...seen];
}

async function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'askill-gateway-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  for (const file of ['desktop/package.json', 'orchestrator/package.json', ...importClosure('desktop/remote-access.ts')]) {
    const dest = path.join(repo, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, file), dest);
  }
  const config = path.join(repo, 'vibe-research.config.json');
  const dataRoot = path.join(repo, '.local');
  fs.mkdirSync(dataRoot);
  fs.writeFileSync(config, '{}');
  const dist = path.join(repo, 'desktop/dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<title>mobile fixture</title>');
  fs.writeFileSync(path.join(dist, 'assets/app-Z.js'), '/* compiled */');
  const info = { sources: [config], paths: { data_root: dataRoot } };
  const calls = [];
  const ui = http.createServer(async (req, res) => {
    if (req.url === '/api/product') return res.end(JSON.stringify(info));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.setHeader('Set-Cookie', 'should_stay_on_localhost=1; HttpOnly');
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":true}');
  });
  await new Promise(resolve => ui.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { ui.close(resolve); ui.closeAllConnections(); }));
  const uiUrl = 'http://127.0.0.1:' + ui.address().port;
  return { repo, uiUrl, calls, info, dist };
}

async function pair(gateway) {
  const reply = await fetch(gateway.url + '/?access=' + gateway.password, { redirect: 'manual' });
  assert.equal(reply.status, 303);
  assert.equal(reply.headers.get('location'), '/');
  const cookie = reply.headers.get('set-cookie');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(flag));
  return cookie.split(';')[0];
}

test('mobile access gates the production page, assets, and local API; a stopped session loses access', async t => {
  const opts = await fixture(t);
  const gateway = await startGateway(opts);
  t.after(gateway.close);
  for (const p of ['/', '/assets/app-Z.js', '/api/health', '/?access=wrong']) {
    assert.equal((await fetch(gateway.url + p)).status, 401);
  }
  assert.equal(opts.calls.length, 0);
  const cookie = await pair(gateway);
  const headers = { cookie };
  assert.match(await (await fetch(gateway.url + '/stocks/000001.SZ', { headers })).text(), /mobile fixture/);
  assert.match(await (await fetch(gateway.url + '/assets/app-Z.js', { headers })).text(), /compiled/);
  for (const p of ['/@vite/client', '/@fs/data.txt', '/src/main.tsx', '/.local/api.token', '/assets/missing.js']) {
    assert.equal((await fetch(gateway.url + p, { headers })).status, 404);
  }
  const response = await fetch(gateway.url + '/api/health', { headers });
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(opts.calls.length, 1);
  assert.equal(opts.calls[0].path, '/api/health');
  assert.equal(opts.calls[0].headers.cookie, undefined);
  await gateway.close();
  const replacement = await startGateway(opts);
  t.after(replacement.close);
  assert.equal((await fetch(replacement.url, { headers })).status, 401);
});

test('mobile archive serves the original paper and its local image only to paired readers', async t => {
  const opts = await fixture(t);
  const archive = 'mentor-archives/batch10/样例/sample-post';
  const story = archive + '/阅读.html';
  const imageName = 'images/' + 'a'.repeat(64) + '.jpg';
  const html = '<p>测试正文</p><img src="' + imageName + '">';
  const image = archive + '/' + imageName;
  const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const person = 'mentor-archives/people/tgb-1000.html';
  const metadata = archive + '/post.json';
  for (const [relative, content] of [[story, html], [image, imageBytes], [person, '<p>样例</p>'], [metadata, '{}']]) {
    const dest = path.join(opts.dist, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
  const gateway = await startGateway(opts);
  t.after(gateway.close);
  const read = (relative, options) => fetch(gateway.url + '/' + relative, options);
  for (const relative of [person, story, image]) assert.equal((await read(relative)).status, 401);

  const headers = { cookie: await pair(gateway) };
  const article = await read(story, { headers });
  assert.equal(article.status, 200);
  assert.match(article.headers.get('content-type'), /text\/html/);
  const policy = article.headers.get('content-security-policy');
  assert.match(policy, /sandbox allow-same-origin;/);
  assert.match(policy, /script-src 'none'/);
  assert.match(policy, /img-src 'self'/);
  assert.equal(await article.text(), html);
  const picture = await read(image, { headers });
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), imageBytes);
  assert.equal((await read(person, { headers, method: 'HEAD' })).status, 200);
  assert.equal((await read(metadata, { headers })).status, 404);
  assert.equal((await read(archive + '/回复99999.html', { headers })).status, 404);
});

test('mobile writes require browser origin, protect machine settings, and preserve WorkBuddy chat', async t => {
  const opts = await fixture(t);
  const gateway = await startGateway(opts);
  t.after(gateway.close);
  const cookie = await pair(gateway);
  const headers = { cookie, 'Content-Type': 'application/json', origin: gateway.url, authorization: 'Bearer untrusted' };
  const body = JSON.stringify({ llm: { provider: 'cli-codebuddy', baseURL: '' }, text: 'test' });
  const post = (route, overrides = {}) => fetch(gateway.url + route, { method: 'POST', headers, body, ...overrides });
  assert.equal((await post('/api/chat', { headers: { cookie, 'Content-Type': 'application/json' } })).status, 403);
  assert.equal((await post('/api/chat', { headers: { ...headers, origin: 'https://elsewhere.invalid' } })).status, 403);
  assert.equal((await post('/api/chat', { headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await post('/api/chat', { body: JSON.stringify({ llm: { baseURL: 'http://localhost' } }) })).status, 403);
  for (const p of ['/api/local-agents/codebuddy/path', '/api/local-agents/codebuddy/match', '/api/settings/tushare',
    '/api/view/player_sync', '/api/view/va_import', '/api/login']) {
    assert.equal((await post(p)).status, 403);
  }
  assert.equal((await post('/api//local-agents/codebuddy/path')).status, 400);
  assert.equal(opts.calls.length, 0);
  assert.equal((await post('/api/chat')).status, 200);
  const [call] = opts.calls;
  assert.equal(call.body, body);
  assert.equal(call.headers['x-askill-remote'], '1');
  assert.equal(call.headers.origin, opts.uiUrl);
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.headers.cookie, undefined);
});

test('refuses an unrelated UI or a missing production build', async t => {
  const opts = await fixture(t);
  fs.unlinkSync(path.join(opts.dist, 'index.html'));
  await assert.rejects(startGateway(opts), /npm run build/);
  opts.info.sources = [];
  await assert.rejects(startGateway(opts), /不匹配/);
});
