'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
const asar = require('@electron/asar');
const { NtExecutable, NtExecutableResource } = require('resedit');
const { verifyNativePty, NATIVE_HASHES } = require('../src/local-remote.cjs');
const { APP_ID, PACKAGE_NAME, INSTALLER_GUID } = require('../src/branding.cjs');
const { windowsPowerShellEnvironment } = require('../src/powershell-environment.cjs');

function verifyRecoveryLayout(directory, version, runner) {
  assert.equal(process.platform, 'win32', 'Windows is required for native update recovery verification');
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const command = [
    "$ErrorActionPreference='Stop'",
    '$source=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '. ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($source)))',
    `[void](Get-UpdateRecoveryIdentity ${quote(path.resolve(directory))} ${quote(version)})`
  ].join(';');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    input: runner.toString('base64'), env: windowsPowerShellEnvironment(), encoding: 'utf8', timeout: 60_000, windowsHide: true
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `Packaged files do not satisfy the update recovery layout for ${version}.\n${result.stderr.trim()}`);
}

async function verify(directory) {
  const exe = path.join(directory, require('../package.json').build.productName + '.exe');
  require('./Verify-Branding.cjs').verifyWindowsBranding(exe);
  const resources = path.join(directory, 'resources');
  const archive = path.join(resources, 'app.asar');
  const sourceMetadata = require('../package.json');
  const packagedMetadata = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
  assert.equal(packagedMetadata.name, PACKAGE_NAME, 'Packaged product namespace differs from source');
  assert.equal(sourceMetadata.build.appId, APP_ID, 'Windows application identity differs from runtime');
  assert.equal(sourceMetadata.build.nsis.guid, INSTALLER_GUID, 'Original installer upgrade identity must remain pinned');
  assert.equal(asar.extractFile(archive, 'src/application-identity.cjs').toString('utf8'), fs.readFileSync(path.join(__dirname, '..', 'src/application-identity.cjs'), 'utf8'), 'Packaged data compatibility selector differs from reviewed source');
  assert.equal(packagedMetadata.version, sourceMetadata.version, 'Packaged application version differs from source');
  assert.deepEqual(packagedMetadata.electronRuntime, sourceMetadata.electronRuntime, 'Packaged runtime provenance differs from source');
  assert.equal(sourceMetadata.build.electronVersion, sourceMetadata.electronRuntime.version, 'Builder and runtime pins differ');
  assert.ok(asar.extractFile(archive, 'src/runtime-identity.cjs').equals(fs.readFileSync(path.join(__dirname, '..', 'src/runtime-identity.cjs'))), 'Packaged runtime identity guard differs from source');
  const packagedRunner = asar.extractFile(archive, 'src/update-runner.ps1');
  assert.ok(packagedRunner.equals(fs.readFileSync(path.join(__dirname, '..', 'src/update-runner.ps1'))), 'Packaged update runner differs from reviewed source');
  for (const name of ['src/main.cjs', 'src/release-updater.cjs', 'src/release-transport.cjs', 'src/update-handoff.cjs']) {
    assert.ok(asar.extractFile(archive, name).equals(fs.readFileSync(path.join(__dirname, '..', name))), `Packaged update source differs: ${name}`);
  }
  const packagedPtyMetadata = JSON.parse(asar.extractFile(archive, path.join('node_modules', 'node-pty', 'package.json')).toString('utf8'));
  assert.equal(packagedPtyMetadata.version, sourceMetadata.dependencies['node-pty'], 'Packaged terminal provider must match the exact version supported by the owned-transport adapter');
  const fuses = await getCurrentFuseWire(exe);
  assert.equal(fuses.version, '1');
  for (const option of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments, FuseV1Options.GrantFileProtocolExtraPrivileges]) assert.equal(fuses[option], 48, `Fuse ${FuseV1Options[option]} must be disabled`);
  for (const option of [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseV1Options.OnlyLoadAppFromAsar]) assert.equal(fuses[option], 49, `Fuse ${FuseV1Options[option]} must be enabled`);

  const executable = NtExecutable.from(fs.readFileSync(exe));
  const entries = NtExecutableResource.from(executable).entries.filter(entry => String(entry.type).toUpperCase() === 'INTEGRITY' && String(entry.id).toUpperCase() === 'ELECTRONASAR');
  assert.equal(entries.length, 1, 'Windows ASAR integrity resource missing or duplicated');
  const metadata = JSON.parse(Buffer.from(entries[0].bin).toString('utf8'));
  assert.equal(metadata.length, 1);
  assert.equal(metadata[0].file, 'resources\\app.asar');
  assert.equal(metadata[0].alg, 'SHA256');
  const header = asar.getRawHeader(archive);
  const actualHash = crypto.createHash('sha256').update(header.headerString).digest('hex');
  assert.equal(metadata[0].value, actualHash, 'Windows resource does not match app.asar header');

  const packaged = asar.listPackage(archive).map(name => name.replaceAll('\\', '/'));
  for (const name of ['/LICENSE', '/docs/THIRD-PARTY-NOTICES.md']) assert.ok(packaged.includes(name), `${name} must be bundled inside validated ASAR`);
  assert.ok(packaged.includes('/src/elevated-console.cs') && packaged.includes('/src/elevated-pty.cjs'), 'Administrator helper and bootstrap must remain inside validated ASAR');
  for (const name of ['/src/password-store.cjs', '/src/powershell-environment.cjs', '/src/console-text.cjs', '/src/branding.cjs', '/src/preferences.cjs', '/src/session-commands.cjs', '/src/session-notifications.cjs', '/ui/session-attention.js', '/ui/branding/app-dark-64.png', '/ui/branding/app-light-64.png', '/ui/branding/nerdsshell.ico', '/src/local-remote.cjs', '/src/workbench.cjs', '/src/action-catalog.cjs', '/ui/workbench.js', '/ui/command-review.js', '/ui/workbench.css', '/node_modules/node-pty/lib/index.js', '/node_modules/node-pty/lib/worker/conoutSocketWorker.js', '/src/main.cjs', '/src/preload.cjs', '/src/app-protocol.cjs', '/src/standard-remote.cjs', '/src/sftp-browser.cjs', '/src/file-listings.cjs', '/ui/index.html', '/ui/app.js', '/ui/appearance.js', '/ui/files.js', '/node_modules/ssh2/lib/client.js']) assert.ok(packaged.includes(name), `${name} must be inside app.asar`);
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const outside = fs.existsSync(unpacked) ? fs.readdirSync(unpacked, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name).slice(unpacked.length + 1).replaceAll('\\', '/')) : [];
  const ptyPrefix = 'node_modules/node-pty/prebuilds/win32-x64/';
  assert.ok(!packaged.some(file => /node-pty\/prebuilds\/(?!win32-x64\/)[^/]+\//.test(file.replaceAll('\\', '/'))),
    'Unexpected foreign native prebuild in Windows package');
  assert.deepEqual(outside.sort(), Object.keys(NATIVE_HASHES).map(p => ptyPrefix + p).sort(), 'Unexpected resource outside validated ASAR');
  assert.ok(!packaged.some(p => /\/ssh2\/util\/pagent\.exe$/i.test(p)), 'Removed Pageant executable must not be shipped');
  verifyNativePty(path.join(unpacked, ...ptyPrefix.split('/')));
  assert.ok(!packaged.some(p => /node-pty\/(build|third_party)\//.test(p)), 'Unused native fallback directories must not be shipped');
  verifyRecoveryLayout(directory, packagedMetadata.version, packagedRunner);
  console.log('Packaged Electron fuses, Windows ASAR integrity resource, JS containment, and update recovery layout passed.');
}

if (require.main === module) {
  verify(path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist', 'win-unpacked'))).catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { verifyRecoveryLayout };
