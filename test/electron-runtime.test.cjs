'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { runtimeSpec, assertVersions, verifySdk, sdkExecutable } = require('../scripts/lib/electron-sdk.cjs');
const { assertRuntime } = require('../src/runtime-identity.cjs');
const metadata = require('../package.json');

test('the npm launcher cannot silently select an older packaged or test runtime', () => {
  const spec = runtimeSpec();
  assert.ok(require('semver').gte(spec.version, '45.8.3'), 'Electron must include the December Chromium backports');
  assert.equal(require('electron/package.json').version, spec.version);
  const versions = { electron: spec.version, node: spec.node, chrome: spec.chrome };
  assertVersions(versions, spec);
  assertRuntime(versions, metadata.electronRuntime);
  for (const key of ['electron', 'node', 'chrome']) {
    const wrong = { ...versions, [key]: '0.0.0' };
    assert.throws(() => assertVersions(wrong, spec), /differs/);
    assert.throws(() => assertRuntime(wrong, metadata.electronRuntime), /differs/);
  }
  assert.throws(() => assertRuntime({}, metadata.electronRuntime), /differs/);
  assert.throws(() => assertRuntime(versions, undefined), /differs/);
  assert.throws(() => runtimeSpec({ ...metadata, build: { ...metadata.build, electronVersion: '0.0.0' } }), /must agree/);
  assert.throws(() => runtimeSpec({ ...metadata, build: { ...metadata.build, electronDownload: {} } }), /pinned SHA-256/);
});

test('SDK cache corruption, hardlinks and old version metadata fail before executing a binary', t => {
  const parent = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'nerdsshell-sdk-test-'));
  t.after(() => { assert.equal(path.dirname(directory), parent); fs.rmSync(directory, { recursive: true, force: true }); });
  const file = path.join(directory, 'electron.exe');
  const bytes = Buffer.from('inert SDK regression fixture');
  fs.writeFileSync(file, bytes);
  const spec = { ...runtimeSpec(), executableSha256: createHash('sha256').update(bytes).digest('hex') };
  fs.writeFileSync(path.join(directory, 'version'), spec.version);
  let calls = 0;
  const execute = () => { calls++; return { status: 0, stdout: JSON.stringify({ electron: spec.version, node: spec.node, chrome: spec.chrome }) }; };
  assert.equal(verifySdk(directory, spec, execute), directory);
  assert.equal(calls, 1);
  assert.equal(sdkExecutable(directory, spec, execute), path.join(directory, 'electron.exe'), 'SDK selection must not depend on npm launcher path.txt or its Unix fallback');
  calls = 0;
  fs.appendFileSync(file, 'tampered');
  assert.throws(() => verifySdk(directory, spec, execute), /verified official archive/);
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(path.join(directory, 'version'), '0.0.0');
  assert.throws(() => verifySdk(directory, spec, execute), /version file differs/);
  fs.writeFileSync(path.join(directory, 'version'), spec.version);
  fs.linkSync(file, path.join(directory, 'linked.exe'));
  assert.throws(() => verifySdk(directory, spec, execute), /ordinary unlinked file/);
  assert.equal(calls, 0);
});

test('a cached SDK with the expected filename and version must report the pinned embedded Node', t => {
  const parent = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'nerdsshell-sdk-runtime-'));
  t.after(() => { assert.equal(path.dirname(directory), parent); fs.rmSync(directory, { recursive: true, force: true }); });
  const bytes = Buffer.from('inert runtime-probe fixture');
  fs.writeFileSync(path.join(directory, 'electron.exe'), bytes);
  const spec = { ...runtimeSpec(), executableSha256: createHash('sha256').update(bytes).digest('hex') };
  fs.writeFileSync(path.join(directory, 'version'), spec.version);
  assert.throws(() => verifySdk(directory, spec, () => ({ status: 0, stdout: JSON.stringify({ electron: spec.version, node: '24.22.2', chrome: spec.chrome }) })), /node runtime differs/);
});

test('Apple Silicon selects the Darwin bundle and refuses a changed or redirected framework before launch', t => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nerdsshell-sdk-mac-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = { platform: 'darwin', arch: 'arm64' };
  const spec = runtimeSpec(metadata, target);
  assert.equal(spec.filename, `electron-v${metadata.electronRuntime.version}-darwin-arm64.zip`);
  assert.equal(spec.executable, 'Electron.app/Contents/MacOS/Electron');
  assert.throws(() => runtimeSpec(metadata, { ...target, arch: 'x64' }), /supported Electron SDK targets/);
  const executable = path.join(directory, spec.executable);
  const framework = path.join(directory, 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  const write = (file, bytes) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return createHash('sha256').update(bytes).digest('hex');
  };
  spec.executableSha256 = write(executable, 'inert Electron executable');
  spec.frameworkSha256 = write(framework, 'inert Electron framework');
  fs.writeFileSync(path.join(directory, 'version'), spec.version);
  let calls = 0;
  const execute = () => {
    calls++;
    return { status: 0, stdout: JSON.stringify({ electron: spec.version, node: spec.node, chrome: spec.chrome }) };
  };
  assert.equal(sdkExecutable(directory, spec, execute), executable);
  fs.appendFileSync(framework, 'tampered');
  assert.throws(() => verifySdk(directory, spec, execute), /SDK framework differs/);
  const replacement = path.join(directory, 'outside-framework');
  fs.rmSync(framework);
  write(replacement, 'inert Electron framework');
  fs.linkSync(replacement, framework);
  assert.throws(() => verifySdk(directory, spec, execute), /SDK framework must be an ordinary unlinked file/);
  assert.equal(calls, 1);
});
