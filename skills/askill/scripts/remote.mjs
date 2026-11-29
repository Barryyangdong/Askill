import { spawn } from 'node:child_process';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const windows = process.platform === 'win32';
const offline = { state: 'stopped' };

function endpoint(repo, create) {
  if (!repo || !path.isAbsolute(repo)) throw new Error('--repo 需要项目绝对路径。');
  const project = fs.realpathSync.native(repo);
  if (!fs.statSync(project).isDirectory()) throw new Error('--repo 需要项目目录。');
  // The user-private directory keeps local IPC outside source packages and backups.
  const dir = windows ? path.join(os.tmpdir(), 'askill-mobile') : '/tmp/askill-mobile-' + process.getuid();
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(dir)) return null;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || (!windows && (st.uid !== process.getuid() || (st.mode & 0o077)))) {
    throw new Error('手机访问的本机控制目录权限异常。');
  }
  const id = createHash('sha256').update(JSON.stringify([os.homedir(), windows ? project.toLowerCase() : project])).digest('hex').slice(0, 32);
  // The address can be enumerated. Keep a separate user-private signing key.
  const keyFile = path.join(dir, id + '.key');
  if (create) {
    try { fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  if (!fs.existsSync(keyFile)) return null;
  const key = fs.readFileSync(keyFile, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('本机控制通道初始化未完成，请稍后重试。');
  return { address: windows ? '\\\\.\\pipe\\askill-mobile-' + id : path.join(dir, id + '.sock'), key };
}

function sign(key, ...fields) {
  return createHmac('sha256', key).update(JSON.stringify(fields)).digest('hex');
}

function validSignature(expected, actual) {
  return typeof actual === 'string' && /^[a-f0-9]{64}$/.test(actual)
    && timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

function exchange(endpoint, command) {
  if (!endpoint) return Promise.resolve(offline);
  const { address, key } = endpoint;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(address);
    let reply = '';
    const clientNonce = randomBytes(16).toString('hex');
    let serverNonce;
    socket.setEncoding('utf8').setTimeout(command === 'stop' ? 60000 : 5000);
    socket.on('timeout', () => socket.destroy(new Error('等待本机隧道会话响应超时。')));
    socket.on('data', part => {
      reply += part;
      if (reply.length > 4096) return socket.destroy(new Error('本机控制响应过长。'));
      if (!serverNonce && reply.includes('\n')) {
        serverNonce = reply.trim();
        if (!/^[a-f0-9]{32}$/.test(serverNonce)) return socket.destroy(new Error('本机控制会话认证失败。'));
        reply = '';
        socket.write(JSON.stringify([command, clientNonce, sign(key, 'request', serverNonce, clientNonce, command)]) + '\n');
      }
    });
    socket.on('error', err => {
      if (['ENOENT', 'ECONNREFUSED'].includes(err.code)) resolve(offline);
      else reject(err);
    });
    socket.on('end', () => {
      try {
        const [result, proof] = JSON.parse(reply);
        if (!validSignature(sign(key, 'response', serverNonce, clientNonce, result), proof)) throw Error();
        resolve(result);
      } catch { reject(new Error('未收到经过认证的本机会话状态。')); }
    });
  });
}

export function controlRemote(repo, command) {
  if (!['status', 'stop'].includes(command)) throw new Error('无效的本机控制命令。');
  return exchange(endpoint(repo, false), command);
}

function listen(server, address) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => { server.off('error', reject); resolve(); });
  });
}

async function startControl(endpoint, command) {
  const { address, key } = endpoint;
  const server = net.createServer(socket => {
    let request = '';
    const serverNonce = randomBytes(16).toString('hex');
    socket.setEncoding('utf8').setTimeout(3000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.write(serverNonce + '\n');
    socket.on('data', async function read(chunk) {
      request += chunk;
      if (request.length > 200) return socket.destroy();
      if (!request.includes('\n')) return;
      socket.off('data', read);
      let fields;
      try { fields = JSON.parse(request); } catch { return socket.destroy(); }
      if (!Array.isArray(fields)) return socket.destroy();
      const [name, clientNonce, proof] = fields;
      if (!['status', 'stop'].includes(name) || typeof clientNonce !== 'string' || !/^[a-f0-9]{32}$/.test(clientNonce)
        || !validSignature(sign(key, 'request', serverNonce, clientNonce, name), proof)) return socket.destroy();
      socket.setTimeout(0);
      const result = await command(name);
      socket.end(JSON.stringify([result, sign(key, 'response', serverNonce, clientNonce, result)]));
    });
  });
  try { await listen(server, address); }
  catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    const busy = new Error('这个项目已有手机访问会话或正在启动，请使用 --status 查看。');
    if (windows || (await exchange(endpoint, 'status')).state !== 'stopped') throw busy;
    // Unix keeps the socket filename after a hard crash. Serialize stale-file recovery
    // and probe again under the lock so a concurrent restart cannot unlink a live socket.
    const lock = address + '.recover';
    try { fs.mkdirSync(lock, { mode: 0o700 }); }
    catch (lockErr) { if (lockErr.code === 'EEXIST') throw busy; throw lockErr; }
    try {
      if ((await exchange(endpoint, 'status')).state !== 'stopped') throw busy;
      fs.rmSync(address, { force: true });
      await listen(server, address);
    } finally { fs.rmdirSync(lock); }
  }
  return () => new Promise(resolve => server.close(resolve));
}

function launchCloudflared(url) {
  // Resolve only from explicit absolute PATH directories; Windows normally searches
  // the working directory first when spawning a bare executable name.
  const name = windows ? 'cloudflared.exe' : 'cloudflared';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const exe = path.join(dir, name);
    try {
      if (!fs.statSync(exe).isFile()) continue;
      fs.accessSync(exe, fs.constants.X_OK);
    } catch { continue; }
    // A user's named tunnel configuration (or TUNNEL_NAME) can otherwise select
    // a different ingress or create a persistent route instead of this Quick Tunnel.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TUNNEL_/i.test(key)));
    return spawn(exe, ['tunnel', '--config=', '--no-autoupdate', '--loglevel', 'info', '--url', url], {
      env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  throw new Error('PATH 中没有可执行的官方 cloudflared，请先安装再重试。');
}

export async function runRemote({ repo, uiUrl, signal }, deps = {}) {
  const log = deps.log ?? console.log;
  const finished = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  let state = { state: 'starting' };
  const stop = (err) => {
    state = { state: 'stopping' };
    finished.resolve(err);
  };
  const closeControl = await startControl(endpoint(repo, true), async command => {
    if (command === 'status') return state;
    stop();
    await stopped.promise;
    return offline;
  });
  const onSignal = () => stop();
  signal?.addEventListener('abort', onSignal, { once: true });
  const input = createInterface({ input: deps.input ?? process.stdin, terminal: false });
  input.on('line', line => {
    if (line.trim() === 'stop') stop();
    if (line.trim() === 'status') log(JSON.stringify(state));
  });
  let gateway, child, closed, timer;
  try {
    if (signal?.aborted || state.state === 'stopping') return;
    const startGateway = deps.startGateway ?? (await import('./remote-gateway.mjs')).startGateway;
    gateway = await startGateway({ repo, uiUrl });
    if (state.state === 'stopping') return;
    child = (deps.launch ?? launchCloudflared)(gateway.url);
    closed = new Promise(resolve => child.once('close', resolve));
    child.once('error', err => stop(new Error('cloudflared 启动失败：' + err.message)));
    child.once('close', code => stop(new Error('cloudflared 已退出（' + code + '）。')));
    let publicOrigin, connected = false;
    const readLog = line => {
      if (state.state !== 'starting') return;
      // Match the complete URL in the Quick Tunnel banner, not an arbitrary log prefix.
      const match = line.match(/(?:^|[\s|])(https:\/\/[a-z0-9-]+\.trycloudflare\.com)(?=[\s|]|$)/i);
      if (match) publicOrigin = match[1];
      if (/\bRegistered tunnel connection\b/i.test(line)) connected = true;
      if (publicOrigin && connected) {
        clearTimeout(timer);
        const link = new URL(publicOrigin);
        link.searchParams.set('access', gateway.password);
        state = { state: 'running', url: link.href };
        log(JSON.stringify(state));
      }
    };
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream, terminal: false }).on('line', readLog);
    }
    timer = setTimeout(() => stop(new Error('cloudflared 未能在时限内取得公网地址并连接 Cloudflare。')), deps.timeoutMs ?? 90000);
    const err = await finished.promise;
    if (err) throw err;
  } finally {
    clearTimeout(timer);
    input.close();
    signal?.removeEventListener('abort', onSignal);
    try {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill();
        const force = setTimeout(() => child.kill('SIGKILL'), 3000);
        try { await closed; } finally { clearTimeout(force); }
      }
    } finally {
      try { await gateway?.close(); }
      finally { stopped.resolve(); await closeControl(); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      repo: { type: 'string' }, 'ui-url': { type: 'string' },
      status: { type: 'boolean' }, stop: { type: 'boolean' },
    } });
    if (values.status || values.stop) {
      if (values.status && values.stop) throw new Error('请分别使用 --status 和 --stop。');
      console.log(JSON.stringify(await controlRemote(values.repo, values.stop ? 'stop' : 'status')));
    } else {
      if (!values['ui-url']) throw new Error('请通过 --ui-url 指定本机工作台的实际页面地址。');
      const controller = new AbortController();
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(windows ? ['SIGBREAK'] : [])]) {
        process.once(name, () => controller.abort());
      }
      await runRemote({ repo: values.repo, uiUrl: values['ui-url'], signal: controller.signal });
    }
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
