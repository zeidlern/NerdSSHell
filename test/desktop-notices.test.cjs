'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('license preload sends a fixed IPC request and never forwards arguments', async () => {
  let api;
  vm.runInNewContext(source('src/preload.cjs'), {
    require: () => ({ contextBridge: { exposeInMainWorld(_name, value) { api = value; } },
      ipcRenderer: { invoke: (...args) => args } })
  });
  assert.deepEqual(await api.licenseNotices('file:///untrusted'), ['nerdsshell:licenseNotices']);
});

test('Help opens local notices on demand, once, and treats embedded markup as text', async () => {
  let callback, reads = 0;
  const panel = { open: false, addEventListener(name, listener) { assert.equal(name, 'toggle'); callback = listener; } };
  const content = { textContent: '', set innerHTML(_) { assert.fail('unexpected HTML'); } };
  const text = '<img src=x onerror=bad()> & <script>bad()</script>';
  const js = source('ui/app.js');
  vm.runInNewContext(js.slice(js.indexOf("$('licensePanel').addEventListener"), js.indexOf("for (const link of $('helpDialog')")), {
    $: id => ({ licensePanel: panel, licenseText: content })[id],
    api: { licenseNotices: async () => { reads++; return text; } }
  });
  await callback(); assert.equal(reads, 0);
  panel.open = true; await callback(); await callback();
  assert.equal(reads, 1); assert.equal(content.textContent, text);
  assert.match(source('ui/index.html'), /id="licenseText" tabindex="0"/);
});

test('the terminal provider excludes unrelated native binaries on both desktop targets', () => {
  const win = require('../package.json').build, mac = require('../scripts/electron-builder-mac.cjs');
  for (const [cfg, excluded] of [[mac, ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-x64']],
    [win, ['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-arm64']]]) {
    for (const arch of excluded) assert.ok(cfg.files.some(glob => glob.startsWith('!') &&
      path.posix.matchesGlob('node_modules/node-pty/prebuilds/' + arch + '/pty.node', glob.slice(1))), arch);
  }
});
