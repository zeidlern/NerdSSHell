'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const macFramework = 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework';

function runtimeSpec(metadata = require('../../package.json'), { platform = 'win32', arch = 'x64' } = {}) {
  const target = `${platform}-${arch}`;
  assert.ok(target === 'win32-x64' || target === 'darwin-arm64', 'The supported Electron SDK targets are Windows x64 and macOS arm64');
  const runtime = metadata.electronRuntime;
  for (const key of ['version', 'node', 'chrome']) assert.match(runtime?.[key] || '', /^\d+\.\d+\.\d+(?:\.\d+)?$/, `Invalid Electron runtime ${key}`);
  assert.equal(metadata.build.electronVersion, runtime.version, 'Build and SDK Electron versions must agree');
  const mac = platform === 'darwin';
  const executable = mac ? 'Electron.app/Contents/MacOS/Electron' : 'electron.exe';
  const executableSha256 = mac ? runtime.darwinArm64?.executableSha256 : runtime.executableSha256;
  const frameworkSha256 = mac ? runtime.darwinArm64?.frameworkSha256 : undefined;
  assert.match(executableSha256 || '', /^[a-f0-9]{64}$/);
  if (mac) assert.match(frameworkSha256 || '', /^[a-f0-9]{64}$/);
  const filename = `electron-v${runtime.version}-${target}.zip`;
  const checksum = metadata.build.electronDownload?.checksums?.[filename];
  assert.match(checksum || '', /^[a-f0-9]{64}$/, 'Official Electron archive needs a pinned SHA-256');
  const cacheName = `electron-sdk-${runtime.version}-${target}`;
  return { ...runtime, executable, executableSha256, frameworkSha256, filename, checksum, platform, arch, cacheName };
}

const hostRuntimeSpec = () => runtimeSpec(undefined, process);

function assertVersions(versions, spec = runtimeSpec()) {
  for (const key of ['electron', 'node', 'chrome']) {
    assert.equal(versions[key], spec[key === 'electron' ? 'version' : key], `Actual ${key} runtime differs from the reviewed pin`);
  }
}

function verifyBinary(directory, relative, expected, label) {
  const file = path.join(directory, relative);
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1 && fs.realpathSync(file) === path.join(fs.realpathSync(directory), relative),
    `SDK ${label} must be an ordinary unlinked file`);
  assert.equal(hash(file), expected, `SDK ${label} differs from the verified official archive`);
  return file;
}

function verifySdk(directory, spec = runtimeSpec(), execute = spawnSync) {
  assert.ok(fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink(), 'SDK directory must be ordinary');
  const executable = verifyBinary(directory, spec.executable, spec.executableSha256, 'executable');
  if (spec.frameworkSha256) verifyBinary(directory, macFramework, spec.frameworkSha256, 'framework');
  assert.equal(fs.readFileSync(path.join(directory, 'version'), 'utf8').trim().replace(/^v/, ''), spec.version, 'SDK version file differs');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS; delete env.NODE_PATH;
  const result = execute(executable, ['-p', 'JSON.stringify(process.versions)'], { env, windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 16384 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'Official SDK runtime probe failed');
  assertVersions(JSON.parse(result.stdout), spec);
  return directory;
}

function sdkExecutable(directory, spec = hostRuntimeSpec(), execute = spawnSync) {
  directory ||= process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(root, '.local', spec.cacheName);
  return path.join(verifySdk(directory, spec, execute), spec.executable);
}

async function verifiedArchive(spec = hostRuntimeSpec()) {
  // Use the same locked, checksum-validating official downloader as packaging.
  const { downloadElectronArtifactZip } = require('app-builder-lib/out/util/electronGet');
  const archive = process.env.NERDSSHELL_ELECTRON_ARCHIVE ? path.resolve(process.env.NERDSSHELL_ELECTRON_ARCHIVE)
    : await downloadElectronArtifactZip({ artifactName: 'electron', platformName: spec.platform, arch: spec.arch, version: spec.version,
      electronDownload: { checksums: { [spec.filename]: spec.checksum } } });
  assert.equal(hash(archive), spec.checksum, 'Downloaded Electron archive differs from the reviewed pin');
  return archive;
}

async function prepareSdk() {
  const spec = hostRuntimeSpec();
  const local = path.join(root, '.local');
  fs.mkdirSync(local, { recursive: true });
  assert.ok(!fs.lstatSync(local).isSymbolicLink(), 'SDK cache must stay in the project');
  const directory = path.join(local, spec.cacheName);
  if (fs.existsSync(directory)) return verifySdk(directory, spec);
  const archive = await verifiedArchive(spec);
  const { extractArchive } = require('app-builder-lib/out/util/electronGet');
  const stage = fs.mkdtempSync(path.join(local, `${spec.cacheName}-stage-`));
  try {
    await extractArchive(archive, stage);
    verifySdk(stage, spec);
    try {
      fs.renameSync(stage, directory);
    } catch (error) {
      if (!fs.existsSync(directory)) throw error;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return verifySdk(directory, spec);
}

module.exports = { runtimeSpec, assertVersions, verifySdk, sdkExecutable, prepareSdk, verifiedArchive };
