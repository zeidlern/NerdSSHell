'use strict';
// Disposable packaged acceptance. The SSH listener, agent, tmux server, files,
// and app profile belong to this run and are cleaned up together.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Server, utils } = require('ssh2');
const { fingerprint, shellQuote } = require('../src/core.cjs');
const { PROBE } = require('../src/action-catalog.cjs');
const { StateStore } = require('../src/storage.cjs');
const { UI_URL } = require('../src/app-protocol.cjs');
const metadata = require('../package.json');

const bundle = process.argv[2] || path.join(__dirname, '..', 'dist', 'mac-arm64', 'NerdSSHell.app');
const exe = path.join(bundle, 'Contents', 'MacOS', 'NerdSSHell');
const tmuxVersion = () => execFileSync('tmux', ['-V'], { encoding: 'utf8' }).trim();

async function until(check, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function withDebugger(page, operation) {
  const endpoint = new URL(page.webSocketDebuggerUrl);
  assert.equal(endpoint.hostname, '127.0.0.1');
  const ws = new WebSocket(endpoint);
  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(10000) });
    let sequence = 0;
    const pending = new Map();
    ws.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      const id = message?.id;
      if (!Number.isSafeInteger(id) || id <= 0 || id > sequence) return;
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      clearTimeout(request.timeout);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error('Debugger timed out: ' + method)); }, 25000);
      pending.set(id, { timeout, resolve, reject });
      ws.send(JSON.stringify({ method, params, id }));
    });
    const evaluate = async expression => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value;
    };
    await operation(evaluate, send);
  } finally { ws.close(); }
}

function bridge(channel, program, args, environment, directory, processes) {
  const child = spawn(program, args, { cwd: directory, env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
  processes.add(child);
  channel.on('error', () => child.kill());
  child.stdin.on('error', () => {});
  child.on('error', () => channel.close());
  channel.pipe(child.stdin);
  child.stdout.pipe(channel, { end: false });
  child.stderr.pipe(channel.stderr, { end: false });
  channel.once('close', () => child.kill());
  child.once('close', code => { processes.delete(child); channel.exit(code ?? 1); channel.end(); });
}

async function smoke() {
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  fs.accessSync(exe, fs.constants.X_OK);
  const version = tmuxVersion();
  // macOS UNIX-domain sockets have a short limit, including the tmux suffix.
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ns-mac-'));
  const data = path.join(fixture, 'profile'), local = path.join(fixture, 'local'), remote = path.join(fixture, 'remote');
  for (const directory of [data, local, remote]) fs.mkdirSync(directory, { mode: 0o700 });
  const socket = 'nerdsshell-mac-check-' + randomBytes(6).toString('hex');
  const agentSocket = path.join(fixture, 'agent');
  const secret = randomBytes(24).toString('hex');
  const keyPath = path.join(fixture, 'agent-key');
  const env = { ...process.env, HOME: local, ZDOTDIR: local, SHELL: '/bin/zsh', SSH_AUTH_SOCK: agentSocket, TMUX_TMPDIR: fixture };
  delete env.TMUX;
  const processes = new Set(), peers = new Set();
  let agent, application, server, applicationLog = '';
  const bytes = Buffer.from('NerdSSHell Mac SFTP proof 🍎\n');
  try {
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath]);
    agent = spawn('/usr/bin/ssh-agent', ['-D', '-a', agentSocket], { stdio: 'ignore' });
    await until(() => fs.existsSync(agentSocket), 'isolated SSH agent');
    execFileSync('/usr/bin/ssh-add', [keyPath], { env, stdio: 'ignore' });
    const allowedKey = utils.parseKey(fs.readFileSync(keyPath + '.pub'));
    const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' });
    const expectedFingerprint = fingerprint(utils.parseKey(hostKey).getPublicSSH());
    const tmuxPrefix = 'tmux -L ' + shellQuote(socket);
    server = new Server({ hostKeys: [hostKey] }, peer => {
      peers.add(peer); peer.on('close', () => peers.delete(peer)); peer.on('error', () => {});
      peer.on('authentication', context => {
        if (context.username !== 'fixture') return context.reject();
        if (context.method === 'password' && context.password === secret) return context.accept();
        if (context.method === 'publickey' && context.key.data.equals(allowedKey.getPublicSSH()) &&
            (!context.signature || allowedKey.verify(context.blob, context.signature, context.hashAlgo) === true)) return context.accept();
        context.reject(['password', 'publickey']);
      });
      peer.on('session', accept => {
        const session = accept();
        session.on('pty', accepted => accepted());
        session.on('window-change', accepted => accepted?.());
        session.on('shell', accepted => {
          const channel = accepted();
          channel.on('error', () => {});
          channel.write('NERDSSH_STD_READY\r\n');
          channel.on('data', value => channel.write(value));
        });
        session.on('exec', (acceptCommand, reject, { command }) => {
          if (command !== PROBE && command !== 'command -v tmux >/dev/null 2>&1 && tmux -V' && !command.startsWith(tmuxPrefix + ' ')) return reject();
          bridge(acceptCommand(), '/bin/sh', ['-c', command], env, remote, processes);
        });
        session.on('subsystem', (accepted, reject, { name }) => {
          if (name !== 'sftp') return reject();
          bridge(accepted(), '/usr/libexec/sftp-server', ['-d', remote], env, remote, processes);
        });
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const store = new StateStore(data);
    const defaultProfile = { host: '127.0.0.1', port: server.address().port, username: 'fixture', autoConnect: false, uploadDirectory: remote };
    store.putProfile({ ...defaultProfile, id: 'plain', name: 'Loopback standard', auth: 'password', sessionMode: 'standard' });
    store.putProfile({ ...defaultProfile, id: 'persist', name: 'Loopback persistent', auth: 'agent', sessionMode: 'persistent', socket });
    fs.writeFileSync(path.join(local, 'upload.txt'), bytes);
    fs.writeFileSync(path.join(remote, 'download.txt'), bytes);
    // Seed a session outside the app so discovery must preserve its existing
    // identity and process. The legacy marker is still valid on Windows.
    const session = 'preexisting';
    const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { env, cwd: remote, encoding: 'utf8' }).trim();
    tmux('new-session', '-d', '-s', session, '/bin/zsh -f');
    const originalPid = tmux('display-message', '-p', '-t', session, '#{pane_pid}');
    const token = randomUUID();
    tmux('set-option', '-t', session, '@betterssh-id', token);
    application = spawn(exe, ['--user-data-dir=' + data, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], {
      cwd: fixture, env, stdio: ['ignore', 'ignore', 'pipe']
    });
    application.stderr.on('data', value => { applicationLog = (applicationLog + value).slice(-4096); });
    const page = await until(async () => {
      if (application.exitCode !== null) throw new Error('Packaged launch failed: ' + applicationLog);
      try {
        const port = Number(fs.readFileSync(path.join(data, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
        assert.ok(port > 0 && port <= 65535);
        const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1500) })).json();
        return pages.find(item => item.url === UI_URL);
      } catch { return null; }
    }, 'the packaged workspace');
    await withDebugger(page, async (evaluate, send) => {
      const call = (name, ...args) => evaluate('window.nerdsshell.' + name + '(...' + JSON.stringify(args) + ')');
      await until(() => evaluate("typeof window.nerdsshell?.state === 'function'"), 'the isolated preload bridge');
      const state = await call('state');
      assert.equal(state.platform, 'darwin'); assert.equal(state.version, metadata.version);
      assert.equal(state.rememberPasswordAvailable, true);
      await until(() => evaluate("typeof isMac !== 'undefined' && isMac && profiles.has('plain')"), 'renderer startup');
      await evaluate(`window.nerdsshell.onEvent(event => {
        if (event.type !== 'prompt') return;
        const hostTrust = event.kind === 'host-trust' && event.message.includes(${JSON.stringify(expectedFingerprint)});
        const password = event.secret && event.profileId === 'plain';
        const action = event.kind === 'confirmation' && [/upload files/i, /copy remote/i, /end local session/i, /close standard ssh/i].some(re => re.test(event.title));
        if (password) {
          document.getElementById('promptValue').value = ${JSON.stringify(secret)};
          document.getElementById('promptRemember').checked = false;
        }
        document.getElementById(hostTrust || password || action ? 'promptAccept' : 'cancelPrompt').click();
      }); void 0`);
      const screenHas = (key, marker) => evaluate(`(() => {
        const view = views.get(${JSON.stringify(key)});
        if (!view) return false;
        const area = view.terminal.buffer.active;
        return Array.from({ length: area.length }, (_, i) => area.getLine(i).translateToString()).join('').includes(${JSON.stringify(marker)});
      })()`);
      assert.equal(await evaluate("document.getElementById('localZsh').checkVisibility()"), true);
      await evaluate("document.getElementById('localZsh').click()");
      const localPane = await until(() => evaluate("[...views.values()].find(view => view.pane.local && view.ready)?.pane"), 'the Zsh launcher');
      await call('input', localPane.key, "printf 'NERDSSH_%s\\n' LOCAL_READY\r");
      await until(() => screenHas(localPane.key, 'NERDSSH_LOCAL_READY'), 'native Zsh output');
      const geometry = () => evaluate(`(() => {
        const terminal = views.get(${JSON.stringify(localPane.key)}).terminal;
        return terminal.rows + ' ' + terminal.cols;
      })()`);
      const originalGeometry = await geometry();
      await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 680, deviceScaleFactor: 1, mobile: false });
      const resized = await until(async () => {
        const size = await geometry();
        return size !== originalGeometry && size;
      }, 'resized terminal layout');
      await delay(300); // The renderer debounces PTY resize after xterm reflows.
      await call('input', localPane.key, "printf 'NERDSSH_%s' GEOMETRY_; stty size\r");
      await until(() => screenHas(localPane.key, 'NERDSSH_GEOMETRY_' + resized), 'native PTY resize');
      await send('Emulation.clearDeviceMetricsOverride', {});
      await call('input', localPane.key, "printf 'NERDSSH_%s\\n' INTERRUPT_READY; sleep 30\r");
      await until(() => screenHas(localPane.key, 'NERDSSH_INTERRUPT_READY'), 'a running local command');
      await call('input', localPane.key, '\x03');
      await call('input', localPane.key, "printf 'NERDSSH_%s\\n' INTERRUPTED\r");
      await until(() => screenHas(localPane.key, 'NERDSSH_INTERRUPTED'), 'Control-C interrupt');
      await evaluate(`views.get(${JSON.stringify(localPane.key)}).terminal.focus(); void 0`);
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'f', code: 'KeyF', modifiers: 4 });
      assert.equal(await evaluate("document.getElementById('searchText') === document.activeElement"), true);
      await evaluate('closeView(' + JSON.stringify(localPane.key) + ')');

      const [plain] = await call('connect', 'plain');
      await evaluate('openPane(' + JSON.stringify(plain.key) + ')');
      await until(() => screenHas(plain.key, 'NERDSSH_STD_READY'), 'Standard SSH output');
      await evaluate('closeView(' + JSON.stringify(plain.key) + ')');
      const [persistent] = await call('connect', 'persist');
      assert.equal(persistent.sessionToken, token, 'agent sign-in discovers the existing remote identity');
      await evaluate('openPane(' + JSON.stringify(persistent.key) + ')');
      await call('input', persistent.key, "printf 'NERDSSH_%s\\n' PERSISTENT_READY\r");
      await until(() => screenHas(persistent.key, 'NERDSSH_PERSISTENT_READY'), 'live tmux control output');
      await evaluate('closeView(' + JSON.stringify(persistent.key) + ')');
      assert.equal(await call('disconnect', 'persist'), true);
      assert.equal(tmux('display-message', '-p', '-t', session, '#{pane_pid}'), originalPid);
      const [reattached] = await call('connect', 'persist');
      assert.equal(reattached.key, persistent.key);
      await evaluate('openPane(' + JSON.stringify(persistent.key) + ')');
      await until(() => screenHas(persistent.key, 'NERDSSH_PERSISTENT_READY'), 'restored tmux screen');

      const browserId = 'mac-test-browser';
      const localListing = await call('localFilesList', persistent.key, browserId, '~');
      const listing = await call('listFiles', persistent.key, browserId, remote);
      assert.equal(localListing.directory, local);
      assert.ok(listing.entries.some(entry => entry.name === 'download.txt'));
      await call('localFilesUpload', persistent.key, browserId, path.join(local, 'upload.txt'), remote);
      assert.deepEqual(fs.readFileSync(path.join(remote, 'upload.txt')), bytes);
      await call('localFilesDownload', persistent.key, browserId, path.join(remote, 'download.txt'));
      assert.deepEqual(fs.readFileSync(path.join(local, 'download.txt')), bytes);
      assert.equal(await call('disconnect', 'persist'), true);
    });
    console.log(`Packaged macOS arm64 smoke passed: Zsh, resize, Ctrl+C, Command-F, verified Standard SSH, agent sign-in, ${version} discovery/reattach, SFTP upload and download.`);
  } catch (error) {
    if (applicationLog.trim()) console.error(applicationLog.trim());
    throw error;
  } finally {
    if (application && application.exitCode === null) {
      application.kill();
      await once(application, 'exit', { signal: AbortSignal.timeout(5000) }).catch(() => application.kill('SIGKILL'));
    }
    for (const peer of peers) peer.destroy();
    if (server) await new Promise(resolve => server.close(resolve));
    for (const child of processes) child.kill();
    agent?.kill();
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { env, stdio: 'ignore' }); } catch {}
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

smoke().catch(error => { console.error(error.message); process.exitCode = 1; });
