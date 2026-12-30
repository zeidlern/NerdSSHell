'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { appPath, dmgPath, outDir, run, sha256, verifyMacImage } = require('./Verify-Mac.cjs');
const { macRuntimeInventory } = require('./lib/electron-inventory.cjs');
const { PRODUCT_NAME } = require('../src/branding.cjs');
const metadata = require('../package.json');

const root = path.resolve(__dirname, '..');

function signatureInfo(file) {
  const result = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', file], {
    encoding: 'utf8', timeout: 15_000, env: { ...process.env, LC_ALL: 'C' }
  });
  assert.ifError(result.error);
  return result;
}

function verifyPreviewSigning(application, image) {
  const appSignature = signatureInfo(application);
  assert.equal(appSignature.status, 0, 'Unable to read the application signature');
  assert.match(appSignature.stderr, /^Signature=adhoc$/m, 'The Mac preview application must be ad hoc signed');
  assert.match(appSignature.stderr, /^TeamIdentifier=not set$/m, 'The Mac preview application must be signed without a publisher identity');
  const imageSignature = signatureInfo(image);
  assert.equal(imageSignature.status, 1, 'The Mac preview disk image must be unsigned');
  assert.match(imageSignature.stderr, /code object is not signed at all/, 'Unable to confirm the preview disk image has no signature');
}

function describe(file) {
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size > 0, 'Release assets must be ordinary nonempty files');
  return { name: path.basename(file), sha256: sha256(fs.readFileSync(file)), size: stat.size };
}

function prepare(args) {
  const sourceSha = args[0];
  assert.ok(args.length === 1 && /^[a-f0-9]{40}$/.test(sourceSha), 'Pass the full reviewed commit SHA');
  assert.equal(process.platform, 'darwin', 'Prepare the release asset on macOS');
  assert.equal(process.arch, 'arm64', 'Prepare the release asset on Apple Silicon');
  assert.equal(run('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: root }).trim(), sourceSha, 'Checkout differs from reviewed source');
  assert.equal(run('/usr/bin/git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root }).trim(), '', 'Checkout has modified tracked files');
  const original = describe(dmgPath);
  const archive = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  const asarSha256 = describe(archive).sha256;
  run(process.execPath, [path.join(__dirname, 'Verify-Mac.cjs')], { cwd: root, stdio: 'inherit', timeout: 180_000 });
  const target = path.join(outDir, 'mac-release');
  assert.ok(!fs.existsSync(target), 'mac-release already exists');
  const stage = fs.mkdtempSync(path.join(outDir, '.mac-release-'));
  try {
    const image = path.join(stage, `${PRODUCT_NAME}-${metadata.version}-arm64-Preview.dmg`);
    fs.copyFileSync(dmgPath, image, fs.constants.COPYFILE_EXCL);
    const artifact = describe(image);
    assert.deepEqual(artifact, { ...original, name: path.basename(image) }, 'Disk image bytes changed during release preparation');
    verifyMacImage(image);
    verifyPreviewSigning(appPath, image);
    const sbom = path.join(stage, 'SBOM-runtime-macos-arm64.spdx.json');
    const windowsInventory = require('../docs/SBOM-runtime.spdx.json');
    fs.writeFileSync(sbom, `${JSON.stringify(macRuntimeInventory(windowsInventory, metadata), null, 2)}\n`, { flag: 'wx' });
    const receipt = { sourceSha, version: metadata.version, platform: 'darwin', arch: 'arm64',
      asarSha256, artifact, runtimeSbom: describe(sbom), signing: { kind: 'ad-hoc', notarized: false } };
    assert.equal(describe(archive).sha256, asarSha256, 'Application archive changed during preview verification');
    fs.writeFileSync(path.join(stage, 'mac-release.json'), `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(stage, target);
    console.log(`Verified macOS release assets at ${target}`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  prepare(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
