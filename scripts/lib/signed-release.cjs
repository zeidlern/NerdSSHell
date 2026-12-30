'use strict';

// The protected owner-created tag binds the locally verified, stapled DMG
// to the exact main commit, the CI application archive and its source offers.
// No signing key, notarization submission or credential is sent to Actions.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha256 = /^[0-9a-f]{64}$/;
const limit = 512 * 1024 * 1024;
const mode = 'developer-id';

function supplementNames(pkg) {
  const runtime = pkg.electronRuntime?.version;
  assert.match(runtime, versionPattern, 'Pin the Electron version before preparing source supplements');
  assert.equal(runtime, pkg.build?.electronVersion);
  return ['Blink', 'FFmpeg', 'MPL'].map(name =>
    'NerdSSHell-Electron-' + runtime + '-' + name + '-source.tar.gz').concat('SOURCE-ACCESS.md');
}

function imageName(version) {
  assert.match(version, versionPattern);
  return 'NerdSSHell-' + version + '-arm64-Preview.dmg';
}

function message(source, recordedHash, assets) {
  assert.match(source.sha, /^[0-9a-f]{40}$/);
  assert.match(recordedHash, sha256, 'Invalid Mac application archive digest');
  const names = [imageName(source.version), ...supplementNames(source.pkg)].sort();
  assert.ok(Array.isArray(assets) && assets.length === names.length, 'Missing owner-approved assets');
  const files = assets.map(({ name, size, sha256: digest }, i) => {
    assert.equal(name, names[i], 'Unexpected or duplicate owner-approved asset');
    assert.ok(Number.isSafeInteger(size) && size > 0 && size <= limit, 'Invalid approved file size');
    assert.match(digest, sha256);
    return { name, size, sha256: digest };
  });
  return 'NerdSSHell v' + source.version + '\n\n' +
    'Developer ID application and disk image signed, notarized, stapled and verified on macOS.\n' +
    JSON.stringify({ format: 1, source: source.sha, asarSha256: recordedHash, assets: files });
}

function createEndorsement({ sha, version, asarSha256, pkg = require('../../package.json') }, dir) {
  const files = fs.readdirSync(dir).sort().map(name => {
    const file = path.join(dir, name), stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid file in signed payload');
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.length, stat.size);
    return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  return message({ sha, version, pkg }, asarSha256, files) + '\n';
}

function readEndorsement(tag, source) {
  assert.equal(tag.sha, source.tagObject, 'Unexpected Git tag object');
  assert.equal(tag.tag, source.tag);
  assert.equal(tag.object?.type, 'commit', 'Signed releases require a direct commit target');
  assert.equal(tag.object.sha, source.sha);
  assert.ok(typeof tag.message === 'string' && tag.message.length <= 8192, 'Invalid release annotation');
  const body = tag.message.trimEnd();
  const receipt = JSON.parse(body.split('\n').at(-1));
  // Re-serialize using only allowed fields. Reject alternate formats, duplicate
  // keys, changed metadata or a manifest copied from another version.
  assert.equal(body, message(source, receipt.asarSha256, receipt.assets), 'Invalid release annotation');
  return receipt;
}

function checkEndorsedFiles(source, files) {
  if (source.pkg?.publishMacArm64 !== mode) return;
  assert.ok(source.endorsement, 'Missing approved Mac files');
  for (const expected of source.endorsement.assets) {
    assert.deepEqual(files.find(item => item.name === expected.name), expected,
      'File does not match the immutable owner tag: ' + expected.name);
  }
}

module.exports = { mode, imageName, supplementNames, createEndorsement, readEndorsement, checkEndorsedFiles };
