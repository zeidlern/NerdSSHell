'use strict';

const { execFile } = require('node:child_process');
const { downloadMacImage, readMetadata } = require('./release-updater.cjs');

function runNative(file, args, signal, timeout) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      signal,
      shell: false,
      timeout,
      maxBuffer: 64 * 1024,
      killSignal: 'SIGKILL'
    }, error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function markDownloadedImage(imagePath, signal) {
  const timestamp = Math.floor(Date.now() / 1000).toString(16);
  return runNative('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${timestamp};NerdSSHell;`, imagePath], signal, 10_000);
}

function verifyDiskImage(imagePath, signal) {
  // The default checksum cache changes the sealed file's ctime.
  return runNative('/usr/bin/hdiutil', ['verify', imagePath, '-nocache'], signal, 60_000);
}

function discard(update) {
  // The owned download can refuse cleanup if its identity has changed.
  try { update?.image.cleanup(); } catch {}
}

function sameRelease(a, b) {
  return a.version === b.version && a.releaseId === b.releaseId && a.assetId === b.assetId &&
    a.size === b.size && a.sha256 === b.sha256;
}

class MacPreviewUpdater {
  constructor({ fetch, currentVersion, offer, notice, openImage }) {
    this.options = { fetch, currentVersion, offer, notice, openImage };
    this.active = null;
    this.deferred = null;
    this.openedVersion = null;
    this.dismissedVersion = null;
  }

  check({ manual = false } = {}) {
    if (this.active) {
      if (manual && !this.active.manual && !this.active.controller.signal.aborted) {
        this.active.manual = true;
        this.options.notice('A macOS update check is already in progress.');
      }
      return this.active.task;
    }
    const flight = { controller: new AbortController(), manual };
    this.active = flight;
    flight.task = Promise.resolve().then(() => this.run(flight)).finally(() => { this.active = null; });
    return flight.task;
  }

  async run(flight) {
    const signal = flight.controller.signal;
    const { fetch, currentVersion, offer, notice, openImage } = this.options;
    let ready = this.deferred;
    this.deferred = null;
    try {
      signal.throwIfAborted();
      if (flight.manual) notice('Checking for NerdSSHell macOS updates…');
      const release = await readMetadata(fetch, currentVersion, signal, 'darwin');
      signal.throwIfAborted();
      if (!release) {
        if (flight.manual) notice('No newer macOS preview is available.');
        return;
      }
      if (release.version === this.openedVersion) {
        if (flight.manual) notice('You already opened the latest macOS preview disk image.');
        return;
      }
      // Not Now suppresses repeat automatic offers, not discovery of a newer release.
      if (!flight.manual && release.version === this.dismissedVersion) {
        if (ready && sameRelease(ready.release, release)) { this.deferred = ready; ready = null; }
        return;
      }
      if (ready && sameRelease(ready.release, release)) {
        await ready.image.verify(signal);
      } else {
        discard(ready);
        ready = null;
        if (flight.manual) notice(`Downloading the NerdSSHell ${release.version} macOS preview…`);
        const image = await downloadMacImage(fetch, release, currentVersion, signal, { prepareImage: markDownloadedImage });
        ready = { release, image };
        signal.throwIfAborted();
        image.assertCurrent();
        signal.throwIfAborted();
        await verifyDiskImage(image.imagePath, signal);
      }

      const { image } = ready;
      signal.throwIfAborted();
      image.assertCurrent();
      signal.throwIfAborted();
      const approved = await offer(release, signal);
      signal.throwIfAborted();
      if (approved !== true) {
        this.dismissedVersion = release.version;
        this.deferred = ready;
        ready = null;
        return;
      }

      await image.verify(signal);
      signal.throwIfAborted();
      image.assertCurrent();
      signal.throwIfAborted();
      const result = await openImage(image.imagePath, signal);
      if (result !== '') throw new Error('Disk image could not open.');
      // Finder can still be reading the file after macOS accepts the request.
      this.openedVersion = release.version;
      ready = null;
    } catch {
      if (!signal.aborted && (flight.manual || ready)) notice('The NerdSSHell macOS update could not finish. You can try again from Check for Updates.');
    } finally {
      discard(ready);
    }
  }

  async cancel() {
    const flight = this.active;
    flight?.controller.abort();
    const deferred = this.deferred;
    this.deferred = null;
    discard(deferred);
    await flight?.task.catch(() => {});
  }
}

module.exports = { MacPreviewUpdater };
