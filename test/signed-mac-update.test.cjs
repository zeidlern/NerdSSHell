'use strict';
// Native fixture only. Requires a local checkout with the v1.4.6 commit.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { checkCompatibility } = require('../scripts/Signed-Mac-Update-Smoke.cjs');
const { version } = require('../package.json');

test('v1.4.6 stages an isolated real DMG, while the signed release command refuses it unsigned',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' }, async t => {
    const previous = process.env.TMPDIR;
    const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-update-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'contents');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'synthetic.txt'), 'Local fixture only.');
    const image = path.join(directory, `NerdSSHell-${version}-arm64.dmg`);
    execFileSync('/usr/bin/hdiutil', ['create', '-srcfolder', source, '-fs', 'HFS+', '-format', 'UDZO', image],
      { timeout: 60_000 });
    const bytes = fs.readFileSync(image);
    const result = await checkCompatibility(image, '1.4.7');
    assert.equal(result.name, 'NerdSSHell-1.4.7-arm64-Preview.dmg');
    assert.equal(result.size, bytes.length);
    assert.deepEqual(fs.readFileSync(image), bytes);
    assert.equal(process.env.TMPDIR, previous);
    const cli = spawnSync(process.execPath, [require.resolve('../scripts/Signed-Mac-Update-Smoke.cjs'), image],
      { encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, NERDSSHELL_MAC_SIGNING_IDENTITY: 'Developer ID Application: Fixture (ABC123DEF4)' } });
    assert.ifError(cli.error);
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /not signed/);
    assert.equal(cli.stdout, '');
  });

test('a valid SHA-256 for non-DMG bytes cannot pass native image verification',
  { skip: process.platform !== 'darwin' }, async t => {
    const previous = process.env.TMPDIR;
    const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-invalid-image-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'fixture.dmg');
    fs.writeFileSync(file, 'Not a disk image.');
    await assert.rejects(checkCompatibility(file, '1.4.7'), /Expected an offer after native quarantine and hdiutil verification/);
    assert.equal(process.env.TMPDIR, previous);
    assert.equal(fs.readFileSync(file, 'utf8'), 'Not a disk image.');
  });
