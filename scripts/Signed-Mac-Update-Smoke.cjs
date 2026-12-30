'use strict';
// Run after signed package verification in a checkout containing v1.4.6.
// Only GitHub responses, approval and the Finder handoff are simulated.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const metadata = require('../package.json');

const root = path.resolve(__dirname, '..');
const from = '1.4.6';
const commit = 'c27d727c81248d9c7022a79a9c929bac8a7578a8';
const repository = 'https://github.com/zeidlern/NerdSSHell/releases';
const latest = 'https://api.github.com/repos/zeidlern/NerdSSHell/releases/latest';

function loadUpdater(directory) {
  for (const [name, expected] of Object.entries({
    'release-updater.cjs': '351291614a39fc7c4815ac00d105178ddff9073cd05e1b5703281c01d233357c',
    'mac-preview-updater.cjs': '848ead651846fd0f71e3857672087cabcbaa8eb069227f6fc8005e8e1ca3fd23'
  })) {
    let bytes;
    try {
      bytes = execFileSync('/usr/bin/git', ['--no-replace-objects', 'cat-file', 'blob', `${commit}:src/${name}`],
        { cwd: root, timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    } catch {
      // CI uses shallow clones. Only byte-identical source can stand in for
      // the tagged blobs. The digest below is mandatory on both paths.
      bytes = fs.readFileSync(path.join(root, 'src', name));
    }
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `Unexpected v${from} ${name}`);
    fs.writeFileSync(path.join(directory, name), bytes, { flag: 'wx', mode: 0o600 });
  }
  return { ...require(path.join(directory, 'release-updater.cjs')), ...require(path.join(directory, 'mac-preview-updater.cjs')) };
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function exercise(file, version, directory) {
  const { MacPreviewUpdater, publishedRelease, downloadMacImage } = loadUpdater(directory);
  const stage = path.join(directory, 'downloads');
  fs.mkdirSync(stage, { mode: 0o700 });
  process.env.TMPDIR = stage;
  assert.equal(os.tmpdir(), stage);
  const name = `NerdSSHell-${version}-arm64-Preview.dmg`;
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size > 1 && stat.size <= 512 * 1024 * 1024, 'Expected a regular Mac release image');
  const digest = await sha256(file);
  const asset = { id: 2, name, state: 'uploaded', size: stat.size, digest: `sha256:${digest}`,
    browser_download_url: `${repository}/download/v${version}/${name}` };
  const data = { id: 1, tag_name: `v${version}`, html_url: `${repository}/tag/v${version}`, draft: false,
    prerelease: false, published_at: '2026-12-29T00:00:00Z', assets: [asset] };
  const select = assets => publishedRelease({ ...data, assets }, from, 'darwin');
  const release = select([asset]);
  assert.equal(release?.name, name, 'The target must be a newer stable release recognized by v1.4.6');
  for (const other of [name.replace('-Preview', ''), name.replace('arm64', 'x64'), name.replace('-Preview', '-Signed')]) {
    const renamed = { ...asset, id: 3, name: other, browser_download_url: asset.browser_download_url.replace(name, other) };
    assert.equal(select([renamed]), null);
    assert.deepEqual(select([renamed, asset]), release);
    assert.throws(() => select([{ ...asset, browser_download_url: renamed.browser_download_url }]), /identity/);
  }
  assert.throws(() => select([asset, { ...asset, id: 3 }]), /ambiguous/);

  const headers = { 'content-length': String(stat.size) };
  async function* corrupted() {
    let first = true;
    for await (const chunk of fs.createReadStream(file)) {
      if (first) chunk[0] ^= 1;
      first = false;
      yield chunk;
    }
  }
  await assert.rejects(downloadMacImage(async () => new Response(corrupted(), { headers }), release, from),
    /did not match its published checksum/);
  assert.deepEqual(fs.readdirSync(stage), [], 'Corrupt download was retained');

  const requests = [], offers = [], opened = [], notices = [];
  const redirect = 'https://release-assets.githubusercontent.com/fixture';
  const updater = new MacPreviewUpdater({
    currentVersion: from,
    fetch: async (url, options) => {
      requests.push(url);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'manual');
      if (url === latest) return Response.json(data);
      if (url === asset.browser_download_url) return Response.redirect(redirect, 302);
      assert.equal(url, redirect);
      return new Response(fs.createReadStream(file), { headers });
    },
    notice: text => notices.push(text),
    offer: candidate => { offers.push(candidate); return offers.length === 2; },
    openImage: image => { opened.push(image); return ''; }
  });
  // Decline once, then approve the same staged image on a manual check.
  await updater.check();
  assert.deepEqual(requests, [latest, asset.browser_download_url, redirect]);
  assert.deepEqual(offers, [release], 'Expected an offer after native quarantine and hdiutil verification');
  assert.deepEqual(opened, []);
  const image = updater.deferred.image.imagePath;
  assert.equal(path.dirname(path.dirname(image)), stage);
  assert.equal(path.basename(image), name);
  assert.equal(fs.lstatSync(image).mode & 0o077, 0);
  const quarantine = execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', image], { encoding: 'utf8', timeout: 10_000 });
  assert.match(quarantine.trim(), /^0081;[a-f0-9]+;NerdSSHell;$/);
  await updater.check({ manual: true });
  assert.deepEqual(requests, [latest, asset.browser_download_url, redirect, latest]);
  assert.deepEqual(offers, [release, release]);
  assert.deepEqual(opened, [image]);
  assert.equal(updater.openedVersion, version);
  assert.equal(notices.some(text => /could not finish/.test(text)), false);
  assert.equal(await sha256(image), digest);
  return { from, commit, version, name, size: stat.size, sha256: digest, transport: 'synthetic',
    rejected: ['incompatible names', 'mismatched URL', 'duplicate asset', 'corrupt stream'],
    quarantine: true, hdiutil: true, declinedThenApproved: true, opener: 'stub' };
}

async function checkCompatibility(file, version) {
  assert.equal(process.platform, 'darwin');
  const previous = process.env.TMPDIR;
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-mac-compat-'));
  try {
    return await exercise(file, version, directory);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function main(args) {
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert.ok(args.length <= 1, 'Usage: node scripts/Signed-Mac-Update-Smoke.cjs [signed-image.dmg]');
  const base = `NerdSSHell-${metadata.version}-arm64`;
  const file = args.length ? path.resolve(args[0]) : path.join(root, metadata.build.directories.output, base + '.dmg');
  assert.ok([base + '.dmg', base + '-Preview.dmg'].includes(path.basename(file)), 'Expected the current version of the Mac DMG');
  assert.ok(fs.lstatSync(file).isFile(), 'Expected a regular disk image');
  require('./Verify-Mac.cjs').verifyMacImage(file, {
    signed: true, identity: process.env.NERDSSHELL_MAC_SIGNING_IDENTITY
  });
  const receipt = await checkCompatibility(file, metadata.version);
  console.log(JSON.stringify({ ...receipt, developerIdImage: true }, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { checkCompatibility };
