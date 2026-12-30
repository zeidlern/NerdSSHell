'use strict';
// Run with the desktop lockfile dependencies installed. Use only synthetic input.
// --tmux needs tmux 3.2+ and node-pty. It seeds one legacy session and accepts
// only TmuxService discovery, explicit creation and guarded attachment. The
// isolated panes run cat. Standard shells echo without running commands.
// SFTP permits read and exclusive sequential upload (1 MiB per file).
// node iPad/Tests/loopback.cjs [--public-key synthetic.pub] [--tmux] [--exit-on-eof]
// Fixture account: fixture / fixture-only. Verify the first JSON line's fingerprint.
const fs = require('node:fs');
const { posix } = require('node:path');
const { parseArgs } = require('node:util');
const { randomBytes } = require('node:crypto');
const { Server, utils } = require('ssh2');
const { fingerprint } = require('../../src/core.cjs');

const { OPEN_MODE: flags, STATUS_CODE: status } = utils.sftp;
const report = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));

function readPublicKey(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096) throw Error();
    const line = fs.readFileSync(fd, 'utf8').trim();
    if (!/^(ssh-ed25519|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*( [^\r\n]*)?$/.test(line)) throw Error();
    const key = utils.parseKey(line);
    if (key instanceof Error || key.isPrivateKey() || key.type !== line.split(' ')[0]) throw Error();
    return key;
  } finally { fs.closeSync(fd); }
}

function authenticate(request, key, showcase) {
  if (request.username === 'fixture' || (showcase && ['dev', 'ops'].includes(request.username))) {
    if (request.method === 'password' && request.password === 'fixture-only') return request.accept();
    if (request.method === 'publickey' && key && request.key.algo === key.type &&
        request.key.data.equals(key.getPublicSSH())) {
      // ssh2 answers an unsigned key query with PK_OK only. A signed offer
      // must independently match the key and verify the session-bound blob.
      if (!request.signature || key.verify(request.blob, request.signature, request.hashAlgo) === true) {
        return request.accept();
      }
    }
  }
  request.reject(key ? ['password', 'publickey'] : ['password']);
}

// The entire SFTP filesystem lives in this map. A server's working directory
// alone would not confine SFTP to fixture data. Handles belong to one channel.
function filesystem(showcase, enroll) {
  const entry = bytes => ({ bytes, time: Math.floor(Date.now() / 1000) });
  const files = new Map([
    ['/', entry()], ['/workspace', entry()],
    ['/workspace/README.md', entry(Buffer.from('NerdSSHell loopback workspace\n'))]
  ]);
  if (showcase) {
    for (const name of ['docs', 'models', 'src', 'tests']) files.set('/workspace/' + name, entry());
    for (const name of ['CHANGELOG.md', 'Package.swift', 'build.log', 'settings.example.json']) {
      files.set('/workspace/' + name, entry(Buffer.from('Sample workspace file\n'.repeat(name.length * 6))));
    }
  }
  const attrs = file => ({
    mode: file.bytes ? 0o100600 : 0o40700, size: file.bytes?.length ?? 0,
    uid: 1000, gid: 1000, atime: file.time, mtime: file.time
  });
  const name = (filename, file) => ({ filename, longname: filename, attrs: attrs(file) });
  function canonical(path) {
    if (!path || path.length > 256 || /[\x00-\x1f\x7f]/.test(path) || path.split('/').includes('..')) return null;
    return posix.resolve('/', path);
  }

  return sftp => {
    const handles = new Map();
    const fail = id => sftp.status(id, status.FAILURE);
    const missing = id => sftp.status(id, status.NO_SUCH_FILE);
    const lookup = bytes => handles.get(bytes.toString('hex'));
    function open(id, handle) {
      if (handles.size >= 64) return fail(id);
      const key = randomBytes(16);
      handles.set(key.toString('hex'), handle);
      sftp.handle(id, key);
    }
    sftp.on('error', () => sftp.end());
    sftp.on('close', () => handles.clear());
    sftp.on('REALPATH', (id, path) => {
      const resolved = canonical(path), file = files.get(resolved);
      if (!file) return missing(id);
      sftp.name(id, [name(resolved, file)]);
    });
    for (const op of ['STAT', 'LSTAT']) sftp.on(op, (id, path) => {
      const file = files.get(canonical(path));
      if (!file) return missing(id);
      sftp.attrs(id, attrs(file));
    });
    sftp.on('OPENDIR', (id, path) => {
      const dir = canonical(path), file = files.get(dir);
      if (!file || file.bytes) return missing(id);
      open(id, { dir, file });
    });
    sftp.on('READDIR', (id, key) => {
      const handle = lookup(key);
      if (!handle?.dir) return fail(id);
      if (handle.done) return sftp.status(id, status.EOF);
      handle.done = true;
      const names = [];
      for (const [path, file] of files) {
        if (path !== '/' && posix.dirname(path) === handle.dir) names.push(name(posix.basename(path), file));
      }
      if (names.length) sftp.name(id, names);
      else sftp.status(id, status.EOF);
    });
    sftp.on('OPEN', (id, path, mode) => {
      const target = canonical(path);
      let file = files.get(target);
      if (mode === flags.READ) {
        if (!file?.bytes) return missing(id);
        return open(id, { file, read: true });
      }
      // Only exclusive new files. No replacement or writes to existing files.
      if (!target || !['/', '/workspace'].includes(posix.dirname(target)) || file ||
          (mode & ~flags.TRUNC) !== (flags.WRITE | flags.CREAT | flags.EXCL) ||
          files.size >= 32 || handles.size >= 64) return fail(id);
      file = entry(Buffer.alloc(0));
      files.set(target, file);
      open(id, { file, write: true, target });
    });
    sftp.on('FSTAT', (id, key) => {
      const handle = lookup(key);
      if (!handle) return fail(id);
      sftp.attrs(id, attrs(handle.file));
    });
    sftp.on('READ', (id, key, offset, length) => {
      const handle = lookup(key);
      if (!handle?.read) return fail(id);
      const bytes = handle.file.bytes;
      if (offset >= bytes.length) return sftp.status(id, status.EOF);
      sftp.data(id, bytes.subarray(offset, offset + Math.min(length, 32000)));
    });
    sftp.on('WRITE', (id, key, offset, bytes) => {
      const handle = lookup(key);
      if (!handle?.write || offset !== handle.file.bytes.length || offset + bytes.length > 2 ** 20) return fail(id);
      handle.file.bytes = Buffer.concat([handle.file.bytes, bytes]);
      sftp.status(id, status.OK);
    });
    sftp.on('CLOSE', (id, key) => {
      const handle = lookup(key);
      if (!handles.delete(key.toString('hex'))) return fail(id);
      if (enroll && handle.write && handle.target === '/fixture-key.pub') {
        if (!enroll(handle.file.bytes)) return fail(id);
      }
      sftp.status(id, status.OK);
    });
  };
}

const transcript = [
  '\x1b[1;36mNERDSSHELL_READY\x1b[0m    AI workspace  /  loopback demo',
  '',
  '\x1b[1;32mfixture@lab\x1b[0m:\x1b[34m/workspace\x1b[0m$ cat README.md',
  'NerdSSHell loopback workspace',
  '',
  '\x1b[1;35massistant\x1b[0m  Review the prompt before starting a model run.',
  '           Keep examples local and leave credentials out.',
  '',
  '\x1b[1;32mfixture@lab\x1b[0m:\x1b[34m/workspace\x1b[0m$ '
].join('\r\n');

function configureSession(session, sftp, tmux, output) {
  let geometry, terminal;
  for (const event of ['pty', 'window-change']) session.on(event, (accept, reject, { cols, rows }) => {
    if ((event === 'window-change' && !geometry) || cols < 1 || rows < 1 || cols > 1000 || rows > 500) return reject?.();
    geometry = { cols, rows };
    try { terminal?.resize(cols, rows); } catch { return reject?.(); }
    report(event, geometry);
    accept?.();
  });
  session.on('shell', (accept, reject) => {
    if (!geometry) return reject?.();
    const channel = accept();
    if (!channel) return;
    channel.on('error', () => channel.close());
    channel.write(output());
    channel.pipe(channel); // Echo only. No local shell or command evaluation.
    report('shell');
  });
  session.on('sftp', accept => {
    const channel = accept();
    if (channel) { sftp(channel); report('sftp'); }
  });
  session.on('exec', (accept, reject, { command }) => {
    if (!tmux) return reject?.();
    terminal = tmux.execute(command, geometry, accept, reject);
  });
}

function main() {
  const { values } = parseArgs({ options: {
    'enroll-test-key': { type: 'boolean' }, 'public-key': { type: 'string' }, showcase: { type: 'boolean' }, tmux: { type: 'boolean' }, 'exit-on-eof': { type: 'boolean' }
  } });
  if (values['enroll-test-key'] && (!values['exit-on-eof'] || values['public-key'] || values.showcase)) throw Error();
  let key = values['public-key'] === undefined ? null : readPublicKey(values['public-key']);
  const hostKey = utils.generateKeyPairSync('ecdsa', { bits: 256 });
  const host = '127.0.0.1';
  // One public key from a verified synthetic SSH connection, in memory only.
  const sftp = filesystem(values.showcase, !values['enroll-test-key'] ? null : bytes => {
    if (key || bytes.length > 128 || !/^ssh-ed25519 [A-Za-z0-9+/]+=*$/.test(bytes.toString('utf8'))) return false;
    const parsed = utils.parseKey(bytes);
    if (parsed instanceof Error || parsed.isPrivateKey() || parsed.type !== 'ssh-ed25519') return false;
    key = parsed;
    report('public-key-added');
    return true;
  });
  let sequence = 0;
  const output = () => values.showcase ? require('./showcase.cjs')(sequence++) : transcript;
  const tmux = values.tmux ? startTmux() : null;
  process.once('exit', () => tmux?.close());
  const server = new Server({ hostKeys: [hostKey.private] }, peer => {
    peer.on('error', () => {});
    peer.on('authentication', request => authenticate(request, key, values.showcase));
    peer.on('ready', () => {
      report('authenticated');
      peer.on('session', accept => configureSession(accept(), sftp, tmux, output));
    });
  });
  server.maxConnections = 16;
  // Exiting this standalone process also closes sockets still in the SSH handshake.
  function stop(code = 0) {
    server.close();
    process.exit(code);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => stop());
  if (values['exit-on-eof']) process.stdin.once('end', () => stop()).resume();
  process.stdout.on('error', () => stop(1));
  server.on('error', () => stop(1));
  server.listen(0, host, () => report('ready', {
    host, port: server.address().port, fingerprint: fingerprint(utils.parseKey(hostKey.public).getPublicSSH())
  }));
}

// Build the exact TmuxService wire commands and argv independently from
// validated identifiers. Never hand the received command to a shell or tmux.
const version = 'tmux -V 2>/dev/null || printf unsupported';
const listing = '#{session_id} | #{q:session_name} | #{q:@nerdsshell-id}|#{q:@betterssh-id}';
const discovery = "tmux -N list-sessions -F '" + listing + "' 2>&1 || printf NERDSSHELL_LIST_FAILED";
const guarded = (id, condition, action) => ['if-shell', '-F', '-t', id, condition, action];
const quote = word => word === ';' ? '\\;' : /^[a-zA-Z0-9-]+$/.test(word) ? word : "'" + word + "'";

function createArgs(token) {
  const name = 'iPad-' + token.slice(0, 8), target = '=' + name + ':';
  const empty = '#{&&:#{==:#{@nerdsshell-id},},#{==:#{@betterssh-id},}}';
  const claimed = '#{&&:#{==:#{@nerdsshell-id},},#{==:#{@betterssh-id},' + token + '}}';
  return [
    'new-session', '-d', '-s', name, '-x', '120', '-y', '36', '-P', '-F', '#{session_id}', ';',
    'set-option', '-t', target, 'destroy-unattached', 'off', ';',
    ...guarded(target, empty, 'set-option -o -t ' + target + ' @betterssh-id ' + token), ';',
    ...guarded(target, claimed, 'set-option -o -t ' + target + ' @nerdsshell-id ' + token)
  ];
}

function guardArgs(id, token, legacy, attach) {
  const [observed, other] = legacy ? ['@betterssh-id', '@nerdsshell-id'] : ['@nerdsshell-id', '@betterssh-id'];
  const matches = '#{&&:#{==:#{' + observed + '},' + token + '},#{||:#{==:#{' + other + '},},#{==:#{' + other + '},' + token + '}}}';
  const identity = '#{&&:#{==:#{session_id},' + id + '},' + matches + '}';
  const keepServer = '#{||:#{==:#{exit-unattached},off},#{==:#{exit-unattached},0}}';
  const detach = '#{||:#{==:#{detach-on-destroy},on},#{==:#{detach-on-destroy},1}}';
  const safe = '#{&&:' + identity + ',#{&&:' + keepServer + ',' + detach + '}}';
  const ready = '#{&&:' + safe + ',#{||:#{==:#{destroy-unattached},off},#{==:#{destroy-unattached},0}}}';
  if (attach) return ['-N', ...guarded(id, ready, 'attach-session -E -t ' + id),
    'display-message -p "Session identity or tmux policy changed. Refresh sessions."'];
  return ['-N', ...guarded(id, safe, 'set-option -t ' + id + ' destroy-unattached off'), ';',
    ...guarded(id, ready, 'display-message -p NERDSSHELL_READY')];
}

function matchCommand(command) {
  if (command === version) return { event: 'version', args: ['-V'] };
  if (command === discovery) return { event: 'discover', args: ['-N', 'list-sessions', '-F', listing] };
  if (command.length > 2048) return;
  const token = command.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/)?.[0];
  if (!token) return;
  if (command.startsWith('tmux new-session ')) {
    const args = createArgs(token);
    if ('tmux ' + args.map(quote).join(' ') !== command) return;
    // Two arguments force direct execution of cat instead of a shell.
    args.splice(args.indexOf(';'), 0, '/bin/cat', '-u');
    return { event: 'create', args };
  }
  const id = command.match(/\$[0-9]{1,10}/)?.[0];
  if (!id) return;
  const attach = command.startsWith('exec ');
  const args = guardArgs(id, token, command.indexOf('@betterssh-id') < command.indexOf('@nerdsshell-id'), attach);
  if ((attach ? 'exec tmux ' : 'tmux ') + args.map(quote).join(' ') !== command) return;
  return { event: attach ? 'attach' : 'prepare', args };
}

function startTmux() {
  const { spawnSync } = require('node:child_process');
  const { randomUUID } = require('node:crypto');
  const pty = require('node-pty');
  const tmux = process.env.PATH.split(':').filter(dir => dir.startsWith('/'))
    .map(dir => posix.join(dir, 'tmux')).find(file => fs.existsSync(file));
  if (!tmux) throw Error();
  const base = posix.resolve(__dirname, '../../.local/fixture');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const cwd = fs.mkdtempSync(posix.join(base, 'tmux-'));
  // Relative socket path avoids the macOS AF_UNIX length limit. Every
  // invocation has this private cwd and an explicit socket, even cleanup.
  const prefix = ['-S', './socket', '-f', '/dev/null'];
  const env = { HOME: cwd, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
  const run = args => spawnSync(tmux, [...prefix, ...args], { cwd, env, timeout: 3000, maxBuffer: 65536 });
  function close() {
    run(['-N', 'kill-server']);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  // Existing legacy session for discovery. No user config, interactive
  // shell, command bindings or unguarded session targeting over SSH.
  const result = run(['new-session', '-d', '-s', 'workspace', '/bin/cat', '-u', ';',
    'set-option', '-t', '=workspace:', '@betterssh-id', randomUUID(), ';',
    'set-option', '-g', 'status-right', 'Loopback', ';', // Keep the workstation name out of the screen.
    'set-option', '-g', 'prefix', 'None', ';', 'unbind-key', '-a', '-T', 'root', ';',
    'unbind-key', '-a', '-T', 'prefix']);
  if (result.status !== 0) { close(); throw Error(); }

  let created = 0, attached = 0;
  function execute(command, geometry, accept, reject) {
    const request = matchCommand(command);
    if (!request || (request.event === 'attach') !== Boolean(geometry) ||
        (request.event === 'create' && created >= 8) || (request.event === 'attach' && attached >= 16)) return reject?.();
    const channel = accept();
    if (!channel) return;
    channel.on('error', () => channel.close());
    report(request.event);
    if (request.event !== 'attach') {
      const response = run(request.args);
      if (response.status === 0) {
        if (request.event === 'create') ++created;
        channel.write(response.stdout);
      }
      channel.exit(response.status ?? 1);
      channel.end();
      return;
    }
    let terminal;
    try {
      terminal = pty.spawn(tmux, [...prefix, ...request.args], { cwd, env, ...geometry, name: env.TERM });
    } catch { channel.exit(1); channel.end(); return; }
    ++attached;
    const detach = () => terminal.kill();
    channel.once('close', detach);
    terminal.onData(data => {
      if (!channel.write(data)) {
        terminal.pause();
        channel.once('drain', () => terminal.resume());
      }
    });
    terminal.onExit(({ exitCode }) => {
      --attached;
      channel.off('close', detach);
      channel.exit(exitCode);
      channel.end();
      report('detached');
    });
    channel.on('data', bytes => {
      // Restrict input to printable ASCII and Enter for this real tmux client.
      if (bytes.every(byte => byte === 13 || byte === 10 || (byte >= 32 && byte <= 126))) {
        terminal.write(bytes.toString('ascii'));
      }
    });
    return terminal;
  }
  return { execute, close };
}

if (require.main === module) {
  try { main(); } catch {
    console.error('Loopback fixture startup failed. Check options, dependencies and synthetic public key.');
    process.exitCode = 1;
  }
}

module.exports = { version, discovery, createArgs, guardArgs, quote };
