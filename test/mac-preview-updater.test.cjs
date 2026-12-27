'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const filename = path.join(__dirname, '..', 'src', 'mac-preview-updater.cjs');
const source = fs.readFileSync(filename, 'utf8');
const imagePath = '/temporary/owned update/NerdSSHell-1.3.2-arm64-Preview.dmg';
const release = Object.freeze({ version: '1.3.2', releaseId: 1, assetId: 2, size: 1024, sha256: 'a'.repeat(64) });

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

function fixture(overrides = {}) {
  const calls = [], notices = [], childOptions = [], module = { exports: {} };
  let latest;
  const image = {
    imagePath,
    async verify(signal) {
      calls.push('verify-bytes');
      await overrides.verify?.(signal);
    },
    assertCurrent() {
      calls.push('verify-path');
      overrides.assertCurrent?.();
    },
    cleanup() {
      calls.push('cleanup');
      overrides.cleanup?.();
    }
  };
  const dependencies = {
    'node:child_process': {
      execFile(file, args, options, complete) {
        if (file === '/usr/bin/xattr') {
          calls.push('mark-download');
          assert.equal(args[0], '-w');
          assert.equal(args[1], 'com.apple.quarantine');
          assert.match(args[2], /^0081;[a-f0-9]+;NerdSSHell;$/);
          assert.equal(args[3], imagePath);
          assert.equal(options.shell, false);
          assert.equal(options.timeout, 10_000);
          assert.equal(options.maxBuffer, 64 * 1024);
          assert.equal(options.killSignal, 'SIGKILL');
          complete(overrides.markError ?? null);
          return;
        }
        calls.push('verify-image');
        assert.equal(file, '/usr/bin/hdiutil');
        assert.deepEqual(Array.from(args), ['verify', imagePath, '-nocache']);
        childOptions.push(options);
        if (overrides.execFile) overrides.execFile(options, complete);
        else complete(null);
      }
    },
    './release-updater.cjs': {
      async readMetadata(fetch, currentVersion, signal, platform) {
        calls.push('metadata');
        assert.equal(platform, 'darwin');
        assert.equal(currentVersion, '1.3.1');
        assert.equal(fetch, transport);
        latest = overrides.readMetadata ? await overrides.readMetadata(signal) : release;
        return latest;
      },
      async downloadMacImage(fetch, candidate, currentVersion, signal, { prepareImage }) {
        calls.push('download');
        assert.equal(candidate, latest);
        assert.equal(currentVersion, '1.3.1');
        assert.equal(fetch, transport);
        await overrides.download?.(signal);
        if (!signal.aborted) await prepareImage(imagePath, signal);
        return image;
      }
    }
  };
  const transport = () => assert.fail('Use the release transport');
  vm.runInNewContext(source, { module, require: name => dependencies[name], AbortController }, { filename });
  const updater = new module.exports.MacPreviewUpdater({
    fetch: transport,
    currentVersion: '1.3.1',
    async offer(candidate, signal) {
      calls.push('offer');
      assert.equal(candidate, latest);
      return overrides.offer ? overrides.offer(signal) : true;
    },
    notice(message) { notices.push(message); },
    async openImage(file, signal) {
      calls.push('open');
      assert.equal(file, imagePath);
      assert.equal(signal.aborted, false);
      return overrides.openImage ? overrides.openImage(signal) : '';
    }
  });
  return { updater, calls, notices, childOptions };
}

test('startup verifies the background download before prompting and rechecks it before opening', async () => {
  const prompted = deferred(), choice = deferred();
  const { updater, calls, childOptions } = fixture({
    offer(signal) { prompted.resolve(signal); return choice.promise; }
  });
  const task = updater.check();
  const signal = await prompted.promise;
  assert.deepEqual(calls, ['metadata', 'download', 'mark-download', 'verify-path', 'verify-image', 'verify-path', 'offer']);
  assert.equal(updater.check({ manual: true }), task);
  choice.resolve(true);
  await task;
  assert.deepEqual(calls.slice(-3), ['verify-bytes', 'verify-path', 'open']);
  const [options] = childOptions;
  assert.equal(options.signal, signal);
  assert.equal(options.shell, false);
  assert.equal(options.timeout, 60_000);
  assert.equal(options.maxBuffer, 64 * 1024);
  assert.equal(options.killSignal, 'SIGKILL');
  await updater.cancel();
  assert.ok(!calls.includes('cleanup'), 'macOS can still be reading the opened disk image');
});

test('manual checks report already current or a generic failure while startup stays quiet', async () => {
  const current = fixture({ readMetadata: () => null });
  await current.updater.check();
  assert.deepEqual(current.notices, []);
  await current.updater.check({ manual: true });
  assert.match(current.notices.at(-1), /No newer macOS preview is available/);
  assert.deepEqual(current.calls, ['metadata', 'metadata']);

  const offline = fixture({ readMetadata() { throw new Error('Fixture private path'); } });
  await offline.updater.check({ manual: true });
  assert.match(offline.notices.at(-1), /could not finish/);
  assert.ok(!offline.notices.some(message => message.includes('Fixture private path')));
});

test('manual checks can re-offer a deferred preview without downloading it again', async () => {
  let offers = 0;
  const { updater, calls } = fixture({ offer: () => ++offers === 2 });
  await updater.check();
  await updater.check();
  assert.deepEqual(calls, ['metadata', 'download', 'mark-download', 'verify-path', 'verify-image', 'verify-path', 'offer', 'metadata']);
  await updater.check({ manual: true });
  assert.deepEqual(calls.slice(-7), ['metadata', 'verify-bytes', 'verify-path', 'offer', 'verify-bytes', 'verify-path', 'open']);
  assert.equal(calls.filter(call => call === 'download').length, 1);
  assert.equal(calls.filter(call => call === 'verify-image').length, 1);
  await updater.check({ manual: true });
  assert.equal(calls.at(-1), 'metadata');
});

test('a manual check discards a deferred image if GitHub now publishes different bytes or no update', async () => {
  for (const latest of [
    { ...release, version: '1.3.3', releaseId: 3 },
    { ...release, assetId: 4 },
    { ...release, size: 2048 },
    { ...release, sha256: 'b'.repeat(64) },
    null
  ]) {
    let checks = 0, offers = 0;
    const { updater, calls, notices } = fixture({
      readMetadata: () => ++checks === 1 ? release : latest,
      offer: () => ++offers === 2
    });
    await updater.check();
    const beforeManual = calls.length;
    await updater.check({ manual: true });
    assert.deepEqual(calls.slice(beforeManual, beforeManual + 2), ['metadata', 'cleanup']);
    assert.equal(calls.filter(call => call === 'download').length, latest ? 2 : 1);
    if (latest) assert.equal(calls.at(-1), 'open');
    else assert.match(notices.at(-1), /No newer macOS preview is available/);
  }
});

test('cancelling an unapproved staged image disposes it and allows a later manual check', async () => {
  const { updater, calls, notices } = fixture({ offer: () => false });
  await updater.check({ manual: true });
  assert.match(notices.at(-1), /Downloading the NerdSSHell 1\.3\.2 macOS preview/);
  await updater.cancel();
  await updater.check({ manual: true });
  await updater.cancel();
  assert.deepEqual(calls.filter(call => !call.startsWith('verify-')),
    ['metadata', 'download', 'mark-download', 'offer', 'cleanup', 'metadata', 'download', 'mark-download', 'offer', 'cleanup']);
});

test('a download returned after cancellation is discarded without offering or opening it', async () => {
  const started = deferred(), finished = deferred();
  const { updater, calls } = fixture({
    download(signal) { started.resolve(signal); return finished.promise; }
  });
  updater.check();
  const signal = await started.promise;
  const cancellation = updater.cancel();
  assert.equal(signal.aborted, true);
  finished.resolve();
  await cancellation;
  assert.deepEqual(calls, ['metadata', 'download', 'cleanup']);
});

test('a canceled offer or native verification cannot open a preview after a late success', async () => {
  for (const kind of ['offer', 'native verification']) {
    const started = deferred(), finished = deferred();
    const { updater, calls } = fixture(kind === 'offer'
      ? { offer(signal) { started.resolve(signal); return finished.promise; } }
      : { execFile(options, complete) {
          started.resolve(options.signal);
          finished.promise.then(() => complete(null));
        } });
    updater.check();
    const signal = await started.promise;
    const cancellation = updater.cancel();
    assert.equal(signal.aborted, true);
    finished.resolve(true);
    await cancellation;
    assert.equal(calls.at(-1), 'cleanup');
    assert.ok(!calls.includes('open'));
    if (kind === 'native verification') assert.ok(!calls.includes('offer'));
  }
});

test('native image and path failures each prevent prompting or opening', async () => {
  function fail() { throw new Error('Fixture private path'); }
  const scenarios = [
    [{ execFile(_options, complete) { complete(new Error('Fixture private path')); } }, 'verify-image'],
    [{ assertCurrent: fail }, 'verify-path']
  ];
  for (const [overrides, failedStep] of scenarios) {
    const { updater, calls, notices } = fixture(overrides);
    await updater.check();
    assert.deepEqual(calls.slice(-2), [failedStep, 'cleanup']);
    assert.ok(!calls.includes('offer'));
    assert.ok(!calls.includes('open'));
    assert.match(notices.at(-1), /could not finish/);
    assert.ok(!notices.at(-1).includes('Fixture private path'));
  }
});

test('failure to set download provenance prevents offering the image', async () => {
  const { updater, calls, notices } = fixture({ markError: new Error('Fixture was unable to apply quarantine.') });
  await updater.check({ manual: true });
  assert.deepEqual(calls, ['metadata', 'download', 'mark-download']);
  assert.match(notices.at(-1), /could not finish/);
});

test('a preview changed while awaiting consent cannot open after approval', async () => {
  let approved = false;
  const { updater, calls } = fixture({
    offer() { approved = true; return true; },
    verify() { if (approved) throw new Error('The image no longer matches its digest.'); }
  });
  await updater.check();
  assert.deepEqual(calls.slice(-3), ['offer', 'verify-bytes', 'cleanup']);
  assert.ok(!calls.includes('open'));
});

test('a changed deferred image is discarded before it can be offered again', async () => {
  let tampered = false;
  const { updater, calls } = fixture({
    offer() { tampered = true; return false; },
    verify() { if (tampered) throw new Error('The image no longer matches its digest.'); }
  });
  await updater.check();
  await updater.check({ manual: true });
  assert.deepEqual(calls.slice(-3), ['metadata', 'verify-bytes', 'cleanup']);
  assert.equal(calls.filter(call => call === 'offer').length, 1);
});

test('cancel waits for an already initiated opener and removes the image only if opening failed', async () => {
  for (const result of ['', 'LaunchServices failure', undefined, true]) {
    const started = deferred(), finished = deferred();
    const { updater, calls } = fixture({
      openImage(signal) { started.resolve(signal); return finished.promise; }
    });
    updater.check();
    const signal = await started.promise;
    const cancellation = updater.cancel();
    assert.equal(signal.aborted, true);
    assert.equal(calls.at(-1), 'open');
    finished.resolve(result);
    await cancellation;
    assert.equal(calls.at(-1), result === '' ? 'open' : 'cleanup');
  }
});

test('periodic discovery honors Not Now but offers a newly published version', async () => {
 let latest = release, offers = 0;
 const { updater, calls } = fixture({ readMetadata: () => latest, offer: () => { offers++; return false; } });
 await updater.check(); await updater.check();
 assert.equal(offers, 1); assert.equal(calls.filter(c => c === 'metadata').length, 2); assert.equal(calls.filter(c => c === 'download').length, 1);
 latest = { ...release, version: '1.3.3', releaseId: 3 }; await updater.check();
 assert.equal(offers, 2); assert.equal(calls.filter(c => c === 'download').length, 2); await updater.cancel();
});
