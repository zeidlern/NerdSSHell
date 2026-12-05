'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Arch, Platform, build } = require('electron-builder');
const { signAsync } = require('@electron/osx-sign');
const { PRODUCT_NAME } = require('../src/branding.cjs');
const { verifiedArchive } = require('./lib/electron-sdk.cjs');
const { outDir, appPath, dmgPath, ptyFiles, run, verifyNativeInputs, verifyMacApplication, verifyMacImage } = require('./Verify-Mac.cjs');
const root = path.resolve(__dirname, '..');

function makeIcon(stage) {
  // ICNS stores each PNG with an eight-byte type and length header.
  const layers = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };
  const header = (type, length) => {
    const bytes = Buffer.alloc(8);
    bytes.write(type, 0, 'ascii');
    bytes.writeUInt32BE(length + bytes.length, 4);
    return bytes;
  };
  const chunks = Object.entries(layers).flatMap(([type, size]) => {
    const png = fs.readFileSync(path.join(root, 'ui/branding', `app-dark-${size}.png`));
    return [header(type, png.length), png];
  });
  const icon = path.join(stage, 'NerdSSHell.icns');
  fs.writeFileSync(icon, Buffer.concat([header('icns', chunks.reduce((sum, chunk) => sum + chunk.length, 0)), ...chunks]));
  assert.equal(run('/usr/bin/sips', ['-g', 'format', icon]).trim().split('\n').at(-1).trim(), 'format: icns');
  return icon;
}

async function signApplication(signed, identity) {
  const binaries = Object.keys(ptyFiles).map(file => path.join(appPath, 'Contents/Resources/app.asar.unpacked', file));
  await signAsync({
    app: appPath, platform: 'darwin', identity, identityValidation: false,
    preAutoEntitlements: false, preEmbedProvisioningProfile: false,
    binaries,
    optionsForFile: file => ({
      entitlements: file.endsWith('.app') ? ['com.apple.security.cs.allow-jit'] : [],
      hardenedRuntime: signed,
      timestamp: signed ? undefined : 'none'
    })
  });
}

function makeImage(signed, identity, notaryProfile) {
  const stage = fs.mkdtempSync(path.join(outDir, '.mac-image-'));
  try {
    const contents = path.join(stage, 'contents');
    fs.mkdirSync(contents);
    run('/usr/bin/ditto', [appPath, path.join(contents, path.basename(appPath))]);
    fs.symlinkSync('/Applications', path.join(contents, 'Applications'));
    const image = path.join(stage, path.basename(dmgPath));
    run('/usr/bin/hdiutil', ['create', '-volname', PRODUCT_NAME, '-srcfolder', contents,
      '-fs', 'HFS+', '-format', 'UDZO', image], { timeout: 180_000 });
    if (signed) {
      run('/usr/bin/codesign', ['--sign', identity, '--timestamp', image]);
      run('/usr/bin/xcrun', ['notarytool', 'submit', image, '--keychain-profile', notaryProfile, '--wait'],
        { timeout: 30 * 60_000, stdio: 'inherit' });
      run('/usr/bin/xcrun', ['stapler', 'staple', image]);
    }
    verifyMacImage(image, { signed });
    fs.renameSync(image, dmgPath);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function main(args) {
  assert.equal(process.platform, 'darwin', 'Build the Mac package on macOS');
  assert.equal(process.arch, 'arm64', 'Use native arm64 Node on Apple Silicon');
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--signed'), 'Use only --signed for Developer ID distribution');
  const signed = args[0] === '--signed';
  const identity = signed ? process.env.NERDSSHELL_MAC_SIGNING_IDENTITY : '-';
  const notaryProfile = process.env.NERDSSHELL_MAC_NOTARY_PROFILE;
  if (signed) {
    assert.match(identity || '', /^Developer ID Application: [^\r\n]+ \([A-Z0-9]{10}\)$/,
      'Set NERDSSHELL_MAC_SIGNING_IDENTITY to the full Developer ID Application certificate name');
    assert.ok(notaryProfile, 'Set NERDSSHELL_MAC_NOTARY_PROFILE to a stored notarytool keychain profile');
  }
  verifyNativeInputs();
  const electronDist = await verifiedArchive();
  fs.mkdirSync(outDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(outDir, '.mac-build-'));
  try {
    await build({
      projectDir: root,
      targets: Platform.MAC.createTarget(['dir'], Arch.arm64),
      publish: 'never',
      config: { extends: './scripts/electron-builder-mac.cjs', electronDist, mac: { icon: makeIcon(stage) } }
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  await signApplication(signed, identity);
  await verifyMacApplication(appPath, { signed });
  makeImage(signed, identity, notaryProfile);
  console.log(`Built ${appPath}\nBuilt ${dmgPath}`);
}

main(process.argv.slice(2)).catch(error => {
  fs.writeSync(process.stderr.fd, `${error.message}\n`);
  process.exit(1);
});
