'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Arch, Platform, build } = require('electron-builder');
const { verifiedArchive } = require('./lib/electron-sdk.cjs');
const { run, outDir, sha256 } = require('./Verify-Mac.cjs');
const { appPath, output, spec, verifyStage, receipt, removedKeys } = require('./Verify-MAS.cjs');
const root = path.resolve(__dirname, '..');

function makeStoreIcon(stage) {
  const set = path.join(stage, 'NerdSSHell.iconset');
  fs.mkdirSync(set);
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const size = points * scale;
      const dest = path.join(set, `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`);
      if (size === 1024) {
        const master = path.join(root, 'assets/branding/nerdsshell/production/app-dark-master.png');
        run('/usr/bin/sips', ['-z', '1024', '1024', master, '--out', dest]);
      } else fs.copyFileSync(path.join(root, 'ui/branding', `app-dark-${size}.png`), dest);
    }
  }
  const icon = path.join(stage, 'NerdSSHell.icns');
  run('/usr/bin/iconutil', ['-c', 'icns', '-o', icon, set]);
  return icon;
}

function prepareRuntime({ appOutDir, electronPlatformName }, temporary) {
  assert.equal(electronPlatformName, 'mas');
  assert.equal(appOutDir, path.dirname(appPath));
  const contents = path.join(appOutDir, 'Electron.app/Contents');
  const framework = path.join(contents, 'Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  assert.equal(sha256(fs.readFileSync(framework)), '384c12ab4e34845fc8364ca09ce4ffdfa22628f427d8beb12682140fb92299c8',
    'Unexpected MAS runtime before setting fuses');
  // Custom Electron archives retain the example ASAR. Exclude it before Builder computes integrity.
  fs.renameSync(path.join(contents, 'Resources/default_app.asar'), path.join(temporary, 'default_app.asar'));
  fs.renameSync(path.join(contents, 'Library/LoginItems/Electron Login Helper.app'), path.join(temporary, 'unused.app'));
  for (const key of removedKeys) run('/usr/bin/plutil', ['-remove', key, path.join(contents, 'Info.plist')]);
}

async function stage(args) {
  assert.equal(args.length, 0, 'Unsigned local staging takes no signing or publication options');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.match(spec.checksum || '', /^[a-f0-9]{64}$/, 'Missing pinned MAS archive checksum');
  fs.mkdirSync(outDir, { recursive: true });
  assert.ok(fs.lstatSync(outDir).isDirectory(), 'Use an ordinary dist directory');
  fs.mkdirSync(output, { mode: 0o700 }); // Exclusive. Never replace a prior stage.
  const temporary = fs.mkdtempSync(path.join(output, '.inputs-'));
  try {
    const electronDist = await verifiedArchive(spec);
    await build({
      projectDir: root, targets: Platform.MAC.createTarget(['mas'], Arch.arm64), publish: 'never',
      config: { extends: './scripts/electron-builder-mas.cjs', electronDist, mac: { icon: makeStoreIcon(temporary) },
        afterExtract: context => prepareRuntime(context, temporary) }
    });
    const result = await verifyStage();
    fs.writeFileSync(receipt, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`Unsigned, untrusted staging bundle for inspection only: ${appPath}`);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (require.main === module) stage(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
