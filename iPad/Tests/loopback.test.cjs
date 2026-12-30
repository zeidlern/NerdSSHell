'use strict';
// node --test iPad/Tests/loopback.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { BaseAgent, Client, utils } = require('ssh2');
const { fingerprint } = require('../../src/core.cjs');
const { version, discovery, createArgs, guardArgs, quote } = require('./loopback.cjs');

async function until(predicate) {
  for (let i = 0; i < 500; ++i) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Fixture deadline expired');
}

async function fixture(t, ...args) {
  const child = spawn(process.execPath, [require.resolve('./loopback.cjs'), '--exit-on-eof', ...args]);
  const events = [], clients = new Set();
  let diagnostic = '';
  child.stderr.on('data', data => { diagnostic += data; });
  const ended = once(child, 'exit');
  t.after(async () => {
    // Let SSH2 flush its channel closes before ending the server. Killing it
    // on the same tick can reset a successful SFTP transfer during cleanup.
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      clients.forEach(client => client.end());
      await until(() => clients.size === 0);
    } finally { child.stdin.end(); }
    const [code] = await ended;
    clearTimeout(timer);
    assert.equal(code, 0);
    assert.equal(diagnostic.length, 0, 'no stderr output');
  });
  createInterface({ input: child.stdout }).on('line', line => events.push(JSON.parse(line)));
  await until(() => events.length || child.exitCode !== null);
  const ready = events[0];
  assert.equal(ready?.event, 'ready');
  assert.equal(ready.host, '127.0.0.1');
  assert.ok(ready.port > 0);
  assert.match(ready.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  async function connect(options = { password: 'fixture-only' }) {
    const client = new Client();
    clients.add(client);
    client.once('close', () => clients.delete(client));
    const connected = once(client, 'ready');
    client.connect({ host: ready.host, port: ready.port, username: 'fixture', readyTimeout: 3000,
      hostVerifier: key => fingerprint(key) === ready.fingerprint && key.includes('ecdsa-sha2-nistp256'), ...options });
    await connected;
    return client;
  }
  return { events, connect, child, ended };
}

const call = (target, method, ...args) => promisify(target[method]).call(target, ...args);
function collect(channel) {
  let output = '';
  channel.on('data', data => { output += data; });
  return () => output;
}

test('pinned loopback PTY echoes synthetic input, reports resize, refuses exec and shuts down', async t => {
  const { connect, events, child, ended } = await fixture(t);
  await assert.rejects(connect({ password: 'fixture-only', hostVerifier: () => false }));
  await assert.rejects(connect({ password: 'incorrect' }));
  await assert.rejects(connect({ username: 'other', password: 'fixture-only' }));
  const client = await connect();
  await assert.rejects(call(client, 'exec', version));
  const shell = await call(client, 'shell', { rows: 32, cols: 99 });
  const output = collect(shell);
  await until(() => output().includes('NERDSSHELL_READY'));
  shell.setWindow(41, 105, 0, 0);
  shell.write('INPUT_MARKER\r');
  await until(() => output().includes('INPUT_MARKER'));
  assert.ok(events.some(event => event.event === 'window-change' && event.cols === 105 && event.rows === 41));
  assert.equal(events.filter(event => event.event === 'authenticated').length, 1);
  assert.doesNotMatch(JSON.stringify(events), /INPUT_MARKER|fixture-only|incorrect/);
  child.kill('SIGTERM');
  assert.deepEqual(await ended, [0, null]);
});

test('authorized synthetic Ed25519 public key only', async t => {
  const folder = path.resolve(__dirname, '../../.local/fixture');
  fs.mkdirSync(folder, { mode: 0o700, recursive: true });
  const pub = path.join(folder, randomUUID() + '.pub');
  const key = utils.generateKeyPairSync('ed25519');
  fs.writeFileSync(pub, key.public, { mode: 0o600, flag: 'wx' });
  t.after(() => fs.unlinkSync(pub));
  const { connect } = await fixture(t, '--public-key', pub);
  await assert.rejects(connect({ privateKey: utils.generateKeyPairSync('ed25519').private }));
  let offered = false;
  class InvalidSignature extends BaseAgent {
    getIdentities(done) { done(null, [utils.parseKey(key.public)]); }
    sign(_key, _blob, _options, done) { offered = true; done(null, Buffer.alloc(64)); }
  }
  await assert.rejects(connect({ agent: new InvalidSignature() }), /authentication methods failed/i);
  assert.equal(offered, true, 'a public key probe alone cannot authenticate');
  await connect({ privateKey: key.private });
});

test('loopback accepts exactly one uploaded public key for this run only', async t => {
  const { connect, events } = await fixture(t, '--enroll-test-key');
  const pair = utils.generateKeyPairSync('ed25519');
  const other = utils.generateKeyPairSync('ed25519');
  await assert.rejects(connect({ privateKey: pair.private }));
  const sftp = await call(await connect(), 'sftp');
  await call(sftp, 'writeFile', '/fixture-key.pub', Buffer.from(pair.public.trim()), { flag: 'wx' });
  await assert.rejects(call(sftp, 'writeFile', '/fixture-key.pub', Buffer.from(other.public.trim()), { flag: 'wx' }));
  await assert.rejects(connect({ privateKey: other.private }));
  await connect({ privateKey: pair.private });
  assert.equal(events.filter(e => e.event === 'public-key-added').length, 1);
  sftp.end();
});

test('SFTP is in-memory, exclusive, bounded and separate from the shell', async t => {
  const { connect } = await fixture(t);
  const client = await connect();
  const shell = await call(client, 'shell', { rows: 24, cols: 80 });
  const output = collect(shell);
  const sftp = await call(client, 'sftp');
  assert.equal(await call(sftp, 'realpath', '.'), '/');
  const list = await call(sftp, 'readdir', '/workspace');
  assert.equal(list[0].filename, 'README.md');
  assert.ok(list[0].attrs.isFile());
  const filename = '/workspace/test.txt';
  const bytes = Buffer.alloc(96005, 42);
  await call(sftp, 'writeFile', filename, bytes, { flag: 'wx' });
  assert.equal((await call(sftp, 'stat', filename)).mode, 0o100600);
  await assert.rejects(call(sftp, 'writeFile', filename, Buffer.from('other'), { flag: 'wx' }));
  await assert.rejects(call(sftp, 'open', '/workspace/../test.txt', 'wx'));
  await assert.rejects(call(sftp, 'open', '/unknown-directory/file', 'wx'));
  await assert.rejects(call(sftp, 'symlink', filename, '/workspace/link'));
  await assert.rejects(call(sftp, 'writeFile', '/workspace/oversized', Buffer.alloc(2 ** 20 + 1), { flag: 'wx' }));
  const second = await call(client, 'sftp');
  assert.deepEqual(await call(second, 'readFile', filename), bytes);
  const handle = await call(sftp, 'open', filename, 'r');
  await assert.rejects(call(second, 'fstat', handle));
  await call(sftp, 'close', handle);
  sftp.end();
  second.end();
  shell.write('AFTER_TRANSFER\r');
  await until(() => output().includes('AFTER_TRANSFER'));
});

test('isolated tmux preserves a real guarded pane and refuses unrelated commands', async t => {
  const { connect, events } = await fixture(t, '--tmux');
  const client = await connect();
  const run = async command => {
    const channel = await call(client, 'exec', command);
    const output = collect(channel);
    const [code] = await once(channel, 'close');
    assert.equal(code, 0);
    return output().trim();
  };
  assert.match(await run(version), /^tmux /);
  const initial = await run(discovery);
  assert.match(initial, /^\$0 \| workspace \| \|[0-9a-f-]{36}$/);
  const legacy = initial.split('|').at(-1);
  assert.equal(await run('tmux ' + guardArgs('$0', legacy, true, false).map(quote).join(' ')), 'NERDSSHELL_READY');
  const token = randomUUID();
  const create = 'tmux ' + createArgs(token).map(quote).join(' ');
  await assert.rejects(run(discovery + ' ; echo UNEXPECTED'));
  await assert.rejects(run(create.replace('new-session', 'not-a-creation')));
  assert.equal(await run(discovery), initial);
  const id = await run(create);
  assert.equal(id, '$1');
  const expected = initial + '\n' + id + ' | iPad-' + token.slice(0, 8) + ' | ' + token + '|' + token;
  assert.deepEqual((await run(discovery)).split('\n').sort(), expected.split('\n').sort());
  const prepare = key => 'tmux ' + guardArgs(id, key, false, false).map(quote).join(' ');
  assert.equal(await run(prepare(randomUUID())), '');
  assert.equal(await run(prepare(token)), 'NERDSSHELL_READY');
  const attach = 'exec tmux ' + guardArgs(id, token, false, true).map(quote).join(' ');
  const options = { pty: { rows: 28, cols: 96 } };
  await assert.rejects(run(attach));
  await assert.rejects(call(client, 'exec', attach + '\n', options));
  const staleCommand = 'exec tmux ' + guardArgs(id, randomUUID(), false, true).map(quote).join(' ');
  const stale = await call(client, 'exec', staleCommand, options);
  const denied = collect(stale);
  await once(stale, 'close');
  assert.ok(denied().includes('Session identity or tmux policy changed. Refresh sessions.'));
  const first = await call(client, 'exec', attach, options);
  const screen = collect(first);
  await until(() => screen().includes('Loopback'));
  first.write('PERSISTENT_MARKER\r');
  await until(() => screen().includes('PERSISTENT_MARKER'));
  first.close();
  await once(first, 'close');
  await until(() => events.filter(event => event.event === 'detached').length === 2);
  client.end();
  const second = await call(await connect(), 'exec', attach, options);
  const restored = collect(second);
  await until(() => restored().includes('PERSISTENT_MARKER'));
  assert.equal(events.filter(event => event.event === 'create').length, 1);
  second.close();
});

test('tmux refuses unsafe effective options before mutation and again at attach', t => {
  const base = path.resolve(__dirname, '../../.local/tmux-safe');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const cwd = fs.mkdtempSync(path.join(base, 'options-'));
  const options = { cwd, timeout: 3000, encoding: 'utf8',
    env: { HOME: cwd, SHELL: '/bin/sh', PATH: process.env.PATH, TERM: 'xterm', LANG: 'en_US.UTF-8' } };
  const prefix = ['-S', './socket', '-f', '/dev/null'];
  const run = (...args) => execFileSync('tmux', [...prefix, ...args], options);
  t.after(() => {
    spawnSync('tmux', [...prefix, '-N', 'kill-server'], options);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  const token = randomUUID();
  run('new-session', '-d', '-s', 'test', '/bin/cat', '-u', ';', 'set-option', '-t', '$0', '@nerdsshell-id', token);
  const prepare = guardArgs('$0', token, false, false).slice(1);
  const attach = guardArgs('$0', token, false, true).slice(1);
  const inspect = ['display-message', '-p', '-t', '$0', '#{exit-unattached} #{detach-on-destroy}', ';',
    'show-options', '-t', '$0', '-qv', 'destroy-unattached'];
  const defaults = run('-N', ...inspect).trim();
  assert.match(defaults, /^(0|off) (on|1)$/);
  const refusal = 'Session identity or tmux policy changed. Refresh sessions.\n';
  // Only this disposable server receives the test options. A local
  // destroy-unattached override, a readiness marker or an attach would fail
  // the exact output check. Use one command queue so exit-unattached cannot
  // shut down the server between setting the option and evaluating the guards.
  const [keep, detach] = defaults.split(' ');
  const modes = ['off'];
  const [, major, minor] = /^tmux (\d+)\.(\d+)/.exec(run('-V'));
  if (Number(major) > 3 || Number(minor) >= 8) modes.push('no-detached', 'previous', 'next');
  for (const mode of modes) {
    const result = run('-N', 'set-option', '-t', '$0', 'detach-on-destroy', mode, ';',
      ...prepare, ';', ...attach, ';', ...inspect);
    assert.equal(result, refusal + keep + ' ' + (detach === '1' ? '0' : mode) + '\n');
  }
  const result = run('-N', 'set-option', '-t', '$0', 'detach-on-destroy', 'on', ';',
    'set-option', '-s', 'exit-unattached', 'on', ';', ...prepare, ';', ...attach, ';', ...inspect);
  assert.equal(result, refusal + (keep === '0' ? '1' : 'on') + ' ' + detach + '\n');
});
