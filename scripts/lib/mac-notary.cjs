'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// osx-sign's generic binary detector visits resources, framework symlink aliases
// and explicit PTY paths more than once. Sign nested code inside-out, once.
// codesign seals each bundle's main executable and data when signing the bundle.
function signingFilter(app) {
  const root = fs.realpathSync.native(app);
  const selected = new Set();
  return file => {
    const relative = path.relative(app, file);
    const real = fs.realpathSync.native(file);
    assert.ok(real === root || real.startsWith(root + path.sep), 'Signing path escapes app');
    if (real !== path.join(root, relative) || selected.has(real)) return true;
    selected.add(real);
    if (fs.statSync(real).isDirectory()) return false;
    const header = Buffer.alloc(4);
    const fd = fs.openSync(real, 'r');
    try { fs.readSync(fd, header, 0, header.length, 0); }
    finally { fs.closeSync(fd); }
    if (!['cffaedfe', 'feedfacf', 'cefaedfe', 'feedface', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']
      .includes(header.toString('hex'))) return true;
    const name = path.basename(file);
    const bundle = path.dirname(path.dirname(path.dirname(file)));
    return (path.basename(bundle) === name + '.app' && file === path.join(bundle, 'Contents', 'MacOS', name)) ||
      (path.basename(bundle) === name + '.framework' && path.basename(path.dirname(path.dirname(file))) === 'Versions');
  };
}

function signingTeam(identity) {
  const match = /^Developer ID Application: [^\r\n\0]+ \(([A-Z0-9]{10})\)$/.exec(identity || '');
  assert.ok(match, 'Set NERDSSHELL_MAC_SIGNING_IDENTITY to the full Developer ID Application certificate name');
  return match[1];
}

// codesign -d and spctl send their reports to stderr. Never print the notary
// command line, profile name, tool diagnostics or unparsed service responses.
function inspect(tool, args, timeout = 60_000) {
  const result = spawnSync(tool, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' }, timeout
  });
  const notary = args[0] === 'notarytool';
  if (result.error || result.status !== 0) {
    const reason = result.error?.code || result.signal || `exit ${result.status}`;
    if (notary) throw new Error(`notarytool ${args[1]} failed (${reason})`);
    throw new Error(`${path.basename(tool)} failed (${reason}) ${result.stderr || ''}`);
  }
  return notary ? result.stdout : result.stderr;
}

function verifyDeveloperId(file, identity, execute = inspect) {
  const team = signingTeam(identity);
  const requirement = '=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
    `and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"`;
  execute('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, file]);
  const report = execute('/usr/bin/codesign', ['--display', '--verbose=4', file]);
  assert.equal(/^Authority=(.+)$/m.exec(report)?.[1], identity, 'Developer ID signing identity differs');
  assert.equal(/^TeamIdentifier=(.+)$/m.exec(report)?.[1], team, 'Developer ID team differs');
  assert.match(report, /^Timestamp=.+$/m, 'A secure signing timestamp is required');
  if (!file.endsWith('.dmg')) {
    assert.match(report, /^CodeDirectory .*flags=0x[\da-f]+\([^)]*\bruntime\b/m, 'Hardened runtime is required');
  }
  const cdHash = /^CDHash=([a-f0-9]{40})$/m.exec(report)?.[1];
  assert.ok(cdHash, 'Missing signed code directory hash');
  return cdHash;
}

function verifyTicket(file, execute = inspect) {
  execute('/usr/bin/xcrun', ['stapler', 'validate', file]);
  const type = file.endsWith('.dmg') ? ['open', '--context', 'context:primary-signature'] : ['execute'];
  const assessment = execute('/usr/sbin/spctl', ['--assess', '--type', ...type, '--verbose=4', file]);
  assert.match(assessment, /^source=Notarized Developer ID$/m, 'Gatekeeper did not confirm a notarized Developer ID');
}

function notaryRequest(execute, action, input, profile, options, timeout) {
  const output = execute('/usr/bin/xcrun', ['notarytool', action, input, '--keychain-profile', profile,
    '--output-format', 'json', ...options], timeout);
  try { return JSON.parse(output); }
  catch { throw new Error(`Invalid notarytool ${action} response`); }
}

function archiveHash(file) {
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size > 0, 'Expected an ordinary, nonempty submission archive');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// The upload and wait are separate so a timeout can be resumed by UUID
// without submitting again. Keep only allowlisted fields in private receipts.
function notarize(archive, cdHash, profile, { resume = false, execute = inspect } = {}) {
  const sha256 = archiveHash(archive);
  const receipt = archive + '.submission.json';
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  let id;
  if (resume) {
    const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    assert.equal(saved.sha256, sha256, 'Submission bytes changed since upload');
    assert.equal(saved.cdHash, cdHash, 'Signed code changed since upload');
    id = saved.id;
  } else {
    assert.ok(!fs.existsSync(receipt), 'Refusing to replace a notarization submission');
    id = notaryRequest(execute, 'submit', archive, profile, ['--no-wait'], 15 * 60_000)?.id;
  }
  assert.ok(typeof id === 'string' && uuid.test(id), 'Invalid notarization submission ID');
  console.log(`Notarization submission for ${path.basename(archive)}: ${id}`);
  const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  if (!resume) save(receipt, { id, sha256, cdHash });
  const result = notaryRequest(execute, 'wait', id, profile, ['--timeout', '30m'], 31 * 60_000);
  assert.ok(typeof result?.id === 'string' && result.id.toLowerCase() === id.toLowerCase(),
    'Notarization response names a different submission');
  const status = ['Accepted', 'Invalid', 'Rejected', 'In Progress'].includes(result.status) ? result.status : 'Unknown';
  save(archive + '.' + Date.now() + '.result.json', { id, status, sha256, cdHash });
  assert.equal(status, 'Accepted', `Notarization ${id} was not accepted (${status})`);
  assert.equal(archiveHash(archive), sha256, 'Submission bytes changed during notarization');
}

module.exports = { signingFilter, signingTeam, verifyDeveloperId, verifyTicket, notarize };
