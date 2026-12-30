'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const metadata = require('../package.json');
const mac = require('../scripts/electron-builder-mac.cjs');
const config = require('../scripts/electron-builder-mas.cjs');
const { spec, verifyStoreFiles, bundleDigest } = require('../scripts/Verify-MAS.cjs');
const { verifiedArchive } = require('../scripts/lib/electron-sdk.cjs');
const { Remote } = require('../src/remote.cjs');
const { fingerprint } = require('../src/core.cjs');

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nerdsshell-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('MAS staging pins a separate archive, opts out of signing, and retains desktop integrity settings', () => {
  assert.equal(config.publish, null);
  assert.equal(config.mas.identity, null);
  assert.equal(config.mac.identity, null);
  assert.equal(config.mac.notarize, false);
  assert.deepEqual(config.mac.target, [{ target: 'mas', arch: ['arm64'] }]);
  assert.deepEqual(config.electronFuses, metadata.build.electronFuses);
  assert.deepEqual(config.asar, { smartUnpack: false });
  assert.deepEqual(config.asarUnpack, []);
  assert.equal(spec.version, metadata.electronRuntime.version);
  assert.equal(spec.filename, 'electron-v45.8.3-mas-arm64.zip');
  assert.equal(spec.checksum, '757276a4716a7fbdae61b533bb5f6608eb67b82827a8a5c3953f80a8fdb80db0');
  assert.equal(mac.electronDownload.checksums[spec.filename], undefined);
  assert.equal(mac.mas, undefined);
  assert.deepEqual(mac.directories, { output: 'dist' });
  assert.equal(config.directories.output, 'dist/mas-unsigned-' + metadata.version);
  assert.deepEqual(config.mac.extendInfo, mac.mac.extendInfo);
  assert.match(config.mac.extendInfo.NSLocalNetworkUsageDescription, /SSH.+SFTP/);
});

test('a local archive override cannot substitute an ordinary Darwin or corrupted runtime', async t => {
  const original = process.env.NERDSSHELL_ELECTRON_ARCHIVE;
  t.after(() => {
    if (original === undefined) delete process.env.NERDSSHELL_ELECTRON_ARCHIVE;
    else process.env.NERDSSHELL_ELECTRON_ARCHIVE = original;
  });
  const file = path.join(temporary(t), spec.filename);
  fs.writeFileSync(file, 'synthetic runtime');
  process.env.NERDSSHELL_ELECTRON_ARCHIVE = file;
  await assert.rejects(verifiedArchive(spec), /differs from the reviewed pin/);
});

test('MAS resource checks reject desktop update components, native providers and missing SSH modules', () => {
  const required = ['/src/remote.cjs', '/src/workbench.cjs', '/src/standard-remote.cjs', '/src/transfer.cjs', '/ui/app.js',
    '/node_modules/ssh2/lib/index.js', '/node_modules/ssh2/lib/client.js', '/node_modules/ssh2/lib/protocol/SFTP.js',
    '/node_modules/asn1/lib/index.js', '/node_modules/bcrypt-pbkdf/index.js', '/node_modules/safer-buffer/safer.js',
    '/node_modules/tweetnacl/nacl-fast.js'];
  verifyStoreFiles(required);
  for (const name of ['release-updater', 'mac-preview-updater', 'update-handoff', 'release-transport']) {
    assert.throws(() => verifyStoreFiles([...required, '/src/' + name + '.cjs']), /desktop update/);
  }
  for (const name of ['/node_modules/node-pty/prebuilds/darwin-arm64/pty.node', '/lib/spawn-helper', '/a.node']) {
    assert.throws(() => verifyStoreFiles([...required, name]), /native module/);
  }
  for (const missing of required) assert.throws(() => verifyStoreFiles(required.filter(file => file !== missing)), /Missing remote/);
});

test('staging receipt detects edited bytes, hard links and escaping bundle links', t => {
  const root = temporary(t), bundle = path.join(root, 'Fixture.app');
  fs.mkdirSync(bundle);
  const file = path.join(bundle, 'component');
  fs.writeFileSync(file, 'original');
  const digest = bundleDigest(bundle);
  fs.writeFileSync(file, 'tampered');
  assert.notEqual(bundleDigest(bundle), digest);
  const external = path.join(root, 'external');
  fs.linkSync(file, external);
  assert.throws(() => bundleDigest(bundle), /unlinked/);
  fs.unlinkSync(external);
  if (process.platform === 'win32') return;
  fs.writeFileSync(external, 'outside');
  fs.symlinkSync('../external', path.join(bundle, 'link'));
  assert.throws(() => bundleDigest(bundle), /escapes staging/);
});

test('Mac App Store UI hides only desktop launchers and release shortcuts', () => {
  const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.match(html, /data-mac-only data-hide-mas hidden><button id="localZsh"/);
  assert.match(html, /data-public-link="releases" data-hide-mas/);
  const configure = source.slice(source.indexOf('function configurePlatform('), source.indexOf('function localComputerName('));
  for (const macAppStore of [true, false]) {
    const launcher = { hidden: true }, releases = { hidden: false }, shortcut = { hidden: true }, windows = {};
    const nodes = { '[data-mac-only]': [launcher, shortcut], '[data-windows-only]': [windows], '[data-hide-mas]': [launcher, releases] };
    vm.runInNewContext(configure + '\nconfigurePlatform(state);', {
      document: { querySelectorAll: key => nodes[key] || [] }, state: { platform: 'darwin', macAppStore }
    });
    assert.equal(launcher.hidden, macAppStore);
    assert.equal(releases.hidden, macAppStore);
    assert.equal(shortcut.hidden, false);
    assert.equal(windows.hidden, true);
  }
});

test('sandbox denial of known_hosts stays fatal, and absent or rejected trust never approves silently', async t => {
  const home = temporary(t);
  t.mock.method(os, 'homedir', () => home);
  const key = Buffer.from('synthetic server key');
  const remote = new Remote({ id: 'fixture', username: 'user', host: 'synthetic.invalid' }, {
    trust: assert.fail, savePin: assert.fail, pins: { 'synthetic.invalid:22': fingerprint(key) }
  });
  const denied = t.mock.method(fs, 'readFileSync', file => {
    assert.equal(file, path.join(home, '.ssh', 'known_hosts'));
    throw Object.assign(new Error('Sandbox denied'), { code: 'EPERM' });
  });
  await assert.rejects(remote.verifyHost(key), { code: 'EPERM' });
  denied.mock.restore();
  remote.pins = {};
  remote.trust = async () => false;
  assert.equal(await remote.verifyHost(key), false);
  remote.trust = async () => true;
  remote.savePin = () => { throw new Error('Trust store rejected write'); };
  await assert.rejects(remote.verifyHost(key), /rejected write/);
  assert.deepEqual(remote.pins, {});
});
