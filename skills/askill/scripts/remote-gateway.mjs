import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { verifyWorkBuddyInstance } from './finish-workbuddy.mjs';

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm',
};

const archiveRoutes = [
  /^mentor-archives\/index\.html$/,
  /^mentor-archives\/people\/tgb-\d+\.html$/,
  /^mentor-archives\/(?:first|batch10)\/(?:索引|采集范围与作者评估|已核对的原话)\.html$/,
  /^mentor-archives\/(?:first|batch10)\/[\p{L}\p{N}_-]+\/[A-Za-z0-9_-]+\/(?:阅读|回复\d+)\.html$/u,
  /^mentor-archives\/(?:first|batch10)\/[\p{L}\p{N}_-]+\/[A-Za-z0-9_-]+\/images\/[0-9a-f]{64}\.(?:jpg|jpeg|png|webp|gif)$/u,
];
const archivePolicy = "sandbox allow-same-origin; default-src 'none'; script-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

function fail(res, status, error, message) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error, message }));
}

function readOnly(method) {
  return method === 'GET' || method === 'HEAD';
}

function localOnly(pathname, method) {
  return /^\/api\/(?:login|local-agents\/codebuddy|view\/(?:player_sync|va_import))(?:\/|$)/.test(pathname)
    || (!readOnly(method) && /^\/api\/settings(?:\/|$)/.test(pathname));
}

// The local UI normally forwards the request to a backend running without VRA_REMOTE.
// A mobile client may select a configured provider, but cannot supply a backend network destination.
async function checkedBody(req, pathname) {
  if (readOnly(req.method) || req.method === 'DELETE') {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) {
      throw { status: 400, code: 'bad_request', message: '该操作不接收请求体。' };
    }
    return undefined;
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) {
    throw { status: 415, code: 'bad_content_type', message: '工作台写入请求需要 JSON。' };
  }
  const large = ['/api/import', '/api/reports', '/api/preference-backup', '/api/view/player_analysis'].includes(pathname);
  const limit = large ? 36 * 1024 * 1024 : 256 * 1024;
  const chunks = [];
  let length = 0;
  const tooLarge = { status: 413, code: 'body_too_large', message: '请求体过大。' };
  if (Number(req.headers['content-length']) > limit) throw tooLarge;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) throw tooLarge;
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  let customAddress = false;
  try {
    JSON.parse(body.toString('utf8') || '{}', (key, value) => {
      if (key === 'baseURL' && value !== '' && value !== null) customAddress = true;
      return value;
    });
  } catch {
    throw { status: 400, code: 'bad_json', message: '请求体不是有效 JSON。' };
  }
  if (customAddress) throw { status: 403, code: 'remote_base_url_forbidden', message: '手机端请使用 WorkBuddy 或模板默认的模型地址。' };
  return body;
}

async function proxyApi(req, res, url, ui) {
  if (localOnly(url.pathname, req.method)) return fail(res, 403, 'remote_forbidden', '这项设置需要在本机工作台操作。');
  let body;
  try { body = await checkedBody(req, url.pathname); }
  catch (error) {
    req.resume();
    return fail(res, error.status || 400, error.code || 'bad_request', error.message);
  }
  if (res.destroyed) return;
  // Construct headers from scratch. The existing loopback UI adds its own API token.
  const headers = { origin: ui.origin, 'x-askill-remote': '1' };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = body.length;
  }
  const upstream = http.request(ui, { method: req.method, path: url.pathname + url.search, headers }, reply => {
    if (reply.statusCode >= 300 && reply.statusCode < 400) {
      reply.resume();
      return fail(res, 502, 'unexpected_redirect', '本机 API 返回了意外的重定向。');
    }
    for (const name of ['content-type', 'content-disposition', 'content-security-policy', 'x-accel-buffering']) {
      if (reply.headers[name]) res.setHeader(name, reply.headers[name]);
    }
    res.writeHead(reply.statusCode);
    res.flushHeaders();
    pipeline(reply, res, () => {});
  });
  res.once('close', () => upstream.destroy());
  upstream.on('error', () => fail(res, 502, 'api_unreachable', '请检查本机工作台是否仍在运行。'));
  upstream.end(body);
}

function staticPage(req, res, pathname, dist) {
  if (!readOnly(req.method)) return fail(res, 405, 'method_not_allowed', '页面只接受读取请求。');
  let name = 'index.html';
  if (pathname.startsWith('/assets/')) {
    name = decodeURIComponent(pathname.slice(1));
    if (!/^assets\/[\p{L}\p{N}._-]+$/u.test(name) || !Object.hasOwn(mime, path.extname(name))) {
      return fail(res, 404, 'not_found', '找不到这项静态资源。');
    }
  } else if (pathname === '/mentor-archives' || pathname.startsWith('/mentor-archives/')) {
    name = decodeURIComponent(pathname.slice(1));
    if (!archiveRoutes.some(route => route.test(name))) return fail(res, 404, 'not_found', '找不到这项原帖档案。');
  } else if (pathname !== '/index.html' && (/\/(?:[.@]|src\/|node_modules\/)/.test(pathname) || /\.(?:js|mjs|tsx?|jsx|html|map|json|css)$/i.test(pathname))) {
    return fail(res, 404, 'not_found', '找不到这项静态资源。');
  }
  const file = path.join(dist, name);
  if (!fs.existsSync(file) || path.relative(dist, fs.realpathSync.native(file)) !== path.normalize(name) || !fs.statSync(file).isFile()) {
    return fail(res, 404, 'not_found', '找不到这项静态资源。');
  }
  const extension = path.extname(file);
  res.setHeader('Content-Type', mime[extension]);
  if (name.startsWith('mentor-archives/') && extension === '.html') res.setHeader('Content-Security-Policy', archivePolicy);
  if (req.method === 'HEAD') return res.end();
  pipeline(fs.createReadStream(file), res, () => {});
}

export async function startGateway({ uiUrl, repo }) {
  const instance = await verifyWorkBuddyInstance({ uiURL: uiUrl, repo });
  const ui = new URL(instance.uiURL);
  const dist = path.join(fs.realpathSync.native(repo), 'desktop', 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html')) || !fs.existsSync(path.join(dist, 'assets')) ||
      path.relative(dist, fs.realpathSync.native(dist)) !== '') {
    throw new Error('请先在当前项目 desktop 目录运行 npm run build，生成手机页面后重试。');
  }
  const { remoteAccessMiddlewares } = await import(pathToFileURL(path.join(repo, 'desktop/remote-access.ts')).href);
  const password = randomBytes(32).toString('base64url');
  // The mobile tunnel is HTTPS-only. Force Secure even when the tunnel rewrites Host and terminates TLS.
  const [gate, guard] = remoteAccessMiddlewares(password, { publicUrl: 'https://mobile.invalid' });
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    let url;
    try {
      const rawPath = req.url.split('?')[0];
      if (!rawPath.startsWith('/') || /\/\/|\\|%2f|%5c|(?:^|\/)\.{1,2}(?:\/|$)/i.test(decodeURI(rawPath))) throw Error();
      url = new URL(req.url, 'http://gateway.invalid');
      // API paths are compared to backend routes; escaped delimiters or dot segments must never change that comparison.
      if (url.pathname.startsWith('/api/') && /%2[ef]|%5c/i.test(rawPath)) throw Error();
    } catch { return fail(res, 400, 'bad_request', '路径无效。'); }
    gate(req, res, () => guard(req, res, () => {
      if (!['GET', 'HEAD', 'POST', 'DELETE'].includes(req.method)) return fail(res, 405, 'method_not_allowed', '不支持此请求方法。');
      if (!readOnly(req.method) && !req.headers.origin && req.headers['sec-fetch-site'] !== 'same-origin') {
        return fail(res, 403, 'forbidden_origin', '请从手机工作台页面发起操作。');
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        void proxyApi(req, res, url, ui).catch(() => fail(res, 502, 'api_unreachable', '本机服务连接失败。'));
      } else {
        try { staticPage(req, res, url.pathname, dist); }
        catch { fail(res, 404, 'not_found', '找不到这项静态资源。'); }
      }
    }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    password,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}
