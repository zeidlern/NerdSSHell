'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const { lockedPackages } = require('./lib/lock-packages.cjs');
const { verifyNativeNotices, verifyRuntimeNotices } = require('./lib/native-notices.cjs');
const { PRODUCT_NAME } = require('../src/branding.cjs');

const root = path.resolve(__dirname, '..');
const defaultBuild = process.platform === 'darwin' ? path.join('mac-arm64', `${PRODUCT_NAME}.app`) : 'win-unpacked';
const unpacked = path.resolve(process.argv[2] || path.join(root, 'dist', defaultBuild));
const macBundle = path.extname(unpacked) === '.app';
const resources = path.join(unpacked, macBundle ? 'Contents/Resources' : 'resources');
const archive = path.join(resources, 'app.asar');
assert.deepEqual(asar.extractFile(archive, path.join('node_modules', 'ssh2', 'lib', 'client.js')), fs.readFileSync(require.resolve('ssh2/lib/client.js')),
  'Packaged SSH client differs from the prepared and tested source');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
// Git may check Markdown out as CRLF on Windows; preserve byte comparisons
// for the packaged licenses while normalizing only the text inventory.
const notices = fs.readFileSync(path.join(root, 'docs', 'THIRD-PARTY-NOTICES.md'), 'utf8').replaceAll('\r\n', '\n');
const metadata = require('../package.json');
const packaged = JSON.parse(asar.extractFile(archive, 'package.json'));
assert.deepEqual(packaged.electronRuntime, metadata.electronRuntime, 'Packaged Electron runtime differs from the notice inputs');
assert.equal(packaged.dependencies?.['node-pty'], metadata.dependencies['node-pty'], 'Packaged node-pty differs from the notice inputs');
verifyNativeNotices(root, metadata, notices);
let verified = 0;
for (const file of ['LICENSE', 'docs/THIRD-PARTY-NOTICES.md']) {
  assert.deepEqual(asar.extractFile(archive, file), fs.readFileSync(path.join(root, file)), `${file} differs in packaged ASAR`);
}

for (const [name, entry] of lockedPackages(lock, true)) {
  const dir = path.join(root, ...name.split('/'));
  const packageJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(packageJson.version, entry.version, `${name} version differs from lockfile`);
  const files = fs.readdirSync(dir).filter(file => /^(LICENSE|LICENCE|COPYING|NOTICE)(\.|$)/i.test(file));
  assert.ok(files.length, `${name} has no installed license file`);
  assert.ok(notices.includes(`## ${packageJson.name} ${entry.version}\n`), `${name} absent from generated notices`);
  for (const file of files) {
    const original = fs.readFileSync(path.join(dir, file));
    const bundled = asar.extractFile(archive, path.join(...name.split('/'), file));
    assert.deepEqual(bundled, original, `${name}/${file} differs in packaged ASAR`);
    assert.ok(notices.includes(original.toString('utf8').replaceAll('\r\n', '\n').trimEnd()), `${name}/${file} text absent from notices`);
    verified++;
  }
}

const mas = process.argv[3] === '--mas';
assert.ok(!mas || macBundle, 'MAS notices require a Mac app bundle');
const runtime = macBundle ? (mas ? 'mas-arm64' : 'darwin-arm64') : 'win32-x64';
verifyRuntimeNotices(macBundle ? resources : unpacked, runtime);
console.log(`Verified project license, native and artwork notices, ${verified} exact packaged JavaScript license files and Electron/Chromium notices.`);
