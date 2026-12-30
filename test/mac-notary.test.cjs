'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { signingTeam, verifyDeveloperId, verifyTicket, notarize } = require('../scripts/lib/mac-notary.cjs');

const team = 'ABC123DEF4';
const identity = `Developer ID Application: Fixture Publisher (${team})`;
const cdHash = 'ab'.repeat(20);
const report = [
  'CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=1+7 location=embedded',
  `CDHash=${cdHash}`, `Authority=${identity}`, 'Authority=Developer ID Certification Authority',
  'Timestamp=Dec 20, 2026 at 1:00:00 PM', `TeamIdentifier=${team}`
].join('\n');
const profile = 'synthetic profile';
const id = '1234abcd-5678-4abc-9abc-123456789abc';

test.beforeEach(t => { t.mock.method(console, 'log', () => {}); });

test('only a full Developer ID Application identity selects the signing team', () => {
  assert.equal(signingTeam(identity), team);
  for (const invalid of [undefined, '-', team, identity.replace('Application', 'Installer'),
    identity.replace(team, 'short'), identity.replace(team, '12345678901'), identity + '\nextra', identity + '\0']) {
    assert.throws(() => signingTeam(invalid), /Developer ID Application/);
  }
});

test('signature verification binds the Apple chain, Developer ID leaf and expected team before reading the CDHash', () => {
  const calls = [];
  const file = 'Example App.app';
  assert.equal(verifyDeveloperId(file, identity, (tool, args) => {
    calls.push([tool, ...args]);
    return report;
  }), cdHash);
  assert.deepEqual(calls, [
    ['/usr/bin/codesign', '--verify', '--strict', '-R',
      '=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
      `and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"`, file],
    ['/usr/bin/codesign', '--display', '--verbose=4', file]
  ]);
  assert.throws(() => verifyDeveloperId(file, identity, () => { throw new Error('invalid signature'); }), /invalid signature/);
});

test('reject mismatched publishers, teams, missing timestamps and truncated CDHashes even on disk images', () => {
  for (const [bad, reason] of [
    [report.replace('Fixture Publisher', 'Another Publisher'), /signing identity/],
    [report.replace('TeamIdentifier=' + team, 'TeamIdentifier=not set'), /team differs/],
    [report.replace('Timestamp=', 'Signed Time='), /timestamp/],
    [report.replace(cdHash, cdHash.slice(1)), /hash/]
  ]) {
    assert.throws(() => verifyDeveloperId('Example.dmg', identity, () => bad), reason);
  }
  const plain = () => report.replace('0x10000(runtime)', '0x0(none)');
  for (const file of ['Example.app', 'pty.node', 'spawn-helper', 'Example.dylib']) {
    assert.throws(() => verifyDeveloperId(file, identity, plain), /Hardened runtime/);
  }
  assert.equal(verifyDeveloperId('Example.dmg', identity, plain), cdHash);
});

test('both staple validation and the correct Gatekeeper assessment are required', () => {
  for (const [file, type] of [['Example.app', ['execute']], ['Example.dmg', ['open', '--context', 'context:primary-signature']]]) {
    const calls = [];
    verifyTicket(file, (tool, args) => {
      calls.push([tool, ...args]);
      return 'accepted\nsource=Notarized Developer ID\n';
    });
    assert.deepEqual(calls, [
      ['/usr/bin/xcrun', 'stapler', 'validate', file],
      ['/usr/sbin/spctl', '--assess', '--type', ...type, '--verbose=4', file]
    ]);
    assert.throws(() => verifyTicket(file, () => { throw new Error('missing staple'); }), /missing staple/);
    assert.throws(() => verifyTicket(file, () => 'accepted\nsource=Developer ID\n'), /Gatekeeper/);
  }
});

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-notary-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = path.join(directory, 'Example App.app.zip');
  const bytes = Buffer.from('synthetic upload');
  fs.writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 });
  const receipt = archive + '.submission.json';
  const expected = { id, sha256: createHash('sha256').update(bytes).digest('hex'), cdHash };
  const results = () => fs.readdirSync(directory).filter(name => name.endsWith('.result.json')).map(name => path.join(directory, name));
  return { archive, receipt, expected, results };
}

test('submit once, save a private receipt before waiting and retain only approved fields', t => {
  const { archive, receipt, expected, results } = fixture(t);
  const calls = [];
  const execute = (tool, args, timeout) => {
    assert.equal(tool, '/usr/bin/xcrun');
    assert.ok(Number.isFinite(timeout) && timeout > 0);
    calls.push(args);
    if (args[1] === 'wait') assert.deepEqual(JSON.parse(fs.readFileSync(receipt)), expected);
    return JSON.stringify({ id, status: 'Accepted', message: profile, extra: 'private details' });
  };
  notarize(archive, cdHash, profile, { execute });
  assert.throws(() => notarize(archive, cdHash, profile, { execute }), /Refusing to replace/);
  const options = ['--keychain-profile', profile, '--output-format', 'json'];
  assert.deepEqual(calls, [
    ['notarytool', 'submit', archive, ...options, '--no-wait'],
    ['notarytool', 'wait', id, ...options, '--timeout', '30m']
  ]);
  assert.equal(results().length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(results()[0])), { ...expected, status: 'Accepted' });
  if (process.platform !== 'win32') {
    for (const file of [receipt, ...results()]) assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  assert.doesNotMatch(JSON.stringify(console.log.mock.calls.map(call => call.arguments)), /synthetic profile|private details/);
});

test('a wait timeout resumes the same upload by UUID, without another submission', t => {
  const { archive, receipt, expected } = fixture(t);
  const calls = [];
  const execute = (_, args) => {
    calls.push(args.slice(1, 3));
    if (calls.length === 2) throw new Error('wait timed out');
    return JSON.stringify({ id: id.toUpperCase(), status: 'Accepted' });
  };
  assert.throws(() => notarize(archive, cdHash, profile, { execute }), /wait timed out/);
  assert.deepEqual(JSON.parse(fs.readFileSync(receipt)), { ...expected, id: id.toUpperCase() });
  notarize(archive, cdHash, profile, { execute, resume: true });
  assert.deepEqual(calls, [['submit', archive], ['wait', id.toUpperCase()], ['wait', id.toUpperCase()]]);
});

test('resume refuses changed code, different upload bytes and malformed submission IDs before contacting Apple', t => {
  const { archive, receipt, expected } = fixture(t);
  const options = { resume: true, execute: () => assert.fail('unexpected notary request') };
  fs.writeFileSync(receipt, JSON.stringify({ ...expected, id: '--help' }));
  assert.throws(() => notarize(archive, cdHash, profile, options), /submission ID/);
  fs.writeFileSync(receipt, JSON.stringify(expected));
  assert.throws(() => notarize(archive, 'f'.repeat(40), profile, options), /Signed code changed/);
  fs.appendFileSync(archive, 'changed');
  assert.throws(() => notarize(archive, cdHash, profile, options), /bytes changed/);
});

test('empty archives and hard-linked uploads are refused before submission', t => {
  const { archive } = fixture(t);
  const options = { execute: () => assert.fail('unexpected notary request') };
  fs.truncateSync(archive);
  assert.throws(() => notarize(archive, cdHash, profile, options), /submission archive/);
  fs.writeFileSync(archive, 'content');
  fs.linkSync(archive, archive + '.link');
  assert.throws(() => notarize(archive, cdHash, profile, options), /submission archive/);
});

test('accepted status cannot authorize another submission or changed bytes', t => {
  const { archive, results } = fixture(t);
  const execute = (_, args) => {
    if (args[1] === 'submit') return JSON.stringify({ id });
    return JSON.stringify({ id: '11111111-2222-4333-8444-555555555555', status: 'Accepted' });
  };
  assert.throws(() => notarize(archive, cdHash, profile, { execute }), /different submission/);
  assert.deepEqual(results(), []);
  assert.throws(() => notarize(archive, cdHash, profile, { resume: true, execute: () => {
    fs.appendFileSync(archive, 'changed while waiting');
    return JSON.stringify({ id, status: 'Accepted' });
  } }), /bytes changed/);
});

test('invalid, pending, rejected and unknown statuses fail closed with sanitized receipts', t => {
  for (const status of ['Invalid', 'In Progress', 'Rejected', 'unexpected private details']) {
    const { archive, expected, results } = fixture(t);
    const execute = () => JSON.stringify({ id, status, profile });
    assert.throws(() => notarize(archive, cdHash, profile, { execute }), /not accepted/);
    assert.deepEqual(JSON.parse(fs.readFileSync(results()[0])), {
      ...expected, status: status.startsWith('unexpected') ? 'Unknown' : status
    });
  }
});

test('notarytool failures and malformed service output keep private diagnostics out of errors', t => {
  const { archive, receipt } = fixture(t);
  const filename = require.resolve('../scripts/lib/mac-notary.cjs');
  const module = { exports: {} };
  let response;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, process: { env: {} },
    require: name => name === 'node:child_process' ? { spawnSync: () => response } : require(name)
  }, { filename });
  for (const status of [1, 0]) {
    response = { status, stderr: 'private diagnostics', stdout: profile };
    assert.throws(() => module.exports.notarize(archive, cdHash, profile), error => {
      assert.match(error.message, /notarytool submit/);
      assert.doesNotMatch(error.message, /private diagnostics|synthetic profile/);
      return true;
    });
    assert.equal(fs.existsSync(receipt), false);
  }
});

test('sign only real nested binaries once and let codesign seal bundle executables and resources', t => {
  const { signingFilter } = require('../scripts/lib/mac-notary.cjs');
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-bundle-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const app = path.join(directory, 'Example.app');
  const binary = relative => {
    const file = path.join(app, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('cffaedfe', 'hex'));
    return file;
  };
  const executable = binary('Contents/MacOS/Example');
  const library = binary('Contents/Frameworks/Sample.framework/Versions/A/Sample');
  const helper = binary('Contents/Frameworks/Sample.framework/Versions/A/Resources/ShipIt');
  const addon = binary('Contents/Resources/pty.node');
  const locale = binary('Contents/Resources/locale.pak');
  fs.writeFileSync(locale, Buffer.alloc(12));
  const ignore = signingFilter(app);
  assert.equal(ignore(executable), true);
  assert.equal(ignore(library), true);
  assert.equal(ignore(locale), true);
  assert.equal(ignore(helper), false);
  assert.equal(ignore(addon), false);
  assert.equal(ignore(addon), true);
  assert.equal(ignore(path.join(app, 'Contents/Frameworks/Sample.framework')), false);
  assert.equal(ignore(app), false);
  if (process.platform !== 'win32') {
    const escape = path.join(app, 'outside');
    fs.symlinkSync(directory, escape);
    assert.throws(() => ignore(escape), /escapes app/);
  }
});
