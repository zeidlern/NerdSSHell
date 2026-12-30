'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Arch, Platform, build } = require('electron-builder');
const { signAsync } = require('@electron/osx-sign');
const { PRODUCT_NAME } = require('../src/branding.cjs');
const { verifiedArchive } = require('./lib/electron-sdk.cjs');
const { outDir, appPath, dmgPath, ptyFiles, run, verifyNativeInputs, verifyMacApplication, verifyMacImage, verifyMountedImage } = require('./Verify-Mac.cjs');
const { signingFilter, signingTeam, verifyDeveloperId, verifyTicket, notarize } = require('./lib/mac-notary.cjs');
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
    // The locked osx-sign normalizes one function to an array but discards array inputs.
    ignore: signed ? signingFilter(appPath) : undefined,
    optionsForFile: file => ({
      entitlements: file.endsWith('.app') ? ['com.apple.security.cs.allow-jit'] : [],
      hardenedRuntime: signed,
      timestamp: signed ? undefined : 'none'
    })
  });
}

function createImage(stage, image) {
  const contents = path.join(stage, 'contents');
  fs.mkdirSync(contents);
  run('/usr/bin/ditto', [appPath, path.join(contents, path.basename(appPath))]);
  fs.symlinkSync('/Applications', path.join(contents, 'Applications'));
  run('/usr/bin/hdiutil', ['create', '-volname', PRODUCT_NAME, '-srcfolder', contents,
    '-fs', 'HFS+', '-format', 'UDZO', image], { timeout: 180_000 });
}

async function makeImage(options, evidence, profile) {
  const stage = fs.mkdtempSync(path.join(outDir, '.mac-image-'));
  try {
    const image = path.join(stage, path.basename(dmgPath));
    if (options.signed) {
      // Keep the exact upload separate from the copy that stapler modifies.
      const upload = path.join(evidence, path.basename(dmgPath));
      const resume = fs.existsSync(upload + '.submission.json');
      if (!resume) {
        assert.ok(!fs.existsSync(upload), 'Inspect the existing disk image before retrying a possibly interrupted upload');
        createImage(stage, upload);
        run('/usr/bin/codesign', ['--sign', options.identity, '--timestamp', upload]);
      }
      const cdHash = verifyDeveloperId(upload, options.identity);
      notarize(upload, cdHash, profile, { resume });
      fs.copyFileSync(upload, image, fs.constants.COPYFILE_EXCL);
      run('/usr/bin/xcrun', ['stapler', 'staple', image]);
    } else {
      createImage(stage, image);
    }
    verifyMacImage(image, options);
    if (options.signed) await verifyMountedImage(image, options);
    if (options.signed) {
      // The staging directory lives beside the deliverable. Link atomically
      // without replacing another process's existing candidate.
      fs.linkSync(image, dmgPath);
    } else {
      fs.renameSync(image, dmgPath);
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function buildApplication({ signed, identity }) {
  const electronDist = await verifiedArchive();
  fs.mkdirSync(outDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(outDir, '.mac-build-'));
  try {
    await build({
      projectDir: root,
      targets: Platform.MAC.createTarget(['dir'], Arch.arm64),
      publish: 'never',
      config: {
        extends: './scripts/electron-builder-mac.cjs', electronDist, mac: { icon: makeIcon(stage) },
        // Exclude the SDK demo before Builder calculates the final ASAR integrity map.
        afterExtract: ({ appOutDir }) => {
          const demo = path.join(appOutDir, 'Electron.app', 'Contents', 'Resources', 'default_app.asar');
          if (fs.existsSync(demo)) fs.renameSync(demo, path.join(stage, 'default_app.asar'));
        }
      }
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  await signApplication(signed, identity);
}

async function main(args) {
  assert.equal(process.platform, 'darwin', 'Build the Mac package on macOS');
  assert.equal(process.arch, 'arm64', 'Use native arm64 Node on Apple Silicon');
  const signed = args[0] === '--signed';
  const resume = signed && args.length === 3 && args[1] === '--resume';
  assert.ok(!args.length || (signed && args.length === 1) || resume, 'Use --signed [--resume <evidence-directory>]');
  const identity = signed ? process.env.NERDSSHELL_MAC_SIGNING_IDENTITY : '-';
  const profile = process.env.NERDSSHELL_MAC_NOTARY_PROFILE;
  const options = { signed, identity };
  if (signed) {
    signingTeam(identity);
    const exists = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    assert.ok(!exists(dmgPath), 'A disk image already exists. Use a clean build directory.');
    assert.ok(resume || !exists(path.dirname(appPath)), 'A Mac bundle directory already exists. Use a clean build directory.');
    assert.ok(profile?.trim() && !/^[\s-]|[\r\n\0]/.test(profile), 'Set NERDSSHELL_MAC_NOTARY_PROFILE to a stored notarytool keychain profile');
  }
  verifyNativeInputs();
  if (!resume) await buildApplication(options);
  const cdHash = await verifyMacApplication(appPath, { ...options, requireTicket: false });
  let evidence;
  if (signed) {
    const prefix = path.join(outDir, '.mac-notary-' + path.basename(dmgPath) + '-');
    evidence = resume ? path.resolve(args[2]) : fs.mkdtempSync(prefix);
    assert.ok(evidence.startsWith(prefix) && /^[a-zA-Z0-9]{6}$/.test(evidence.slice(prefix.length)),
      'Use this version’s original notary evidence directory');
    const stat = fs.lstatSync(evidence);
    assert.ok(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Expected private notary staging');
    console.log('Notarization evidence: ' + path.relative(root, evidence));
    const zip = path.join(evidence, path.basename(appPath) + '.zip');
    if (!resume) run('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--sequesterRsrc', appPath, zip], { timeout: 180_000 });
    notarize(zip, cdHash, profile, { resume });
    run('/usr/bin/xcrun', ['stapler', 'staple', appPath]);
    assert.equal(verifyDeveloperId(appPath, identity), cdHash, 'Signed app changed during notarization');
    verifyTicket(appPath);
  }
  await makeImage(options, evidence, profile);
  if (signed) {
    fs.unlinkSync(path.join(evidence, path.basename(appPath) + '.zip'));
    fs.unlinkSync(path.join(evidence, path.basename(dmgPath)));
  }
  console.log(`Built ${appPath}\nBuilt ${dmgPath}`);
}

main(process.argv.slice(2)).catch(error => {
  fs.writeSync(process.stderr.fd, `${error.message}\n`);
  process.exit(1);
});
