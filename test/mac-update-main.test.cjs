'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const filename = path.resolve(__dirname, '../src/main.cjs');
const source = fs.readFileSync(filename, 'utf8');
const actual = createRequire(filename);
const version = '1.3.1';
const release = { version: '1.3.2' };
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function waitFor(value) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const result = value();
    if (result) return result;
    await tick();
  }
  assert.fail('Timed out waiting for the main-process fixture');
}

function findUpdateItem(items = []) {
  for (const item of items) {
    if (/^Check for Updates(?:…|\.\.\.)$/.test(item.label || '')) return item;
    const nested = findUpdateItem(item.submenu?.items || item.submenu);
    if (nested) return nested;
  }
  return undefined;
}

async function fixture(t, settings = {}) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nerdsshell-mac-update-main-'));
  const image = path.join(directory, `NerdSSHell-${release.version}-arm64.dmg`);
  const boot = deferred(), handlers = new Map(), events = [], opened = [], checks = [], controllers = [], errors = [], timers = [];
  let window, menu;

  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: settings.packaged !== false,
    getPath: () => directory,
    setPath() {},
    getVersion: () => version,
    commandLine: {
      getSwitchValue: name => {
        if (name === 'user-data-dir') return directory;
        if (name === 'remote-debugging-port' && settings.debugging) return '9222';
        return '';
      },
      hasSwitch: name => name === 'remote-debugging-port' && !!settings.debugging
    },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    setAppUserModelId() {},
    quit() {
      const event = { preventDefault() { this.prevented = true; } };
      app.emit('before-quit', event);
      if (!event.prevented) app.finished = true;
    },
    exit(code) { errors.push(new Error(`Unexpected startup exit ${code}`)); }
  });

  class Window extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = new EventEmitter();
      const mainFrame = { url: 'nerdsshell://app/ui/index.html' };
      Object.assign(this.webContents, {
        mainFrame,
        getURL: () => mainFrame.url,
        isDestroyed: () => !!this.webContents.destroyed,
        send: (_channel, event) => events.push(event),
        setWindowOpenHandler() {},
        session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }
      });
    }
    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    focus() {}
    flashFrame() {}
    loadURL() {
      this.webContents.emit('did-start-loading');
      return boot.promise;
    }
  }

  class MacPreviewUpdater {
    constructor(callbacks) {
      this.callbacks = callbacks;
      this.cancellations = 0;
      this.active = new Set();
      controllers.push(this);
    }
    check({ manual = false } = {}) {
      const controller = new AbortController();
      this.active.add(controller);
      const request = { manual, signal: controller.signal };
      checks.push(request);
      request.done = Promise.resolve().then(() => settings.onCheck?.(this.callbacks, request, image))
        .finally(() => this.active.delete(controller));
      return request.done;
    }
    async cancel() {
      this.cancellations++;
      for (const controller of this.active) controller.abort();
    }
  }

  const electron = {
    app, BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    dialog: { showErrorBox: (_title, details) => errors.push(new Error(details)) },
    clipboard: {},
    Menu: {
      buildFromTemplate: items => ({ items }),
      setApplicationMenu: value => { menu = value; },
      getApplicationMenu: () => menu
    },
    shell: {
      openPath: async resolved => { opened.push(resolved); return ''; },
      openExternal: async () => { assert.fail('The update integration must open local disk images only'); }
    },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    net: { request() { assert.fail('The test controller must never use the network'); } },
    safeStorage: { isEncryptionAvailable: () => false }
  };

  t.after(async () => {
    boot.resolve();
    for (const controller of controllers) await controller.cancel();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  vm.runInNewContext(source, {
    require: name => {
      if (name === 'electron') return electron;
      if (name === 'node:timers') return { setInterval(fn, ms) { const timer = { fn, ms, active: true, unref() { this.unrefed = true; } }; timers.push(timer); return timer; }, clearInterval(timer) { timer.active = false; } };
      if (settings.mas && /^\.\/(release-updater|mac-preview-updater|release-transport|update-handoff)\.cjs$/.test(name)) {
        assert.fail('Store builds omit desktop updater modules');
      }
      if (settings.mas && name === './workbench.cjs') return {
        installWorkbench(options) {
          const profile = { id: 'server', name: 'Remote', host: 'synthetic.invalid', port: 22, username: 'test' };
          return actual(name).installWorkbench({ ...options,
            connections: new Map([[profile.id, { profile, remote: { connected: true } }]]),
            localFactory: assert.fail, dialog: { showOpenDialog: assert.fail } });
        }
      };
      if (name === './mac-preview-updater.cjs') return { MacPreviewUpdater };
      return actual(name);
    },
    __dirname: path.dirname(filename), Buffer, AbortController, Response, URL,
    process: {
      ...process,
      mas: settings.mas, platform: settings.platform || 'darwin', arch: settings.arch || 'arm64',
      execPath: path.join(directory, 'NerdSSHell.app', 'Contents', 'MacOS', settings.executable || 'NerdSSHell')
    },
    console, setTimeout, clearTimeout
  }, { filename });

  await waitFor(() => {
    if (errors.length) throw errors[0];
    return window;
  });
  const invoke = (name, ...args) => handlers.get(`nerdsshell:${name}`)({
    sender: window.webContents, senderFrame: window.webContents.mainFrame
  }, ...args);

  return {
    app, window, checks, controllers, errors, events, handlers, image, opened, invoke, timers,
    updateItem: () => findUpdateItem(menu?.items),
    async finishLoad() {
      window.webContents.emit('did-finish-load');
      boot.resolve();
      await tick();
      assert.deepEqual(errors, []);
    },
    reply: (prompt, choice) => invoke('promptReply', prompt.id, `choice:${choice}`)
  };
}

function updatePrompt(events) {
  return events.find(event => event.type === 'prompt' && event.buttons?.includes('Open Disk Image'));
}

test('actual Mac main checks once after load and routes the application menu to a manual check', async t => {
  const f = await fixture(t);
  f.updateItem()?.click();
  assert.deepEqual(f.checks, []);
  await f.finishLoad();
  assert.ok(f.updateItem());
  assert.equal(f.controllers.length, 1);
  assert.equal(f.controllers[0].callbacks.currentVersion, version);
  assert.equal(typeof f.controllers[0].callbacks.fetch, 'function');
  assert.deepEqual(f.checks.map(check => check.manual), [false]);
  f.window.webContents.emit('did-finish-load');
  await tick();
  assert.deepEqual(f.checks.map(check => check.manual), [false]);
  f.updateItem().click();
  await waitFor(() => f.checks.length === 2);
  assert.deepEqual(f.checks.map(check => check.manual), [false, true]);
  assert.deepEqual(f.opened, []);
});

test('source, Intel, debug, foreign executable and other platforms expose no Mac updater', async t => {
  for (const settings of [{ packaged: false }, { arch: 'x64' }, { debugging: true }, { executable: 'Electron' }, { platform: 'linux' }]) {
    const f = await fixture(t, settings);
    await f.finishLoad();
    assert.equal(f.updateItem(), undefined);
    assert.deepEqual(f.controllers, []);
    assert.deepEqual(f.checks, []);
    assert.deepEqual(f.timers, []);
  }
});

test('launching the Mac update controller grants no new renderer IPC or arbitrary help URL', async t => {
  const eligible = await fixture(t), dev = await fixture(t, { packaged: false });
  await Promise.all([eligible.finishLoad(), dev.finishLoad()]);
  assert.ok(eligible.updateItem());
  assert.deepEqual([...eligible.handlers.keys()], [...dev.handlers.keys()]);
  await assert.rejects(eligible.invoke('publicLink', 'https://fixture.invalid/fake.dmg'), /Unknown help destination/);
  assert.deepEqual(eligible.opened, []);
});

test('accepting the trusted disk image prompt opens it without quitting or installing', async t => {
  const f = await fixture(t, {
    async onCheck(callbacks, { signal }, image) {
      if (await callbacks.offer(release, signal)) await callbacks.openImage(image, signal);
    }
  });
  await f.finishLoad();
  const prompt = await waitFor(() => updatePrompt(f.events));
  assert.deepEqual(Array.from(prompt.buttons), ['Open Disk Image', 'Not Now']);
  assert.equal(prompt.cancelId, 1);
  assert.equal(prompt.defaultId, 1);
  assert.equal(prompt.rememberPasswordAvailable, false);
  assert.equal('signal' in prompt, false);
  assert.deepEqual(f.opened, []);
  await f.reply(prompt, 0);
  await f.checks[0].done;
  assert.deepEqual(f.opened, [f.image]);
  assert.notEqual(f.app.finished, true);
});

test('declining the offer never opens the image and the native menu can check again', async t => {
  const choices = [];
  const f = await fixture(t, {
    async onCheck(callbacks, { signal, manual }, image) {
      if (manual) return callbacks.notice('No Mac update is available.');
      const approved = await callbacks.offer(release, signal);
      choices.push(approved);
      if (approved) await callbacks.openImage(image, signal);
    }
  });
  await f.finishLoad();
  await f.reply(await waitFor(() => updatePrompt(f.events)), 1);
  await f.checks[0].done;
  assert.deepEqual(choices, [false]);
  assert.deepEqual(f.opened, []);
  f.updateItem().click();
  const notice = await waitFor(() => f.events.find(event => event.type === 'notice'));
  assert.equal(notice.message, 'No Mac update is available.');
});

test('renderer reload cancels the pending update offer and ignores its old reply', async t => {
  const choices = [];
  const f = await fixture(t, {
    async onCheck(callbacks, { signal }, image) {
      const approved = await callbacks.offer(release, signal);
      choices.push(approved);
      if (approved) await callbacks.openImage(image, signal);
    }
  });
  await f.finishLoad();
  const prompt = await waitFor(() => updatePrompt(f.events));
  f.window.webContents.emit('did-start-loading');
  assert.ok(f.controllers[0].cancellations > 0);
  assert.equal(f.checks[0].signal.aborted, true);
  assert.ok(f.events.some(event => event.type === 'promptCancelled' && event.id === prompt.id));
  await f.finishLoad();
  await f.reply(prompt, 0);
  await f.checks[0].done;
  assert.deepEqual(choices, [false]);
  assert.deepEqual(f.opened, []);
  assert.equal(f.checks.length, 1);
});

test('approval in the old workspace cannot open an image after reload or quit', async t => {
  for (const change of ['reload', 'quit']) {
    const stage = deferred(), approved = deferred();
    const f = await fixture(t, {
      async onCheck(callbacks, { signal }, image) {
        const choice = await callbacks.offer(release, signal);
        approved.resolve(choice);
        await stage.promise;
        if (choice) await callbacks.openImage(image, signal);
      }
    });
    await f.finishLoad();
    await f.reply(await waitFor(() => updatePrompt(f.events)), 0);
    assert.equal(await approved.promise, true);
    if (change === 'reload') {
      f.window.webContents.emit('did-start-loading');
      await f.finishLoad();
    } else {
      f.app.quit();
      await waitFor(() => f.app.finished);
    }
    assert.ok(f.controllers[0].cancellations > 0);
    assert.equal(f.checks[0].signal.aborted, true);
    stage.resolve();
    await Promise.allSettled([f.checks[0].done]);
    assert.deepEqual(f.opened, [], change);
  }
});

test('an update cannot interrupt a pending Scratchpad quit confirmation', async t => {
  const stage = deferred();
  const f = await fixture(t, {
    async onCheck(callbacks, { signal, manual }, image) {
      if (manual) return;
      await stage.promise;
      if (await callbacks.offer(release, signal)) await callbacks.openImage(image, signal);
    }
  });
  await f.finishLoad();
  f.app.nerdsshellScratchpadDirty = true;
  f.app.quit();
  const prompt = await waitFor(() => f.events.find(event => event.title === 'Discard unsaved scratchpad?'));
  f.updateItem().click();
  stage.resolve();
  await f.checks[0].done;
  assert.equal(f.checks.length, 1);
  assert.equal(updatePrompt(f.events), undefined);
  assert.deepEqual(f.opened, []);
  await f.reply(prompt, prompt.cancelId);
  await tick();
  assert.equal(f.app.nerdsshellScratchpadDirty, true);
  assert.notEqual(f.app.finished, true);
  assert.equal(f.controllers[0].cancellations, 0);
  f.updateItem().click();
  await waitFor(() => f.checks.length === 2);
  assert.equal(f.checks[1].manual, true);
});

test('eligible Mac main polls hourly while open, skips reload, and clears timer on quit', async t => {
 const f = await fixture(t); await f.finishLoad(); assert.equal(f.timers.length, 1); const timer = f.timers[0];
 assert.equal(timer.ms, 3600000); assert.equal(timer.unrefed, true); await f.checks[0].done;
 timer.fn(); await waitFor(() => f.checks.length === 2); assert.equal(f.checks[1].manual, false);
 f.window.webContents.emit('did-start-loading'); timer.fn(); assert.equal(f.checks.length, 2);
 f.window.webContents.emit('did-finish-load'); timer.fn(); await waitFor(() => f.checks.length === 3); f.app.emit('will-quit'); assert.equal(timer.active, false);
});

test('MAS main has no update mechanism or local shell path and keeps remote command review', async t => {
  const f = await fixture(t, { mas: true });
  await f.finishLoad();
  assert.equal((await f.invoke('state')).macAppStore, true);
  await assert.rejects(f.invoke('licenseNotices', '/untrusted'), /no arguments/);
  const notices = await f.invoke('licenseNotices');
  for (const expected of ['GNU AFFERO GENERAL PUBLIC LICENSE', 'Larry Ewing', 'FFmpeg and source code',
    'GNU LESSER GENERAL PUBLIC LICENSE', 'Electron contributors']) assert.ok(notices.includes(expected), expected);
  assert.equal(f.updateItem(), undefined);
  assert.deepEqual([f.controllers, f.checks, f.timers], [[], [], []]);
  await assert.rejects(f.invoke('publicLink', 'releases'), /Unknown help destination/);
  assert.deepEqual(Array.from((await f.invoke('workbenchContext')).targets, target => target.id), ['server']);
  for (const [name, ...args] of [
    ['localOpen', 'local:zsh'], ['localOpen', 'local:zsh', true], ['localAdminOpen', 'local:cmd'],
    ['workbenchActions', 'local:zsh'], ['workbenchDetect', 'local:zsh'],
    ['workbenchTemplate', 'local:zsh', 'system.disk'], ['workbenchReview', 'local:zsh', { code: 'pwd' }]
  ]) await assert.rejects(f.invoke(name, ...args), /local shell installation is not available/);
  const review = await f.invoke('workbenchReview', 'server', { code: 'pwd' });
  assert.match(review.destination, /REMOTE.*test@synthetic\.invalid:22/);
  await f.invoke('workbenchCancelReview', review.token);
  await assert.rejects(f.invoke('workbenchRun', review.token), /already used/);
  assert.deepEqual(f.opened, []);
});
