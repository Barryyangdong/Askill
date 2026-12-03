// 官方源连不上时改走国内镜像：全部用注入的假 npm 和假官方元数据，不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installCLI, PACKAGE, runNode } from './install-codebuddy.mjs';

const OFFICIAL = 'https://registry.npmjs.org';
const MIRROR = 'https://registry.npmmirror.com';
const OFFICIAL_SHA = 'sha512-officialcodebuddy==';

function writeFixture(prefix, { name = PACKAGE, integrity = OFFICIAL_SHA, deps = {} } = {}) {
  const root = path.join(prefix, 'node_modules', '@tencent-ai', 'codebuddy-code');
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, version: '2.0.0', bin: { codebuddy: 'bin/codebuddy' } }));
  fs.writeFileSync(path.join(root, 'bin/codebuddy'), '#!/usr/bin/env node\n');
  fs.mkdirSync(path.join(prefix, 'node_modules/.bin'), { recursive: true });
  fs.writeFileSync(path.join(prefix, 'node_modules/.bin/codebuddy.ps1'), '# fixture');
  if (process.platform !== 'win32') fs.symlinkSync(path.join(root, 'bin/codebuddy'), path.join(prefix, 'node_modules/.bin/codebuddy'));
  const packages = { '': { dependencies: { [PACKAGE]: '2.0.0' } },
    ['node_modules/' + PACKAGE]: { version: '2.0.0', resolved: 'fixture', integrity } };
  for (const [dep, sha] of Object.entries(deps)) packages['node_modules/' + dep] = { version: '1.0.0', integrity: sha };
  packages['node_modules/' + PACKAGE + '/node_modules/bundled'] = { version: '1.0.0', inBundle: true };
  fs.writeFileSync(path.join(prefix, 'node_modules/.package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
}

function machine(t, { officialError = { network: true }, mirror = {}, official = { [PACKAGE + '/2.0.0']: OFFICIAL_SHA }, mirrorError } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askill-mirror-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefix = path.join(dir, '用户 tools');
  const commands = [], fetched = [], progress = [], checked = [];
  const run = async (_, args, opts) => {
    const registry = args.find(a => a.startsWith('--registry=')).slice('--registry='.length);
    commands.push([args[0], registry, opts?.timeoutMs]);
    if (args[0] === 'uninstall') { fs.rmSync(path.join(prefix, 'node_modules'), { recursive: true, force: true }); return; }
    if (registry === OFFICIAL && officialError) throw Object.assign(new Error('npm failed'), officialError);
    if (registry === MIRROR && mirrorError) throw Object.assign(new Error('mirror failed'), mirrorError);
    writeFixture(prefix, registry === OFFICIAL ? {} : mirror);
  };
  const fetchJson = async url => {
    fetched.push(url);
    assert.ok(url.startsWith(OFFICIAL + '/'), '校验值只认官方源');
    const key = decodeURIComponent(url.slice(OFFICIAL.length + 1));
    if (!(key in official)) throw new Error('offline');
    return { dist: { integrity: official[key] } };
  };
  const opts = { onProgress: m => progress.push(m), fetchJson, checkCli: async entry => { checked.push(entry); } };
  return { prefix, commands, fetched, progress, checked, opts, run, npm: path.join(dir, 'npm-cli.js') };
}

// 本机服务只转中文、不带网址的进度行
const plainChinese = lines => { for (const line of lines) { assert.match(line, /[一-鿿]/); assert.doesNotMatch(line, /https?:|registry\.|\.com/); } };

test('官方源能装就不碰镜像，也不额外联网核对；装完跑一次命令行', async t => {
  const m = machine(t, { officialError: null });
  const result = await installCLI(m.prefix, m.npm, m.run, m.opts);
  assert.deepEqual([result.source, result.integrity, result.reused], ['official', 'official', false]);
  assert.deepEqual(m.commands.map(c => c.slice(0, 2)), [['install', OFFICIAL]]);
  assert.ok(m.commands[0][2] > 0 && m.commands[0][2] <= 120_000, '官方源有自己的时限，慢了就换镜像');
  assert.deepEqual(m.fetched, []);
  assert.deepEqual(m.progress, []);
  assert.equal(m.checked.length, 1);
  assert.equal(result.entry, undefined, '不把包内入口路径交出去');
});

test('官方源超时或连不上：改从 npmmirror 装，逐个包和官方源校验值核对一致才算装好', async t => {
  const dep = 'left-pad';
  const m = machine(t, { mirror: { deps: { [dep]: 'sha512-leftpad==' } },
    official: { [PACKAGE + '/2.0.0']: OFFICIAL_SHA + ' sha1-legacy', [dep + '/1.0.0']: 'sha512-leftpad==' } });
  const result = await installCLI(m.prefix, m.npm, m.run, m.opts);
  assert.deepEqual([result.source, result.integrity], ['mirror', 'official_match']);
  assert.deepEqual(m.commands.map(c => c.slice(0, 2)), [['install', OFFICIAL], ['install', MIRROR]]);
  assert.deepEqual(m.fetched.sort(), [OFFICIAL + '/@tencent-ai%2fcodebuddy-code/2.0.0', OFFICIAL + '/left-pad/1.0.0'],
    '包内自带的依赖算在上层校验值里，不单独查');
  assert.equal(m.checked.length, 1);
  assert.equal(m.progress.length, 3);
  assert.match(m.progress.at(-1), /2 个安装包与 npm 官方源校验值一致/);
  plainChinese(m.progress);
});

test('镜像给的包和官方校验值不一致：卸掉、报错，不运行也不交给后面的授权', async t => {
  const m = machine(t, { mirror: { integrity: 'sha512-tampered==' } });
  await assert.rejects(installCLI(m.prefix, m.npm, m.run, m.opts), e => e.code === 'mirror_integrity_mismatch' && /不一致/.test(e.message));
  assert.equal(m.commands.at(-1)[0], 'uninstall');
  assert.equal(fs.existsSync(path.join(m.prefix, 'node_modules', '@tencent-ai', 'codebuddy-code')), false);
  assert.equal(m.checked.length, 0);
});

test('官方元数据也连不上：照样用镜像装好，但照实标为未核对；包名不对仍然拒绝', async t => {
  const m = machine(t, { official: {} });
  const result = await installCLI(m.prefix, m.npm, m.run, m.opts);
  assert.deepEqual([result.source, result.integrity], ['mirror', 'unchecked']);
  assert.match(m.progress.at(-1), /没能与官方核对/);
  plainChinese(m.progress);

  const wrong = machine(t, { mirror: { name: '@evil/codebuddy-code' } });
  await assert.rejects(installCLI(wrong.prefix, wrong.npm, wrong.run, wrong.opts), /Unexpected CLI package/);
  assert.equal(wrong.checked.length, 0);
});

test('本机权限问题不换源；两边都连不上给一句中文；命令行跑不起来不算装好', async t => {
  const local = machine(t, { officialError: { network: false } });
  await assert.rejects(installCLI(local.prefix, local.npm, local.run, local.opts), /npm failed/);
  assert.equal(local.commands.length, 1);

  const offline = machine(t, { mirrorError: { network: true } });
  await assert.rejects(installCLI(offline.prefix, offline.npm, offline.run, offline.opts),
    e => e.code === 'cli_download_failed' && /官方源和国内镜像都没下载成功/.test(e.message));

  const broken = machine(t, { officialError: null });
  broken.opts.checkCli = async () => { throw new Error('exit 1'); };
  await assert.rejects(installCLI(broken.prefix, broken.npm, broken.run, broken.opts), e => e.code === 'cli_not_runnable');
});

test('npm 的报错按类别判断是不是网络问题，超时也算网络问题', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askill-npm-errors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  const script = body => { const file = path.join(dir, `npm ${n++}.cjs`); fs.writeFileSync(file, body); return file; };
  await assert.rejects(runNode(script("process.stderr.write('npm ERR! code ETIMEDOUT\\n'); process.exit(1)"), []), e => e.network === true);
  await assert.rejects(runNode(script("process.stderr.write('npm ERR! code ECONNRESET EACCES\\n'); process.exit(1)"), []), e => e.network === false);
  await assert.rejects(runNode(script('process.exit(1)'), []), e => e.network === false);
  await assert.rejects(runNode(script('setTimeout(() => {}, 5000)'), [], { timeoutMs: 50 }), e => e.network === true && /timed out/.test(e.message));
});
