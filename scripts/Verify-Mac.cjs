'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { FuseV1Options, getCurrentFuseWire } = require('@electron/fuses');
const { APP_ID, PACKAGE_NAME, PRODUCT_NAME } = require('../src/branding.cjs');
const { signingTeam, verifyDeveloperId, verifyTicket } = require('./lib/mac-notary.cjs');
const metadata = require('../package.json');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, metadata.build.directories.output);
const appPath = path.join(outDir, 'mac-arm64', `${PRODUCT_NAME}.app`);
const dmgPath = path.join(outDir, `${PRODUCT_NAME}-${metadata.version}-arm64.dmg`);
const ptyFiles = Object.freeze({
  'node_modules/node-pty/prebuilds/darwin-arm64/pty.node': '154126fa3e72ab0d6ae485979fc0b4a257fecdc77c673a46b7be972b2eca9d43',
  'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper': '4e419a4b22cafb02773d564b1a5247208ca4de7fe2bef2baf1815ad65146937e'
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function run(tool, args, options = {}) {
  return execFileSync(tool, args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

function verifyNativeInputs(directory = root) {
  // The lockfile pins the tarball. Verify its native files before codesign rewrites their signatures.
  for (const [relative, checksum] of Object.entries(ptyFiles)) {
    const file = path.join(directory, relative);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.nlink === 1, `Unexpected native input: ${relative}`);
    assert.equal(sha256(fs.readFileSync(file)), checksum, `Native input differs from reviewed node-pty: ${relative}`);
  }
}

async function verifyMacResources(application) {
  assert.equal(process.platform, 'darwin', 'macOS is required for bundle verification');
  assert.ok(fs.lstatSync(application).isDirectory(), 'Expected a real application bundle');
  const resources = path.join(application, 'Contents', 'Resources');
  const archive = path.join(resources, 'app.asar');
  const plistFile = path.join(application, 'Contents', 'Info.plist');
  const plist = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistFile]));
  assert.equal(plist.CFBundleIdentifier, APP_ID);
  assert.equal(plist.CFBundleDisplayName, PRODUCT_NAME);
  assert.equal(plist.CFBundleExecutable, PRODUCT_NAME);
  assert.equal(plist.CFBundleShortVersionString, metadata.version);
  assert.equal(plist.CFBundleVersion, metadata.version);
  assert.match(plist.NSLocalNetworkUsageDescription || '', /SSH/);
  assert.deepEqual(Object.keys(plist.ElectronAsarIntegrity || {}), ['Resources/app.asar']);
  assert.ok(!fs.existsSync(path.join(resources, 'default_app.asar')), 'Electron demo archive must not ship');
  assert.ok(fs.lstatSync(path.join(resources, 'icon.icns')).isFile(), 'Packaged NerdSSHell icon is missing');
  const integrity = plist.ElectronAsarIntegrity?.['Resources/app.asar'];
  assert.equal(integrity?.algorithm, 'SHA256', 'macOS ASAR integrity entry is missing');
  assert.equal(integrity.hash, sha256(asar.getRawHeader(archive).headerString), 'macOS ASAR integrity hash differs');

  const executable = path.join(application, 'Contents', 'MacOS', PRODUCT_NAME);
  const fuses = await getCurrentFuseWire(executable);
  assert.equal(fuses.version, '1');
  for (const option of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable,
    FuseV1Options.EnableNodeCliInspectArguments, FuseV1Options.GrantFileProtocolExtraPrivileges]) {
    assert.equal(fuses[option], 48, `Fuse ${FuseV1Options[option]} must be disabled`);
  }
  for (const option of [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseV1Options.OnlyLoadAppFromAsar]) {
    assert.equal(fuses[option], 49, `Fuse ${FuseV1Options[option]} must be enabled`);
  }

  const packagedMetadata = JSON.parse(asar.extractFile(archive, 'package.json'));
  assert.equal(packagedMetadata.name, PACKAGE_NAME);
  assert.equal(packagedMetadata.version, metadata.version);
  assert.deepEqual(packagedMetadata.electronRuntime, metadata.electronRuntime);
  const packagedPty = JSON.parse(asar.extractFile(archive, 'node_modules/node-pty/package.json'));
  assert.equal(packagedPty.version, metadata.dependencies['node-pty']);
  for (const file of ['LICENSE', 'docs/THIRD-PARTY-NOTICES.md', 'src/main.cjs',
    'src/preload.cjs', 'src/runtime-identity.cjs', 'src/local-remote.cjs', 'ui/index.html']) {
    assert.equal(asar.statFile(archive, file).unpacked, undefined, `${file} must remain inside app.asar`);
    assert.ok(asar.extractFile(archive, file).equals(fs.readFileSync(path.join(root, file))), `Packaged source differs: ${file}`);
  }

  const packaged = asar.listPackage(archive);
  assert.ok(!packaged.some(file => /node-pty\/prebuilds\/(?!darwin-arm64\/)[^/]+\//.test(file.replaceAll('\\', '/'))),
    'Unexpected foreign native prebuild in Mac package');
  for (const entry of packaged.filter(file => /^\/(src|ui)\//.test(file))) {
    const file = entry.slice(1);
    const info = asar.statFile(archive, file);
    if (info.files) continue;
    assert.ok(!info.unpacked && !info.link, `Packaged source must remain inside app.asar: ${file}`);
    assert.ok(asar.extractFile(archive, file).equals(fs.readFileSync(path.join(root, file))), `Packaged source differs: ${file}`);
  }
  assert.ok(!packaged.some(file => /\.(exe|dll|nsh|ps1|cs)$/i.test(file)), 'Unexpected Windows code in the macOS package');
  assert.equal(run('/usr/bin/lipo', ['-archs', executable]).trim(), 'arm64');
  return { plist, resources, archive, packaged, executable };
}

async function verifyMacApplication(application, { signed = false, identity, requireTicket = true } = {}) {
  const { resources, archive } = await verifyMacResources(application);
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const files = fs.readdirSync(unpacked, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => path.relative(unpacked, path.join(entry.parentPath, entry.name)));
  assert.deepEqual(files.sort(), Object.keys(ptyFiles).sort(), 'Unexpected resource outside validated ASAR');
  for (const relative of files) {
    const file = path.join(unpacked, relative);
    assert.ok(fs.lstatSync(file).isFile(), `Unpacked native file must be ordinary: ${relative}`);
    assert.equal(asar.statFile(archive, relative).unpacked, true, `Native file must be marked unpacked: ${relative}`);
    if (path.basename(relative) === 'spawn-helper') fs.accessSync(file, fs.constants.X_OK);
    assert.equal(run('/usr/bin/lipo', ['-archs', file]).trim(), 'arm64');
    run('/usr/bin/codesign', ['--verify', '--strict', file]);
    if (signed) verifyDeveloperId(file, identity);
  }
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', application]);
  if (signed) {
    const cdHash = verifyDeveloperId(application, identity);
    const frameworks = path.join(application, 'Contents', 'Frameworks');
    for (const entry of fs.readdirSync(frameworks, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      if (file.endsWith('.dylib') || (fs.statSync(file).mode & 0o111)) verifyDeveloperId(file, identity);
    }
    if (requireTicket) verifyTicket(application);
    return cdHash;
  }
}

function verifyMacImage(image, { signed = false, identity } = {}) {
  run('/usr/bin/hdiutil', ['verify', image]);
  if (signed) {
    verifyDeveloperId(image, identity);
    verifyTicket(image);
  }
}

async function verifyMountedImage(image, options = {}) {
  const mounted = fs.mkdtempSync(path.join(os.tmpdir(), 'nerdsshell-image-'));
  try {
    run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mounted, image]);
    try {
      const mountedApp = path.join(mounted, `${PRODUCT_NAME}.app`);
      await verifyMacApplication(mountedApp, options);
      const files = [`Contents/MacOS/${PRODUCT_NAME}`, 'Contents/Resources/app.asar', 'Contents/_CodeSignature/CodeResources'];
      if (options.signed) files.push(...Object.keys(ptyFiles).map(file => 'Contents/Resources/app.asar.unpacked/' + file));
      for (const file of files) {
        assert.equal(sha256(fs.readFileSync(path.join(mountedApp, file))), sha256(fs.readFileSync(path.join(appPath, file))),
          `Disk image app differs from the verified build: ${file}`);
      }
      assert.equal(fs.readlinkSync(path.join(mounted, 'Applications')), '/Applications');
    } finally {
      run('/usr/bin/hdiutil', ['detach', mounted]);
    }
  } finally {
    // Never recursively remove a path that could still be a mounted disk image.
    fs.rmdirSync(mounted);
  }
}

async function verifyPackage(args) {
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--signed'), 'Use only --signed for Developer ID verification');
  const options = { signed: args[0] === '--signed', identity: process.env.NERDSSHELL_MAC_SIGNING_IDENTITY };
  if (options.signed) signingTeam(options.identity);
  await verifyMacApplication(appPath, options);
  verifyMacImage(dmgPath, options);
  await verifyMountedImage(dmgPath, options);
  console.log('Apple Silicon bundle, Electron fuses, ASAR integrity, native signatures and disk image passed.');
}

if (require.main === module) verifyPackage(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { outDir, appPath, dmgPath, ptyFiles, sha256, run, verifyNativeInputs, verifyMacResources, verifyMacApplication, verifyMacImage, verifyMountedImage };
