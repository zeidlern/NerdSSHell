'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { nativeNotices, verifyNativeNotices, verifyRuntimeNotices } = require('../scripts/lib/native-notices.cjs');
const metadata = require('../package.json');
const root = path.resolve(__dirname, '..');

test('desktop notices preserve the complete native headers, runtime licenses and artwork credit', () => {
  const text = nativeNotices(root, metadata);
  verifyNativeNotices(root, metadata, text + '## JavaScript dependencies\n');
  const pty = fs.readFileSync(path.join(root, 'node_modules/node-pty/src/unix/pty.cc'), 'utf8').replaceAll('\r\n', '\n');
  const header = pty.match(/\/\/ Taken from: tmux [^\n]+\n(?:\/\/[^\n]*\n)+/)[0].replace(/^\/\/ ?/gm, '');
  assert.ok(text.includes(header));
  for (const name of ['Nicholas Marriott', 'Joshua Elsasser', 'Todd Carson', 'Larry Ewing', 'using GIMP',
    'No endorsement or affiliation is implied', 'ConPTY and OpenConsole 1.25.260303002', 'Electron contributors',
    'GNU LESSER GENERAL PUBLIC LICENSE', 'END OF TERMS AND CONDITIONS', 'Version 2.1, February 1999']) {
    assert.ok(text.includes(name), `Missing ${name}`);
  }
  for (const file of ['Microsoft-Terminal.txt', 'Chromium.txt', 'Octicons.txt', 'FFmpeg-CREDITS.txt']) {
    const license = fs.readFileSync(path.join(root, 'docs/licenses', file), 'utf8').replaceAll('\r\n', '\n');
    assert.ok(text.includes(license), `Incomplete ${file}`);
  }
});

test('FFmpeg source references bind the fork, Electron release and complete upstream patch order', () => {
  const text = nativeNotices(root, metadata);
  const version = metadata.electronRuntime.version;
  assert.ok(text.includes(`NerdSSHell-Electron-${version}-FFmpeg-source.tar.gz`));
  assert.ok(text.includes('https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/'));
  const links = [...text.matchAll(/^- \[([-\w]+\.patch)\]\(([^)]+)\)$/gm)];
  const dir = `https://github.com/electron/electron/blob/v${version}/patches/ffmpeg`;
  assert.ok(text.includes(`${dir}/.patches`));
  for (const [, file, url] of links) assert.equal(url, `${dir}/${file}`);
  // Digest of patches/ffmpeg/.patches at the reviewed Electron tag, including its final LF.
  const manifest = links.map(([, file]) => file).join('\n') + '\n';
  assert.equal(createHash('sha256').update(manifest).digest('hex'), '5e517e581431416ce9758bc3cead896ffd2e455c92661c0bbda1b1e759babead');
});

test('notice verification rejects removal, tampering and a decoy valid copy after an altered notice', () => {
  const text = nativeNotices(root, metadata);
  for (const excerpt of ['Nicholas Marriott', 'Joshua Elsasser', 'Todd Carson', 'LOSS OF MIND',
    'Larry Ewing', 'Microsoft Corporation', '2015 The Chromium Authors', '2020 GitHub Inc.',
    'Electron contributors', 'GNU LESSER GENERAL PUBLIC LICENSE', 'link_with_loader_path.patch']) {
    const altered = text.replace(excerpt, '');
    assert.throws(() => verifyNativeNotices(root, metadata, altered + text), /Missing or altered/);
  }
  assert.throws(() => verifyNativeNotices(root, metadata, '## JavaScript dependencies\n'), /Missing or altered/);
});

test('changing the terminal dependency or packaged runtime requires reviewing native notices', () => {
  for (const [section, key] of [['dependencies', 'node-pty'], ['electronRuntime', 'version'],
    ['electronRuntime', 'chrome'], ['build', 'electronVersion']]) {
    const candidate = structuredClone(metadata);
    candidate[section][key] = '0.0.0';
    assert.throws(() => nativeNotices(root, candidate), /Review/);
  }
});

test('CRLF checkout retains canonical notices but upstream changes fail before generation', t => {
  const original = nativeNotices(root, metadata);
  const read = fs.readFileSync;
  let altered;
  t.mock.method(fs, 'readFileSync', (file, encoding) => {
    const text = read(file, encoding);
    if (path.basename(file) === altered) return text + 'changed';
    return text.replace(/\r?\n/g, '\r\n');
  });
  assert.ok(nativeNotices(root, metadata) === original);
  for (altered of ['pty.cc', 'Microsoft-Terminal.txt', 'Chromium.txt', 'Octicons.txt', 'FFmpeg-CREDITS.txt', 'LICENSE']) {
    assert.throws(() => nativeNotices(root, metadata), /Review the changed notice source/);
  }
});

test('runtime notice verification rejects plausible substitutes and non-files on all targets', t => {
  const license = fs.readFileSync(path.join(root, 'node_modules/electron/LICENSE'));
  const fake = Buffer.alloc(1024, 65);
  let ordinary = true, genuineElectron = true;
  t.mock.method(fs, 'lstatSync', () => ({ isFile: () => ordinary }));
  t.mock.method(fs, 'readFileSync', file => genuineElectron && path.basename(file) === 'LICENSE.electron.txt' ? license : fake);
  assert.throws(() => verifyRuntimeNotices(root, 'linux-x64'), /Unknown runtime notice platform/);
  for (const platform of ['darwin-arm64', 'mas-arm64', 'win32-x64']) {
    ordinary = false;
    assert.throws(() => verifyRuntimeNotices(root, platform), /Expected ordinary/);
    ordinary = true;
    genuineElectron = false;
    assert.throws(() => verifyRuntimeNotices(root, platform), /LICENSE\.electron\.txt differs/);
    genuineElectron = true;
    assert.throws(() => verifyRuntimeNotices(root, platform), /LICENSES\.chromium\.html differs/);
  }
});
