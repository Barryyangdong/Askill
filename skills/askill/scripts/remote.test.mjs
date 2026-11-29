import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { controlRemote, runRemote } from './remote.mjs';

function localControl(repo) {
  const windows = process.platform === 'win32';
  const id = createHash('sha256').update(JSON.stringify([os.homedir(), windows ? repo.toLowerCase() : repo])).digest('hex').slice(0, 32);
  const dir = windows ? path.join(os.tmpdir(), 'askill-mobile') : '/tmp/askill-mobile-' + process.getuid();
  return { key: path.join(dir, id + '.key'), address: windows ? '\\\\.\\pipe\\askill-mobile-' + id : path.join(dir, id + '.sock') };
}

function sendRaw(address, makeRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(address);
    let reply = '', sent = false;
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.on('data', part => {
      reply += part;
      if (!sent && reply.includes('\n')) {
        sent = true;
        socket.write(JSON.stringify(makeRequest(reply.trim())) + '\n');
        reply = '';
      }
    });
    socket.on('end', () => resolve(reply));
  });
}

function fixture(t) {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'askill-tunnel-test-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  t.after(() => fs.rmSync(localControl(repo).key, { force: true }));
  const controller = new AbortController();
  const options = { repo, uiUrl: 'http://127.0.0.1:5942', signal: controller.signal };
  const launched = Promise.withResolvers();
  const published = Promise.withResolvers();
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null,
    kill(signal = 'SIGTERM') {
      this.signalCode = signal;
      this.stdout.end();
      this.stderr.end();
      queueMicrotask(() => this.emit('close', null));
      return true;
    },
  });
  const close = t.mock.fn(async () => {});
  const deps = {
    startGateway: async ({ uiUrl, repo: selected }) => {
      assert.equal(selected, repo);
      assert.equal(uiUrl, options.uiUrl);
      return { url: 'http://127.0.0.1:43129', password: 'fixture-pass', close };
    },
    launch(url) { assert.equal(url, 'http://127.0.0.1:43129'); launched.resolve(); return child; },
    input: new PassThrough(), log: line => published.resolve(JSON.parse(line)),
  };
  return { repo, options, deps, launched, published, child, controller, close };
}

test('a single foreground tunnel publishes after address and registration, another invocation can check and stop it', async t => {
  const { repo, options, deps, launched, published, child, close } = fixture(t);
  assert.deepEqual(await controlRemote(repo, 'status'), { state: 'stopped' });
  const running = runRemote(options, deps);
  await launched.promise;
  await assert.rejects(runRemote(options, deps), /已有手机访问会话/);
  child.stdout.write(' | https://mobile-example.try');
  child.stdout.write('cloudflare.com |\n');
  assert.deepEqual(await controlRemote(repo, 'status'), { state: 'starting' });
  child.stderr.write('INF Registered tunnel connection connIndex=0\n');
  const ready = await published.promise;
  assert.deepEqual(ready, { state: 'running', url: 'https://mobile-example.trycloudflare.com/?access=fixture-pass' });
  assert.deepEqual(await controlRemote(repo, 'status'), ready);
  assert.deepEqual(await controlRemote(repo, 'stop'), { state: 'stopped' });
  await running;
  assert.equal(child.signalCode, 'SIGTERM');
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(await controlRemote(repo, 'status'), { state: 'stopped' });
});

test('a failed gateway never starts the tunnel and a fresh invocation can retry', async t => {
  const { options, deps, launched, controller, close } = fixture(t);
  await assert.rejects(runRemote(options, { ...deps, startGateway: async () => { throw Error('instance mismatch'); } }), /instance mismatch/);
  const retry = runRemote(options, deps);
  await launched.promise;
  controller.abort();
  await retry;
  assert.equal(close.mock.callCount(), 1);
});

test('knowing the pipe name or replaying a signed request cannot read the link or stop the owner', async t => {
  const { repo, options, deps, launched, child, published } = fixture(t);
  const running = runRemote(options, deps);
  await launched.promise;
  child.stderr.write('https://mobile-test.trycloudflare.com\nINF Registered tunnel connection\n');
  const ready = await published.promise;
  const { address, key } = localControl(repo);
  const signingKey = fs.readFileSync(key, 'utf8');
  let captured;
  try {
    const reply = await sendRaw(address, challenge => {
      const nonce = '0'.repeat(32);
      const tag = createHmac('sha256', signingKey).update(JSON.stringify(['request', challenge, nonce, 'status'])).digest('hex');
      captured = ['status', nonce, tag];
      return captured;
    });
    assert.deepEqual(JSON.parse(reply)[0], ready);
    assert.equal(await sendRaw(address, () => captured), '');
    assert.equal(await sendRaw(address, () => ['stop', captured[1], captured[2]]), '');
    assert.deepEqual(await controlRemote(repo, 'status'), ready);
  } finally {
    await controlRemote(repo, 'stop');
    await running;
  }
});

test('a wrong URL suffix does not publish a link and timeout shuts down both components', async t => {
  const { options, deps, launched, child, close } = fixture(t);
  const ended = assert.rejects(runRemote(options, { ...deps, timeoutMs: 50, log: () => assert.fail('unexpected link') }), /时限/);
  await launched.promise;
  child.stderr.write('https://wrong.trycloudflare.com.example.org\nINF Registered tunnel connection\n');
  await ended;
  assert.equal(child.signalCode, 'SIGTERM');
  assert.equal(close.mock.callCount(), 1);
});

test('a missing binary closes the gateway and leaves the workbench running', async t => {
  const { options, deps, close } = fixture(t);
  await assert.rejects(runRemote(options, { ...deps, launch: () => { throw Error('missing cloudflared'); } }), /missing cloudflared/);
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(await controlRemote(options.repo, 'status'), { state: 'stopped' });
});
