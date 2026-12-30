'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const { run, sha256, verifyMacResources } = require('./Verify-Mac.cjs');
const config = require('./electron-builder-mas.cjs');
const metadata = require('../package.json');

const root = path.resolve(__dirname, '..');
const output = path.join(root, config.directories.output);
const appPath = path.join(output, 'mas-arm64', config.productName + '.app');
const receipt = path.join(output, 'unsigned-staging.json');
const removedKeys = ['NSAppTransportSecurity', 'NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription', 'NSMicrophoneUsageDescription'];
const filename = `electron-v${config.electronVersion}-mas-arm64.zip`;
const spec = { filename, platform: 'mas', arch: 'arm64', version: config.electronVersion,
  checksum: config.electronDownload.checksums[filename] };
const digest = file => sha256(fs.readFileSync(file));
const plistAt = file => JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]));

function verifyStoreFiles(packaged) {
  for (const name of packaged) {
    assert.doesNotMatch(name, /(?:\.node$|\/spawn-helper$|\/node-pty\/prebuilds\/)/i, 'Unexpected native module');
    assert.doesNotMatch(name, /^\/src\/(?:release-updater|mac-preview-updater|update-handoff|release-transport)\.cjs$/i,
      'Unexpected desktop update component');
  }
  for (const file of ['src/remote.cjs', 'src/workbench.cjs', 'src/standard-remote.cjs', 'src/transfer.cjs', 'ui/app.js',
    'node_modules/ssh2/lib/index.js', 'node_modules/ssh2/lib/client.js', 'node_modules/ssh2/lib/protocol/SFTP.js',
    'node_modules/asn1/lib/index.js', 'node_modules/bcrypt-pbkdf/index.js', 'node_modules/safer-buffer/safer.js',
    'node_modules/tweetnacl/nacl-fast.js']) {
    assert.ok(packaged.includes('/' + file), 'Missing remote workflow dependency: ' + file);
  }
}

// Bind structural checks to these local bytes. A receipt is never a publisher signature.
function bundleDigest(directory) {
  assert.ok(fs.lstatSync(directory).isDirectory(), 'Expected an ordinary bundle directory');
  const files = [];
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(directory, file);
    if (entry.isDirectory()) continue;
    if (entry.isSymbolicLink()) {
      const link = fs.readlinkSync(file);
      assert.ok(!path.isAbsolute(link) && fs.realpathSync(file).startsWith(fs.realpathSync(directory) + path.sep),
        'A bundle link escapes staging');
      files.push([relative, 'link', link]);
    } else {
      const stat = fs.lstatSync(file);
      assert.ok(stat.isFile() && stat.nlink === 1, 'Expected ordinary unlinked file: ' + relative);
      files.push([relative, stat.mode & 0o777, digest(file)]);
    }
  }
  return sha256(JSON.stringify(files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
}

async function verifyStage() {
  assert.equal(process.platform, 'darwin');
  const bundleSha256 = bundleDigest(appPath);
  const { plist, resources, archive, packaged, executable } = await verifyMacResources(appPath);
  assert.equal(plist.NSLocalNetworkUsageDescription, config.mac.extendInfo.NSLocalNetworkUsageDescription);
  for (const key of removedKeys) assert.ok(!(key in plist), 'Unexpected usage description or transport override: ' + key);
  assert.equal(digest(executable), '418f1913cc316b1f678c8c138a4a389ef9bfbed8401fb8731e1ae40341e84937',
    'The launcher differs from the pinned MAS arm64 archive');
  const framework = path.join(appPath, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  assert.equal(digest(framework), '25d8561161db7935f2d8a4b21555a20cce51870caaba7dd0aee88c2897bb758c',
    'The Electron framework differs from the pinned MAS build with the reviewed fuses');
  for (const name of ['Contents/Resources/app.asar.unpacked', 'Contents/embedded.provisionprofile',
    'Contents/_CodeSignature']) {
    assert.equal(fs.lstatSync(path.join(appPath, name), { throwIfNoEntry: false }), undefined, 'Unexpected ' + name);
  }
  const ffmpeg = path.join(path.dirname(framework), 'Libraries/libffmpeg.dylib');
  const ffmpegSha256 = digest(ffmpeg);
  assert.equal(ffmpegSha256, '8a9495e2fa2010ab0146a76182aec476078a0a639ae04e3310f8eba33b91aa17',
    'The library differs from the pinned MAS FFmpeg build');
  const extras = fs.readdirSync(resources).filter(file => !file.endsWith('.lproj')).sort();
  assert.deepEqual(extras, ['LICENSE.electron.txt', 'LICENSES.chromium.html', 'PrivacyInfo.xcprivacy', 'app.asar', 'icon.icns'],
    'Unexpected MAS resources or desktop update configuration');
  assert.equal(fs.readdirSync(path.join(appPath, 'Contents/Library/LoginItems')).length, 0);
  verifyStoreFiles(packaged);
  for (const entry of packaged) {
    const info = asar.statFile(archive, entry.slice(1));
    if (info.files) continue;
    assert.ok(!info.unpacked && !info.link, 'Unexpected external ASAR file: ' + entry);
    const bytes = asar.extractFile(archive, entry.slice(1));
    assert.equal(info.integrity?.hash, sha256(bytes), 'ASAR content mismatch: ' + entry);
    if (/^\/node_modules\/(ssh2|asn1|bcrypt-pbkdf|safer-buffer|tweetnacl)\/.*\.js$/.test(entry)) {
      assert.ok(bytes.equals(fs.readFileSync(path.join(root, entry.slice(1)))), 'Packaged SSH source differs: ' + entry);
    }
  }
  const manifest = path.join(resources, 'PrivacyInfo.xcprivacy');
  assert.equal(digest(manifest), digest(path.join(root, 'scripts/mas/PrivacyInfo.xcprivacy')));
  assert.equal(plistAt(manifest).NSPrivacyTracking, false);
  const parent = path.join(root, config.mas.entitlements), child = path.join(root, config.mas.entitlementsInherit);
  const common = { 'com.apple.security.app-sandbox': true, 'com.apple.security.cs.allow-jit': true };
  assert.deepEqual(plistAt(parent), { ...common, 'com.apple.security.network.client': true,
    'com.apple.security.files.user-selected.read-write': true });
  assert.deepEqual(plistAt(child), { ...common, 'com.apple.security.inherit': true });
  console.log(run(process.execPath, [path.join(__dirname, 'Verify-Notices.cjs'), appPath, '--mas']).trim());
  return {
    status: 'UNSIGNED. Inspection only. No provisioning, effective App Sandbox, runtime acceptance or submission.',
    version: metadata.version, bundleId: plist.CFBundleIdentifier, electron: spec, bundleSha256, asarSha256: digest(archive),
    ffmpegSha256, electronLicenseSha256: digest(path.join(resources, 'LICENSE.electron.txt')),
    chromiumCreditsSha256: digest(path.join(resources, 'LICENSES.chromium.html')),
    nativeNoticesSha256: sha256(asar.extractFile(archive, 'docs/THIRD-PARTY-NOTICES.md')),
    privacyDraftSha256: digest(manifest), entitlementTemplateSha256: [digest(parent), digest(child)]
  };
}

if (require.main === module) verifyStage().then(result => {
  assert.deepEqual(result, JSON.parse(fs.readFileSync(receipt, 'utf8')), 'Bundle changed since staging');
  console.log(JSON.stringify(result, null, 2));
}).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { appPath, output, spec, verifyStage, receipt, removedKeys, verifyStoreFiles, bundleDigest };
