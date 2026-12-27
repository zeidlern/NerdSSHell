'use strict';
// Main-process published-release updater. No feed/URL/command comes from IPC.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const API_URL = 'https://api.github.com/repos/zeidlern/NerdSSHell/releases/latest';
const REPOSITORY = 'https://github.com/zeidlern/NerdSSHell';
const MAX_METADATA = 1024 * 1024;
const MAX_INSTALLER = 512 * 1024 * 1024;
const MAX_MAC_IMAGE = 512 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
function version(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(value)) throw new Error('Invalid published version.');
  const parts = value.split('.').map(Number);
  if (parts.some(part => part > 65535)) throw new Error('Unsupported published version.');
  return parts;
}
function newer(candidate, current) {
  const a = version(candidate), b = version(current);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}
function assetFor(target, platform) {
  const windows = platform === 'win32';
  if (!windows && platform !== 'darwin') throw new Error('Unsupported update platform.');
  const name = `NerdSSHell-${target}-${windows ? 'x64-Setup.exe' : 'arm64-Preview.dmg'}`;
  return { name, url: `${REPOSITORY}/releases/download/v${target}/${name}`, sizeLimit: windows ? MAX_INSTALLER : MAX_MAC_IMAGE };
}
function validSize(size, limit) { return Number.isSafeInteger(size) && size >= 2 && size <= limit; }
function publishedRelease(data, current, platform = 'win32') {
  version(current);
  if (!data || typeof data !== 'object' || data.draft !== false || data.prerelease !== false || !Number.isSafeInteger(data.id) || data.id < 1 || typeof data.tag_name !== 'string' || !data.tag_name.startsWith('v') || typeof data.published_at !== 'string' || !Number.isFinite(Date.parse(data.published_at))) throw new Error('Invalid published release.');
  const target = data.tag_name.slice(1); version(target);
  if (data.html_url !== REPOSITORY + '/releases/tag/v' + target) throw new Error('Release is outside the official repository.');
  if (!newer(target, current)) return null;
  const { name, url, sizeLimit } = assetFor(target, platform);
  if (!Array.isArray(data.assets) || data.assets.length > 256) throw new Error('Invalid release assets.');
  const assets = data.assets.filter(asset => asset?.name === name);
  if (platform === 'darwin' && assets.length === 0) return null;
  if (assets.length !== 1) throw new Error(platform === 'darwin' ? 'Published Mac disk image is ambiguous.' : 'Published Windows installer is unavailable.');
  const asset = assets[0];
  if (!Number.isSafeInteger(asset.id) || asset.id < 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url || !validSize(asset.size, sizeLimit) || typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error(platform === 'darwin' ? 'Invalid published disk image identity.' : 'Invalid published installer identity.');
  return Object.freeze({ version: target, releaseId: data.id, assetId: asset.id, name, url, size: asset.size, sha256: asset.digest.slice(7), releaseUrl: data.html_url });
}
function deadline(signal, timeout) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  return { signal: controller.signal, dispose() { clearTimeout(timer); signal?.removeEventListener('abort', abort); } };
}
function assertActive(signal) { if (signal?.aborted) throw new Error('Update cancelled.'); }
function downloadRedirect(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.hostname !== 'release-assets.githubusercontent.com') throw new Error('Unexpected update download redirect.');
  return url.href;
}
async function publicResponse(fetch, initial, { signal, download = false, currentVersion }) {
  let url = initial;
  for (let count = 0; count <= 3; count++) {
    assertActive(signal);
    const response = await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal,
      headers: { Accept: download ? 'application/octet-stream' : 'application/vnd.github+json', 'User-Agent': 'NerdSSHell/' + currentVersion, 'X-GitHub-Api-Version': '2022-11-28' } });
    assertActive(signal);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if (!download || count === 3) throw new Error('Unexpected update redirect.');
      const location = response.headers.get('location');
      if (!location) throw new Error('Missing update download location.');
      url = downloadRedirect(location); continue;
    }
    if (response.status !== 200 || !response.body?.getReader) { await response.body?.cancel(); throw new Error('Published update is unavailable.'); }
    // Electron net.fetch does not reliably expose Response.url; redirect targets
    // are validated before every request instead of trusting that field.
    return response;
  }
  throw new Error('Too many update redirects.');
}
async function readMetadata(fetch, currentVersion, signal, platform = 'win32') {
  version(currentVersion);
  const guard = deadline(signal, CHECK_TIMEOUT_MS);
  let reader;
  try {
    const response = await publicResponse(fetch, API_URL, { signal: guard.signal, currentVersion });
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_METADATA)) { await response.body.cancel(); throw new Error('Update metadata exceeds its limit.'); }
    reader = response.body.getReader(); let bytes = 0; const chunks = [];
    while (true) { assertActive(guard.signal); const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > MAX_METADATA) throw new Error('Update metadata exceeds its limit.'); chunks.push(Buffer.from(next.value)); }
    assertActive(guard.signal);
    return publishedRelease(JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')), currentVersion, platform);
  } finally { try { await reader?.cancel(); } catch {} guard.dispose(); }
}
function ownedStage(directory) {
  const temp = fs.realpathSync.native(os.tmpdir()), actual = fs.realpathSync.native(directory), stat = fs.lstatSync(directory, { bigint: true });
  const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!stat.isDirectory() || stat.isSymbolicLink() || !same(path.dirname(actual), temp) || !/^nerdsshell-update-[A-Za-z0-9_-]+$/.test(path.basename(actual))) throw new Error('Invalid owned update directory.');
  return { actual, dev: stat.dev, ino: stat.ino };
}
function assertOwnedStage(owner) {
  const current = ownedStage(owner.actual);
  if (current.dev !== owner.dev || current.ino !== owner.ino || current.actual !== owner.actual) throw new Error('Update directory identity changed.');
}
function assertOwnedFile(stat, owner) {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.dev !== owner.file.dev || stat.ino !== owner.file.ino) throw new Error('Update file identity changed.');
}
function currentFile(owner, size) {
  assertOwnedStage(owner);
  const stat = fs.lstatSync(owner.file.path, { bigint: true });
  assertOwnedFile(stat, owner);
  if (stat.size !== BigInt(size)) throw new Error('Update file size changed.');
  return stat;
}
function assertSameFile(before, after, owner) {
  assertOwnedFile(after, owner);
  if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw new Error('Update file changed after download.');
}
function cleanStage(owner) {
  try {
    assertOwnedStage(owner);
    if (owner.file) {
      try {
        assertOwnedFile(fs.lstatSync(owner.file.path, { bigint: true }), owner);
        fs.unlinkSync(owner.file.path);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    try { fs.rmdirSync(owner.actual); } catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function macImage(owner, recorded, size, sha256) {
  const imagePath = owner.file.path;
  const assertCurrent = () => assertSameFile(recorded, currentFile(owner, size), owner);
  async function verify(signal) {
    assertActive(signal);
    assertCurrent();
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    const file = await fs.promises.open(imagePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      // Recheck both the open descriptor and its pathname before reading. A
      // new file or a relocated stage must never inherit verified status.
      assertSameFile(recorded, await file.stat({ bigint: true }), owner);
      assertCurrent();
      const hash = createHash('sha256'), buffer = Buffer.alloc(256 * 1024);
      for (let offset = 0; offset < size;) {
        assertActive(signal);
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (bytesRead === 0) throw new Error('Downloaded update disk image was truncated.');
        hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
      }
      assertSameFile(recorded, await file.stat({ bigint: true }), owner);
      if (hash.digest('hex') !== sha256) throw new Error('Downloaded update did not match its published checksum.');
    } finally { await file.close(); }
    assertActive(signal);
    assertCurrent();
  }
  return Object.freeze({ imagePath, verify, assertCurrent, cleanup: () => cleanStage(owner) });
}
async function downloadUpdate(fetch, release, currentVersion, signal, platform, prepareImage) {
  const { version: targetVersion, url, size, sha256 } = release;
  version(currentVersion); version(targetVersion);
  const expected = assetFor(targetVersion, platform), windows = platform === 'win32';
  if (url !== expected.url || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !validSize(size, expected.sizeLimit) || !newer(targetVersion, currentVersion)) throw new Error('Invalid update download.');
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-update-' + process.pid + '-'));
  const owner = ownedStage(directory), filename = path.join(owner.actual, expected.name);
  const guard = deadline(signal, DOWNLOAD_TIMEOUT_MS); let file, reader, success = false;
  try {
    file = await fs.promises.open(filename, 'wx', 0o600);
    const initialFile = await file.stat({ bigint: true }); owner.file = { path: filename, dev: initialFile.dev, ino: initialFile.ino };
    const response = await publicResponse(fetch, url, { signal: guard.signal, download: true, currentVersion });
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== size)) { await response.body.cancel(); throw new Error('Update download size differs.'); }
    reader = response.body.getReader(); let total = 0; const hash = createHash('sha256'); let first = Buffer.alloc(0);
    while (true) {
      assertActive(guard.signal); const next = await reader.read(); if (next.done) break;
      const chunk = Buffer.from(next.value); total += chunk.length;
      if (total > size) throw new Error('Update download exceeds its declared size.');
      if (windows && first.length < 2) first = Buffer.concat([first, chunk.subarray(0, 2 - first.length)]);
      hash.update(chunk);
      for (let offset = 0; offset < chunk.length;) { const written = await file.write(chunk, offset, chunk.length - offset); if (!written.bytesWritten) throw new Error('Update file could not be written.'); offset += written.bytesWritten; }
    }
    assertActive(guard.signal);
    if (total !== size || hash.digest('hex') !== sha256 || (windows && first.toString('ascii') !== 'MZ')) throw new Error('Downloaded update did not match its published checksum.');
    await file.sync(); await file.close(); file = null;
    let stat = currentFile(owner, size);
    if (prepareImage) {
      assertActive(guard.signal);
      await prepareImage(filename, guard.signal);
      stat = currentFile(owner, size);
    }
    const ready = windows
      ? Object.freeze({ stageDirectory: owner.actual, installerPath: filename, sha256, size, targetVersion, cleanup: () => cleanStage(owner) })
      : macImage(owner, stat, size, sha256);
    if (!windows) await ready.verify(guard.signal);
    success = true;
    return ready;
  } finally { try { await reader?.cancel(); } catch {} try { await file?.close(); } catch {} guard.dispose(); if (!success) cleanStage(owner); }
}
async function downloadInstaller(fetch, release, currentVersion, signal) { return downloadUpdate(fetch, release, currentVersion, signal, 'win32'); }
async function downloadMacImage(fetch, release, currentVersion, signal, { prepareImage } = {}) {
  return downloadUpdate(fetch, release, currentVersion, signal, 'darwin', prepareImage);
}
function eligibleStartup({ packaged, platform, arch, executablePath, debugging, currentVersion }) {
  try { version(currentVersion); } catch { return false; }
  return packaged === true && platform === 'win32' && arch === 'x64' && !debugging && typeof executablePath === 'string' && path.win32.basename(executablePath).toLowerCase() === 'nerdsshell.exe';
}
class StartupUpdater {
  constructor({ fetch, currentVersion, offer, notice, requestQuit, armUpdate, executablePath, userDataDirectory, quietCheckFailure = false }) {
    this.options = { fetch, currentVersion, offer, notice, requestQuit, armUpdate, executablePath, userDataDirectory, quietCheckFailure };
    this.controller = new AbortController(); this.started = false; this.ready = null; this.handoff = null; this.committed = false;
  }
  start() {
    if (this.started) return this.task;
    this.started = true;
    this.task = this.run(); return this.task;
  }
  async run() {
    const options = this.options, signal = this.controller.signal;
    let approved = false;
    try {
      const release = await readMetadata(options.fetch, options.currentVersion, signal);
      if (!release || signal.aborted || await options.offer(release, signal) !== true || signal.aborted) return;
      approved = true;
      options.notice('Downloading NerdSSHell ' + release.version + '. The app will restart after verification and any work confirmations.');
      const ready = await downloadInstaller(options.fetch, release, options.currentVersion, signal);
      if (signal.aborted) { ready.cleanup(); return; }
      this.ready = ready;
      options.requestQuit();
    } catch {
      if (!signal.aborted && (approved || !options.quietCheckFailure)) options.notice('The update check or download could not finish. NerdSSHell can keep running; it will check again later.');
    }
  }
  quitAttempt() { if (!this.ready && !this.committed) this.controller.abort(); }
  async prepareQuit() {
    if (!this.ready || this.controller.signal.aborted) return null;
    this.handoff = await this.options.armUpdate({ ...this.ready, executablePath: this.options.executablePath, userDataDirectory: this.options.userDataDirectory });
    return this.handoff;
  }
  async release() {
    if (!this.handoff || !this.ready || this.controller.signal.aborted) throw new Error('Update handoff is unavailable.');
    await this.handoff.release(); this.committed = true; this.ready = null;
  }
  async cancel(includeCommitted = false) {
    if (this.committed && !includeCommitted) return;
    this.controller.abort();
    if (this.handoff) { await this.handoff.cancel(); this.handoff = null; }
    if (this.ready) { this.ready.cleanup(); this.ready = null; }
    if (this.task) await this.task;
  }
}
module.exports = { API_URL, MAX_METADATA, MAX_INSTALLER, version, newer, publishedRelease, readMetadata, downloadInstaller, downloadMacImage, eligibleStartup, StartupUpdater, downloadRedirect };
