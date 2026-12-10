'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Control } = require('./control.cjs');
const { closeSshTransport } = require('./ssh-transport.cjs');
const { profile, shellQuote: q, sessionName, tmuxPrefix, fingerprint, knownHostStatus, integer, geometry } = require('./core.cjs');
const { TmuxSessions } = require('./tmux-sessions.cjs');
// Whole xterm editing events only: BS/DEL and normal/application/modifier arrows.
// Bare Escape, arbitrary escape sequences, paste wrappers and submissions stay barriers.
const BATCHABLE_EDITING_KEY = /^(?:[\x08\x7f]|\x1b(?:\[[ABCD]|O[ABCD]|\[1;[2-8][ABCD]))$/;

/** One authenticated connection; one control channel per opened remote session. */
class Remote extends EventEmitter {
  #tmuxSessions;

  constructor(settings, { ask, trust, savePin, pins = {}, clientFactory, knownHosts, secrets = {} } = {}) {
    super(); this.profile = profile(settings); this.ask = ask; this.trust = trust; this.savePin = savePin;
    this.pins = pins; this.secrets = secrets; this.clientFactory = clientFactory || (() => new (require('ssh2').Client)());
    this.knownHosts = knownHosts; this.client = null; this.connected = false; this.panes = [];
    this.controls = new Map(); this.opening = new Map(); this.views = new Map(); this.closing = false;
    this.prefix = tmuxPrefix(this.profile); this.discovering = null; this.pendingCommands = new Set();
    this.#tmuxSessions = new TmuxSessions({ prefix: this.prefix, profileId: this.profile.id,
      exec: command => this.exec(command), checked: command => this.checked(command) });
  }
  async connect() {
    const p = this.profile; const client = this.client = this.clientFactory();
    let privateKey, passphrase, hostVerified = false;
    const current = () => this.client === client && !this.closing;
    const authenticationAllowed = () => current() && hostVerified;
    const stopSignIn = error => { this.cancelSignIn?.(error); this.disconnect(); };
    const blockUnverified = () => {
      if (authenticationAllowed()) return true;
      if (!current()) return false;
      const error = new Error('Server identity has not been verified. Connection blocked.');
      error.code = 'NERDSSHELL_HOST_VERIFICATION'; this.verificationError = this.lastError = error;
      stopSignIn(error); this.emit('disconnected', error);
      return false;
    };
    if (p.auth === 'key') {
      const stat = fs.statSync(p.keyPath); if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Choose a private key file smaller than 1 MB.');
      privateKey = fs.readFileSync(p.keyPath);
      const parsed = require('ssh2').utils.parseKey(privateKey);
      if (parsed instanceof Error && /encrypted|passphrase/i.test(parsed.message)) {
        passphrase = this.secrets.passphrase ?? await this.ask({ title: `Unlock key for ${p.name}`, message: 'The passphrase is kept only in memory until you disconnect.', secret: true });
        if (passphrase === null || this.closing) throw new Error('Sign-in cancelled.'); this.secrets.passphrase = passphrase;
      } else if (parsed instanceof Error) throw parsed;
    }
    if (this.closing) throw new Error('Sign-in cancelled.');
    const options = { host: p.host, port: p.port, username: p.username, readyTimeout: 180000,
      keepaliveInterval: 15000, keepaliveCountMax: 3, privateKey, passphrase,
      tryKeyboard: true, hostVerifier: (key, done) => {
        // ssh2's callback verifier must return undefined; a returned Promise
        // is treated as an immediate synchronous approval by the pinned API.
        if (!current()) return;
        hostVerified = false;
        this.verifyHost(key).then(accepted => {
          if (!current()) return;
          const permitted = hostVerified = accepted === true;
          if (!permitted) {
            const error = new Error('Server identity verification cancelled. Connection blocked.');
            error.code = 'NERDSSHELL_HOST_VERIFICATION'; this.verificationError = this.lastError = error;
          }
          try { done(permitted); } catch { hostVerified = false; blockUnverified(); }
        }, reason => {
          if (!current()) return;
          const error = reason instanceof Error ? reason : new Error('Server identity verification failed. Connection blocked.');
          error.code = 'NERDSSHELL_HOST_VERIFICATION';
          this.verificationError = this.lastError = error;
          try { done(false); } catch { blockUnverified(); }
        });
      } };
    if (p.auth === 'agent') {
      options.agent = process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : process.env.SSH_AUTH_SOCK;
      if (!options.agent) throw new Error('No SSH agent is available. Choose a private key file or password in the connection settings.');
    }
    let lastAuth, methodError, passwordPartial = false, passwordPromptPending = false, changeSubmitted = false;
    this.passwordAuthenticated = false; this.passwordRejected = false; this.passwordFactorAccepted = false;
    const authOrder = ['none', p.auth === 'password' ? 'password' : p.auth === 'key' ? 'publickey' : 'agent', 'keyboard-interactive'];
    const cancelAuthentication = (message = 'Sign-in cancelled.') => {
      const error = new Error(message);
      error.level = 'client-authentication';
      stopSignIn(error);
    };
    const passwordAuth = password => ({ type: 'password', username: p.username, password });
    const signInActive = () => current() && !!this.cancelSignIn && blockUnverified();
    const promptPassword = async next => {
      try {
        const secondFactor = p.auth !== 'password';
        const account = `${p.username}@${p.host}`;
        const password = await this.ask({ title: `Sign in to ${p.name}`, message: secondFactor ? `SSH key accepted. Enter the account password for ${account}.` : account,
          secret: true, credentialKind: secondFactor ? undefined : 'ssh-password' });
        if (!signInActive()) return;
        if (password === null) { cancelAuthentication(); return; }
        passwordPromptPending = false;
        if (!secondFactor) this.secrets.password = password;
        next(passwordAuth(password));
      } catch {
        if (current() && this.cancelSignIn) cancelAuthentication('Could not complete the password prompt.');
      }
    };
    options.authHandler = (methodsLeft, partialSuccess, next) => {
      if (!blockUnverified() || passwordPromptPending) return false;
      if (partialSuccess === true && (lastAuth === 'publickey' || lastAuth === 'agent')) authOrder.unshift('password');
      if (changeSubmitted && lastAuth === 'password' && !partialSuccess) {
        // Refusal of the replacement does not invalidate the original password.
        if (p.auth === 'password') delete this.secrets.password;
        methodError = 'The server rejected the new password. Check its password policy and reconnect.';
        return false;
      }
      if (p.auth === 'password' && lastAuth === 'password') {
        if (partialSuccess === true) passwordPartial = this.passwordFactorAccepted = true;
        else {
          this.passwordRejected = true;
          delete this.secrets.password;
        }
      }
      // The initial none request discovers the server's authentication methods.
      // Some servers offer only keyboard-interactive for password-style login.
      const index = authOrder.findIndex(method => method === 'none' || methodsLeft?.includes(method === 'agent' ? 'publickey' : method));
      if (index === -1) {
        if (p.auth === 'password' && lastAuth === 'none' && methodsLeft?.includes('publickey')) {
          methodError = 'This server requires SSH key authentication for this account. Select Private key file or SSH agent in the connection settings.';
        } else if (lastAuth === 'keyboard-interactive') methodError = 'The server declined keyboard-interactive authentication. Check your responses and reconnect.';
        else if (lastAuth === 'password') methodError = 'The server declined password authentication. Check the account name and password, then reconnect.';
        else if (lastAuth === 'publickey' || lastAuth === 'agent') methodError = 'SSH key sign-in did not complete. Check the account, authorized key, and any additional authentication required by the server.';
        else methodError = 'The server offers no compatible authentication method for this account and sign-in setting.';
        return false;
      }
      [lastAuth] = authOrder.splice(index, 1);
      if (lastAuth !== 'password') return lastAuth;
      if (p.auth === 'password' && typeof this.secrets.password === 'string') return passwordAuth(this.secrets.password);
      passwordPromptPending = true;
      void promptPassword(next);
    };
    client.on('change password', async (_instructions, submit) => {
      if (!signInActive()) return;
      if (lastAuth !== 'password' || passwordPromptPending || changeSubmitted) {
        cancelAuthentication('The server could not complete the password change. Reconnect or contact your administrator.');
        return;
      }
      passwordPromptPending = true;
      try {
        const title = `Change password for ${p.username}@${p.host}`;
        const replacement = await this.ask({ title, message: 'The server requires a password change. Enter a new account password.', secret: true,
          credentialKind: p.auth === 'password' ? 'ssh-password' : undefined });
        if (!signInActive()) return;
        if (replacement === null) { cancelAuthentication(); return; }
        if (!replacement) { cancelAuthentication('A new password is required. Reconnect to try again.'); return; }
        const confirmation = await this.ask({ title, message: 'Confirm the new password to change it on the server.', secret: true });
        if (!signInActive()) return;
        if (confirmation === null) { cancelAuthentication(); return; }
        if (confirmation !== replacement) { cancelAuthentication('The new passwords did not match. Reconnect to try again.'); return; }
        if (p.auth === 'password') this.secrets.password = replacement;
        passwordPromptPending = false;
        changeSubmitted = true;
        submit(replacement);
      } catch { if (current() && this.cancelSignIn) cancelAuthentication('Could not complete the SSH password change.'); }
    });
    client.on('keyboard-interactive', async (_name, instructions, _language, prompts, finish) => {
      if (!blockUnverified()) return;
      try {
        const answers = [];
        for (const prompt of prompts) {
          const a = await this.ask({ title: `Sign in to ${p.name}`, message: `${instructions}\n${prompt.prompt}`.slice(0, 2000), secret: !prompt.echo });
          if (!current() || !blockUnverified()) return;
          if (a === null) { cancelAuthentication(); return; }
          answers.push(a);
        }
        if (authenticationAllowed()) finish(answers);
      } catch { if (current() && this.cancelSignIn) cancelAuthentication('Could not complete the sign-in challenge.'); }
    });
    client.on('error', e => {
      if (methodError && e.level === 'client-authentication') e = Object.assign(new Error(methodError), { level: e.level });
      this.lastError = this.verificationError || e;
    });
    client.on('close', () => {
      if (this.client !== client) return;
      this.connected = false;
      this.clearConnectionWork(new Error('Connection lost. Command completion is unknown; no command was retried.'));
      this.client = null; this.secrets = {};
      if (!this.closing) this.emit('disconnected', this.lastError || new Error('Connection lost. Remote sessions have not been terminated.'));
    });
    await new Promise((resolve, reject) => {
      let finished = false;
      const complete = error => {
        if (finished) return; finished = true;
        client.off('ready', ready); client.off('error', failed); client.off('close', closed);
        if (this.cancelSignIn === cancelled) this.cancelSignIn = null;
        if (error) reject(error); else resolve();
      };
      const failed = error => complete(this.lastError || error);
      const closed = () => complete(this.lastError || new Error('Connection closed before sign-in completed.'));
      const cancelled = error => complete(error || new Error('Sign-in cancelled.'));
      const ready = () => {
        if (!blockUnverified()) { complete(this.verificationError || new Error('Sign-in cancelled.')); return; }
        if (passwordPromptPending) { cancelAuthentication('SSH sign-in completed before the password was submitted. Connection blocked.'); return; }
        this.passwordAuthenticated = p.auth === 'password' && (lastAuth === 'password' || passwordPartial);
        if (this.passwordAuthenticated) this.passwordFactorAccepted = true;
        complete();
      };
      this.cancelSignIn = cancelled;
      client.once('ready', ready); client.once('error', failed); client.once('close', closed);
      try { client.connect(options); } catch (error) { complete(error); }
    });
    if (this.closing || this.client !== client) throw new Error('Sign-in cancelled.');
    this.connected = true;
    await this.ensureSupport();
    await this.discover();
    return this.panes;
  }
  async verifyHost(key) {
    if (this.closing) return false;
    const client = this.client;
    const p = this.profile; const target = `${p.host.toLowerCase()}:${p.port}`;
    const fp = fingerprint(key);
    const trusted = () => {
      let known = this.knownHosts;
      if (known === undefined) {
        try { known = fs.readFileSync(path.join(os.homedir(), '.ssh', 'known_hosts'), 'utf8'); }
        catch (e) { if (e.code !== 'ENOENT') throw e; known = ''; }
      }
      const status = knownHostStatus(known, p.host, p.port, key);
      if (status === 'revoked') throw new Error(`The server key for ${p.host} is marked revoked in known_hosts. Connection blocked.`);
      if (status === 'changed') throw new Error(`The identity of ${p.host} differs from your OpenSSH known_hosts file. Connection blocked. Received ${fp}.`);
      const pin = this.pins[target];
      if (pin && pin !== fp) throw new Error(`The identity of ${p.host} has changed. Connection blocked. Expected ${pin}; received ${fp}. Verify this independently before resetting trust.`);
      return pin === fp || status === 'trusted';
    };
    if (trusted()) return true;
    const accepted = await this.trust({ host: p.host, port: p.port, fingerprint: fp });
    if (!accepted || this.closing || this.client !== client) return false;
    // Both trust sources can change while the first-use prompt is open.
    if (trusted()) return true;
    if (this.savePin) await this.savePin(target, fp);
    if (this.closing || this.client !== client) return false;
    if (!trusted()) this.pins[target] = fp;
    return true;
  }
  exec(command, { timeout = 20000, input, maxBytes = 8 * 1024 * 1024 } = {}) {
    if (this.profile.terminalType === 'generic') return Promise.reject(new Error('Network-device connections never execute server probes or task commands. Use the interactive terminal.'));
    if (!this.connected || this.closing) return Promise.reject(new Error('Not connected.'));
    const client = this.client;
    return new Promise((resolve, reject) => {
      const chunks = { stdout: [], stderr: [] };
      let channel, timer, settled = false, received = 0, onOutput, onErrorOutput, onError, onClose;
      const operation = { cancel: error => finish(error) };
      const finish = (error, result) => {
        if (settled) return; settled = true;
        clearTimeout(timer); this.pendingCommands.delete(operation);
        if (channel) {
          if (onOutput) channel.off('data', onOutput);
          if (onErrorOutput) channel.stderr.off('data', onErrorOutput);
          if (onError) channel.off('error', onError);
          if (onClose) channel.off('close', onClose);
          // ssh2 may publish a late error after a cancelled channel is closed.
          channel.on('error', ignoreClosedChannelError);
        }
        chunks.stdout.length = 0; chunks.stderr.length = 0;
        if (error) { try { channel?.close(); } catch {} reject(error); } else resolve(result);
      };
      this.pendingCommands.add(operation);
      timer = setTimeout(() => finish(new Error('The server command timed out. Its completion is unknown; it was not retried.')), timeout);
      const opened = (error, stream) => {
        if (error) { finish(error); return; }
        if (settled) { stream.on('error', ignoreClosedChannelError); try { stream.close(); } catch {} return; }
        channel = stream;
        if (client !== this.client || !this.connected || this.closing) { finish(new Error('Connection changed. Command completion is unknown; no command was retried.')); return; }
        const receive = target => data => {
          if (settled) return;
          received += data.length;
          if (received > maxBytes) { finish(new Error('Remote response exceeds the safety limit.')); return; }
          target.push(Buffer.from(data));
        };
        onOutput = receive(chunks.stdout); onErrorOutput = receive(chunks.stderr);
        onError = error => finish(error);
        onClose = code => finish(null, { code: code ?? -1, stdout: Buffer.concat(chunks.stdout).toString('utf8'), stderr: Buffer.concat(chunks.stderr).toString('utf8') });
        channel.on('data', onOutput); channel.stderr.on('data', onErrorOutput);
        channel.on('error', onError); channel.on('close', onClose);
        try { channel.end(input); } catch (error) { finish(error); }
      };
      try { client.exec(command, opened); } catch (error) { finish(error); }
    });
  }
  clearConnectionWork(error) {
    clearTimeout(this.refreshTimer); this.refreshTimer = null;
    this.cancelSignIn?.();
    for (const operation of [...this.pendingCommands]) operation.cancel(error);
    this.opening.clear();
    for (const control of this.controls.values()) control.detach(); this.controls.clear();
    for (const view of this.views.values()) { view.active = false; view.initialized = false; }
    this.views.clear();
  }
  async checked(command, options) {
    const r = await this.exec(command, options);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `Server command failed (${r.code}).`).trim().slice(-4000));
    return r.stdout;
  }
  async ensureSupport() {
    let r = await this.exec('command -v tmux >/dev/null 2>&1 && tmux -V');
    if (r.code !== 0) {
      const permitted = await this.ask({ title: 'Enable persistent sessions', message: 'This server needs tmux, the small server-side component NerdSSHell manages for you. Install it with Ubuntu/Debian apt? This requires administrator permission.', confirm: true });
      if (!permitted) throw new Error('Persistent-session support is not installed. No server changes were made.');
      const root = (await this.checked('id -u')).trim() === '0';
      let input;
      if (!root) {
        const noninteractive = await this.exec('sudo -n true');
        if (noninteractive.code !== 0) {
          const pw = await this.ask({ title: 'Server administrator password', message: 'Used once for sudo on this server. It is not saved or logged.', secret: true });
          if (pw === null) throw new Error('Setup cancelled.'); input = pw + '\n';
        }
      }
      const install = 'command -v apt-get >/dev/null && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y tmux';
      await this.checked(root ? `sh -c ${q(install)}` : `sudo ${input === undefined ? '-n' : "-S -p ''"} -- sh -c ${q(install)}`, { input, timeout: 300000 });
      r = await this.exec('tmux -V');
    }
    const match = /tmux (\d+)\.(\d+)/.exec(r.stdout);
    if (!match || Number(match[1]) < 3 || Number(match[1]) === 3 && Number(match[2]) < 2) throw new Error('Persistent-session support requires tmux 3.2 or newer. NerdSSHell will not change an existing server configuration automatically.');
    this.serverVersion = match[0];
  }
  async discover() {
    if (this.discovering) return this.discovering;
    this.discovering = this._discover().finally(() => { this.discovering = null; }); return this.discovering;
  }
  async _discover() {
    const client = this.client;
    const current = () => this.connected && !this.closing && this.client === client;
    const assertCurrent = () => { if (!current()) throw new Error('Connection changed while discovering sessions.'); };
    const panes = await this.#tmuxSessions.discover(assertCurrent);
    assertCurrent();
    this.panes = panes;
    for (const [key, view] of this.views) {
      // A mixed connection shares the view registry with ordinary SSH channels.
      // tmux discovery may reconcile only its own persistent views.
      if (view.pane.standard) continue;
      const found = this.panes.find(p => p.key === key);
      if (found && !found.dead) view.pane = found; else { view.active = false; this.emit('ended', key); this.views.delete(key); }
    }
    for (const [sid, c] of this.controls) if (!this.panes.some(p => p.sessionId === sid && p.sessionToken === c.sessionToken)) { c.detach(); this.controls.delete(sid); }
    for (const [sid, opening] of this.opening) if (!this.panes.some(p => p.sessionId === sid && p.sessionToken === opening.token)) this.opening.delete(sid);
    this.emit('panes', this.panes); return this.panes;
  }
  pane(key) { const p = this.panes.find(x => x.key === key); if (!p) throw new Error('This session is no longer available. Refresh the session list.'); return p; }
  async control(pane) {
    if (!this.connected || this.closing) throw new Error('Not connected.');
    const sid = pane.sessionId, token = pane.sessionToken;
    const pending = this.opening.get(sid);
    if (pending?.token === token) return pending.task;
    if (pending) this.opening.delete(sid);
    const existing = this.controls.get(sid);
    if (existing && !existing.closed && existing.sessionToken === token && existing.verified) return existing;
    if (existing && (existing.sessionToken !== token || !existing.verified)) { existing.detach(); if (this.controls.get(sid) === existing) this.controls.delete(sid); }
    const opening = { token, task: null };
    const current = () => this.opening.get(sid) === opening && this.connected && !this.closing;
    const assertOpening = () => { if (!current()) throw new Error('View changed while attaching.'); };
    const task = (async () => {
      await this.#tmuxSessions.prepareAttachment(pane, assertOpening);
      assertOpening();
      const stream = await new Promise((resolve, reject) => this.client.exec(`${this.prefix} -C attach-session -t ${q(sid)}`, (e, s) => e ? reject(e) : resolve(s)));
      if (!current() || ![...this.views.values()].some(v => v.active && v.pane.sessionId === sid && v.pane.sessionToken === token)) {
        stream.destroy(); throw new Error('View closed while attaching. Remote work was left running.');
      }
      const control = new Control(stream); control.sessionToken = token; control.verified = false; this.controls.set(sid, control);
      const pauseRecoveries = new Map();
      control.on('output', (pid, bytes) => {
        if (this.controls.get(sid) !== control || !control.verified || !this.connected || this.closing) return;
        for (const view of this.views.values()) if (view.pane.sessionId === sid && view.pane.sessionToken === token && view.pane.paneId === pid && view.active && view.initialized) this.emit('output', view.pane.key, bytes);
      });
      control.on('notification', message => {
        if (this.controls.get(sid) !== control || !control.verified || !this.connected || this.closing) return;
        if (message.startsWith('%pause ')) {
          const pid = message.split(' ')[1];
          if (pauseRecoveries.has(pid)) return;
          const samePane = p => p.sessionId === sid && p.sessionToken === token && p.paneId === pid && !p.dead;
          const pausedPane = this.panes.find(samePane);
          if (!pausedPane) return;
          const key = pausedPane.key, view = this.views.get(key);
          const sameView = () => view?.active && this.views.get(key) === view;
          // tmux pauses its pane on this control channel, even if a sibling
          // keeps the channel open after the view closes.
          const canResume = () => this.controls.get(sid) === control && control.verified && !control.closed &&
            this.connected && !this.closing && this.panes.some(samePane);
          const finish = () => { if (pauseRecoveries.get(pid) === finish) pauseRecoveries.delete(pid); };
          pauseRecoveries.set(pid, finish);
          const recover = async () => {
            if (sameView()) {
              this.emit('notice', 'The display fell behind server output. Refreshing from retained server history; some earlier output may be unavailable.');
              try { await this.snapshot(key); } catch (error) { if (sameView()) throw error; }
            }
            // A valid new pause can follow the continue acknowledgment in the same read.
            if (canResume()) await control.request(`refresh-client -A ${q(pid + ':continue')}`, finish, canResume);
          };
          recover().catch(error => { if (sameView() && canResume()) this.emit('notice', error.message); }).finally(finish);
        } else if (/^%(sessions-changed|session-renamed|window-add|window-close|window-renamed|layout-change)/.test(message)) {
          clearTimeout(this.refreshTimer); this.refreshTimer = setTimeout(() => this.discover().catch(e => this.emit('notice', e.message)), 350);
        }
      });
      control.on('closed', () => {
        if (this.controls.get(sid) !== control) return;
        this.controls.delete(sid);
        for (const v of this.views.values()) if (v.pane.sessionId === sid && v.pane.sessionToken === token && v.active) { v.initialized = false; this.emit('detached', v.pane.key); }
      });
      try {
        const assertAttached = () => {
          assertOpening();
          if (this.controls.get(sid) !== control) throw new Error('View changed while attaching.');
        };
        await control.ready;
        await control.request('refresh-client -f pause-after=5');
        assertAttached();
        await this.#tmuxSessions.verifyAttachment(pane, assertAttached);
        assertAttached();
        control.verified = true;
        return control;
      } catch (error) { control.detach(); throw error; }
    })().finally(() => { if (this.opening.get(sid) === opening) this.opening.delete(sid); });
    opening.task = task; this.opening.set(sid, opening); return task;
  }
  async open(key) {
    const pane = this.pane(key); if (pane.dead) throw new Error('This session has ended. Create a new session rather than restarting it implicitly.');
    const prior = this.views.get(key); if (prior?.active && prior.initialized) return pane;
    const view = { pane, active: true, initialized: false, snapshotSerial: 0 };
    this.views.set(key, view);
    await this.control(pane);
    if (this.views.get(key) !== view || !view.active) return pane;
    await this.snapshot(key); return pane;
  }
  async snapshot(key) {
    const view = this.views.get(key); if (!view?.active) return;
    const serial = view.snapshotSerial = (view.snapshotSerial || 0) + 1;
    view.initialized = false;
    const current = () => this.views.get(key) === view && view.active && view.snapshotSerial === serial && this.connected && !this.closing;
    const pane = this.pane(key); const c = await this.control(pane);
    if (!current() || this.controls.get(pane.sessionId) !== c) return;
    const values = (await c.request(`display-message -p -t ${q(pane.paneId)} ${q('#{pane_width}|#{pane_height}|#{cursor_x}|#{cursor_y}|#{alternate_on}|#{keypad_cursor_flag}|#{mouse_standard_flag}|#{mouse_button_flag}|#{mouse_any_flag}|#{mouse_sgr_flag}|#{bracketed_paste_flag}|#{cursor_flag}')}`)).map(b => b.toString()).join('');
    if (!current() || this.controls.get(pane.sessionId) !== c) return;
    const m = values.split('|').map(Number);
    const { cols, rows } = geometry(m[0], m[1]);
    const history = m[4] ? 0 : this.profile.scrollback;
    const { unescapeOctal } = require('./core.cjs');
    await c.request(`capture-pane -p -e -C -t ${q(pane.paneId)} -S -${history}`, body => {
      if (!current() || this.controls.get(pane.sessionId) !== c) return;
      const content = Buffer.concat(body.flatMap((line, i) => i ? [Buffer.from('\r\n'), unescapeOctal(line)] : [unescapeOctal(line)]));
      this.emit('snapshot', key, { data: content.toString('base64'), cols, rows, cursorX: m[2], cursorY: m[3], alternate: !!m[4], modes: m.slice(5) });
      view.initialized = true;
    });
  }
  async input(key, data) {
    const v = this.views.get(key);
    if (!this.connected || !v?.active || !v.initialized) throw new Error('Not connected. Input was not sent.');
    if (typeof data !== 'string' || Buffer.byteLength(data) > 1024 * 1024) throw new Error('Paste exceeds 1 MB. Upload it as a file instead.');
    const size = Buffer.byteLength(data);
    if (!size) return;
    // Reserve every event synchronously, including events sharing a pending batch.
    // Budgets cover unacknowledged data, not just the number of transport requests.
    if ((v.inputMessages || 0) >= 256 || size > 2 * 1024 * 1024 - (v.inputBytes || 0)) {
      throw new Error('Input queue is full. This input was not sent.');
    }
    const serial = v.inputSerial || 0, snapshotSerial = v.snapshotSerial;
    const admittedControl = this.controls.get(v.pane.sessionId);
    const current = () => this.views.get(key) === v && v.active && v.initialized &&
      (v.inputSerial || 0) === serial && v.snapshotSerial === snapshotSerial &&
      this.connected && !this.closing && this.controls.get(v.pane.sessionId) === admittedControl && !admittedControl?.closed;
    v.inputMessages = (v.inputMessages || 0) + 1; v.inputBytes = (v.inputBytes || 0) + size;
    // Coalesce adjacent, not-yet-dispatched typing and complete editing keys.
    // Enter, other control events and multi-chunk pastes remain acknowledgement
    // barriers: a failure must never release a later submission into a partially delivered command.
    const batchable = size <= 512 && (!/[\x00-\x1f\x7f]/.test(data) || BATCHABLE_EDITING_KEY.test(data));
    let batch = v.inputBatch;
    if (batchable && batch?.batchable && !batch.started && batch.serial === serial &&
      batch.snapshotSerial === snapshotSerial && batch.control === admittedControl && batch.size + size <= 512) {
      batch.parts.push(Buffer.from(data)); batch.size += size;
      return batch.send.finally(() => { v.inputMessages--; v.inputBytes -= size; });
    }
    batch = { parts: [Buffer.from(data)], size, batchable, serial, snapshotSerial,
      control: admittedControl, started: false, send: null };
    v.inputBatch = batch;
    const send = batch.send = (v.inputTail || Promise.resolve()).then(async () => {
      batch.started = true;
      if (v.inputBatch === batch) v.inputBatch = null;
      if (!current()) throw new Error('View changed while sending input. Remaining input was discarded.');
      const c = await this.control(v.pane);
      if (c !== admittedControl || !current()) throw new Error('View changed while sending input. Remaining input was discarded.');
      const bytes = batch.parts.length === 1 ? batch.parts[0] : Buffer.concat(batch.parts, batch.size);
      // Hex input cannot become a shell expansion or a tmux command. Recheck at
      // actual transport dispatch too: another pane may be using the same channel.
      for (let i = 0; i < bytes.length; i += 512) {
        if (!current()) throw new Error('View changed while sending input. Remaining input was discarded.');
        await c.request(`send-keys -H -t ${q(v.pane.paneId)} ${[...bytes.subarray(i, i + 512)].map(x => x.toString(16).padStart(2, '0')).join(' ')}`, undefined, current);
      }
      if (!current()) throw new Error('View changed while sending input. Remaining input was discarded.');
    });
    v.inputTail = send.catch(() => {
      // Never send an already-queued Enter after a failed/partial paste. A later
      // deliberate input event gets a new serial; old events are never replayed.
      if ((v.inputSerial || 0) === serial) v.inputSerial = serial + 1;
    });
    return send.finally(() => { v.inputMessages--; v.inputBytes -= size; });
  }

  async resize(key, cols, rows) {
    integer(cols, 20, 1000, 'columns'); integer(rows, 5, 500, 'rows');
    const view = this.views.get(key); if (!view?.active) return;
    const p = this.pane(key); const c = await this.control(p);
    if (this.views.get(key) !== view || !view.active || !this.connected || this.closing || this.controls.get(p.sessionId) !== c) return;
    // Existing split windows keep their pane topology. Single-pane windows follow their own app view.
    if (p.windowPanes === 1) {
      await c.request(`resize-window -t ${q(p.windowId)} -x ${cols} -y ${rows}`);
    } else {
      await c.request(`resize-pane -t ${q(p.paneId)} -x ${cols} -y ${rows}`);
    }
  }
  closeView(key) {
    const view = this.views.get(key); if (!view) return; view.active = false; this.views.delete(key);
    if (![...this.views.values()].some(v => v.pane.sessionId === view.pane.sessionId && v.pane.sessionToken === view.pane.sessionToken && v.active)) {
      const control = this.controls.get(view.pane.sessionId);
      if (control && (control.sessionToken === undefined || control.sessionToken === view.pane.sessionToken)) {
        control.detach(); this.controls.delete(view.pane.sessionId);
      }
      if (this.opening.get(view.pane.sessionId)?.token === view.pane.sessionToken) this.opening.delete(view.pane.sessionId);
    }
  }
  async createTask(name, code, launchOptions) { return this.create(name, require('./action-catalog.cjs').taskCommand(code), launchOptions); }
  async create(name, launchCommand) {
    sessionName(name);
    // Only this explicit action creates a process. Reconnect and discovery never call it.
    // history-limit is fixed when a pane is created. Configure a new session around an
    // app-owned temporary sleep window, then create the user's shell with the correct limit.
    const created = (await this.checked(`${this.prefix} new-session -d -s ${q(name)} -x 120 -y 36 -P -F ${q('#{session_id} #{window_id}')} ${q('exec sleep 60')}`)).trim();
    const match = /^(\$\d+) (@\d+)$/.exec(created);
    if (!match) throw new Error('Could not identify the new session. Creation was not retried.');
    const [, sid, placeholder] = match;
    await this.checked(`${this.prefix} set-option -t ${q(sid)} history-limit ${this.profile.scrollback}`);
    await this.checked(`${this.prefix} set-option -t ${q(sid)} destroy-unattached off`);
    const actualWindow = (await this.checked(`${this.prefix} new-window -d -t ${q(sid)} -n Shell -P -F ${q('#{window_id}')}${launchCommand === undefined ? '' : ' ' + q(launchCommand)}`)).trim();
    if (!/^@\d+$/.test(actualWindow)) throw new Error('The new shell could not be identified. Creation was not retried.');
    await this.checked(`${this.prefix} kill-window -t ${q(placeholder)}`);
    await this.checked(`${this.prefix} select-window -t ${q(actualWindow)}`);
    await this.discover();
    const p = this.panes.find(p => p.sessionId === sid);
    if (!p) throw new Error('The new session exited before it could be opened. Its launch was not retried.');
    return p;
  }
  async rename(key, name) {
    await this.#tmuxSessions.rename(this.pane(key), name);
    return this.discover();
  }
  async endSession(key) {
    await this.#tmuxSessions.end(this.pane(key));
    return this.discover();
  }
  sftp() { if (!this.connected) return Promise.reject(new Error('Not connected.')); return new Promise((resolve, reject) => this.client.sftp((e, s) => e ? reject(e) : resolve(s))); }
  disconnect() {
    this.closing = true; this.connected = false;
    this.clearConnectionWork(new Error('Disconnected. Command completion is unknown; no command was retried.'));
    // Drop this object's references. The caller separately decides whether retry secrets survive.
    // JavaScript and the SSH library do not promise secure memory zeroization.
    const client = this.client; this.client = null; this.secrets = {}; closeSshTransport(client);
  }
}
function ignoreClosedChannelError() {}
module.exports = { Remote };
