'use strict';

// Local, post-notarization preparation only. The owner controls tag creation and publication.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { APP_ID, PACKAGE_NAME, PRODUCT_NAME } = require('../src/branding.cjs');
const metadata = require('../package.json');
const root = path.resolve(__dirname, '..');

class PreparationError extends Error {}
function requireCheck(ok, message) {
  if (!ok) throw new PreparationError(message);
}

// Do not print raw tool output, signing details, paths or potentially sensitive file contents.
function checked(message, operation) {
  try { return operation(); }
  catch (error) {
    if (error instanceof PreparationError) throw error;
    throw new PreparationError(message);
  }
}

function run(tool, args, extraEnv = {}) {
  const { HOME, TMPDIR } = process.env;
  return execFileSync(tool, args, { cwd: root, encoding: 'utf8', timeout: 180_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME, TMPDIR, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', ...extraEnv } }).trim();
}

function checkCheckout(sha) {
  const git = args => run('/usr/bin/git', ['--no-replace-objects', ...args]);
  checked('Cannot verify the Git checkout.', () => {
    requireCheck(git(['rev-parse', 'HEAD']) === sha, 'Checkout differs from the reviewed commit.');
    requireCheck(!git(['status', '--porcelain', '--untracked-files=no']), 'Checkout has modified tracked files.');
  });
}

function fingerprint(file, label) {
  return checked(`Cannot read ${label}.`, () => {
    const stat = fs.lstatSync(file);
    requireCheck(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 512 * 1024 * 1024,
      `Expected an ordinary, nonempty, unlinked file for ${label}.`);
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  });
}

function prepare(args) {
  const [sha, ciDirectory, supplements, output] = args;
  requireCheck(args.length === 4 && args.every(value => value.trim()) && /^[a-f0-9]{40}$/.test(sha),
    'Usage: node scripts/Prepare-Signed-Mac-Release.cjs <source-sha> <downloaded-CI-mac-directory> <source-supplements-directory> <new-private-output-directory>');
  requireCheck(process.platform === 'darwin' && process.arch === 'arm64', 'Use native arm64 Node on Apple Silicon.');
  const { mode, imageName, createEndorsement, supplementNames } = require('./lib/signed-release.cjs');
  requireCheck(metadata.publishMacArm64 === mode && metadata.name === PACKAGE_NAME &&
    metadata.build.productName === PRODUCT_NAME && metadata.build.appId === APP_ID,
    'Expected the direct Developer ID release configuration.');
  const image = checked('Expected a stable release version.', () => imageName(metadata.version));
  checkCheckout(sha);
  const identity = process.env.NERDSSHELL_MAC_SIGNING_IDENTITY;
  requireCheck(identity?.trim(), 'Set NERDSSHELL_MAC_SIGNING_IDENTITY to the expected Developer ID Application identity.');
  const { validateMacCandidate } = require('./Publish-Release.cjs');
  const { appPath, dmgPath } = require('./Verify-Mac.cjs');
  checked('Check the CI and supplement directories and choose a new output directory.', () => {
    for (const directory of [ciDirectory, supplements]) requireCheck(fs.lstatSync(directory).isDirectory(),
      'Expected ordinary CI and supplement directories.');
    requireCheck(!fs.lstatSync(output, { throwIfNoEntry: false }), 'Output already exists. Choose a new private directory.');
  });
  const receipt = checked('CI artifact or receipt validation failed. Use the complete Mac artifact for this commit.',
    () => validateMacCandidate(ciDirectory, { sha, version: metadata.version, pkg: metadata }));
  const archive = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  const asarSha256 = fingerprint(archive, 'the application archive');
  requireCheck(asarSha256 === receipt.asarSha256, 'Signed application archive differs from the accepted CI build.');
  const inputs = [{ name: image, file: dmgPath, hash: fingerprint(dmgPath, 'the signed disk image') }];
  const names = checked('Invalid release supplement configuration.', () => supplementNames(metadata));
  for (const name of names) {
    requireCheck(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name), 'Invalid supplement filename.');
    const file = path.join(supplements, name);
    inputs.push({ name, file, hash: fingerprint(file, name) });
  }

  checked('Signed app or disk image verification failed. Run npm run verify:package:mac -- --signed for diagnosis.',
    () => run(process.execPath, [path.join(__dirname, 'Verify-Mac.cjs'), '--signed'],
      { NERDSSHELL_MAC_SIGNING_IDENTITY: identity }));
  checked('Packaged license or dependency verification failed. Run node scripts/Verify-Notices.cjs for diagnosis.',
    () => run(process.execPath, [path.join(__dirname, 'Verify-Notices.cjs'), appPath]));
  requireCheck(fingerprint(archive, 'the verified application archive') === asarSha256,
    'Application archive changed during verification.');

  // Claim the directory exclusively. A failed attempt never authorizes reusing a partial output.
  const payload = path.join(output, 'payload');
  checked('Cannot create fresh private staging. Use a new directory below an existing local folder.', () => {
    fs.mkdirSync(output, { mode: 0o700 });
    const stat = fs.lstatSync(output);
    requireCheck(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
      'Output must be a private directory owned by the current user.');
    fs.mkdirSync(payload, { mode: 0o700 });
  });
  for (const { name, file, hash } of inputs) {
    const target = path.join(payload, name);
    checked(`Cannot stage ${name}. Use new output for a retry.`, () => fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL));
    requireCheck(fingerprint(target, name) === hash, `Staged ${name} differs from the verified input.`);
  }
  checkCheckout(sha);
  const message = checked('Payload or supplement verification failed. Check the exact release inputs.',
    () => createEndorsement({ sha, version: metadata.version, asarSha256 }, payload));
  requireCheck(typeof message === 'string' && message.trim(), 'Missing endorsement text.');
  // The tag must commit to the bytes checked before any file copies, even if a
  // staged file changed while the other supplements were being prepared.
  const endorsed = checked('Invalid endorsement data.', () => JSON.parse(message.trimEnd().split('\n').at(-1)));
  for (const { name, hash } of inputs) {
    requireCheck(endorsed.assets.find(file => file.name === name)?.sha256 === hash,
      `Endorsement differs from the verified input for ${name}.`);
  }
  checked('Cannot write the owner tag message. Discard incomplete output and retry in a new directory.',
    () => fs.writeFileSync(path.join(output, 'tag-message.txt'), message, { flag: 'wx', mode: 0o600 }));
}

if (require.main === module) {
  try {
    prepare(process.argv.slice(2));
    console.log('Verified payload and owner tag message prepared locally. No tag or release was created.');
  } catch (error) {
    console.error(error instanceof PreparationError ? error.message : 'Preparation failed. Check the installed dependencies and release configuration.');
    process.exitCode = 1;
  }
}

module.exports = { prepare };
