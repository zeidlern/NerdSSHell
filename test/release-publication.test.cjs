'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { supplementNames, createEndorsement } = require('../scripts/lib/signed-release.cjs');
const { REPO, WORKFLOWS, versionFromTag, compareVersions, validateSource, validateRun, selectRuns,
  validateJobs, validateArtifact, validateAssets, validateInventory, createClient, findRelease, createPublisher } = require('../scripts/Publish-Release.cjs');
const { runtimePackage, addRuntime, macRuntimeInventory } = require('../scripts/lib/electron-inventory.cjs');
const base = `/repos/${REPO}`, sha = '1'.repeat(40), mainSha = '2'.repeat(40), version = '2.3.4', tag = 'v' + version;
const tagObject = '3'.repeat(40);
const macName = 'NerdSSHell-macOS-arm64-preview';
const macImage = `NerdSSHell-${version}-arm64-Preview.dmg`, macSpdx = 'SBOM-runtime-macos-arm64.spdx.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const lock = { name: 'nerdsshell', version, packages: {
  '': { name: 'nerdsshell', version }, 'node_modules/runtime': { version: '1.0.0' },
  'node_modules/dev': { version: '2.0.0', dev: true }, 'node_modules/optional': { version: '3.0.0', optional: true }
} };
const pkg = { name: 'nerdsshell', version };
const runtimeSource = () => ({ ...pkg, devDependencies: { electron: '45.3.2' },
  electronRuntime: { version: '45.3.3', node: '24.22.3', chrome: '156.0.8078.100', executableSha256: 'b'.repeat(64) },
  build: { electronVersion: '45.3.3', electronDownload: { checksums: { 'electron-v45.3.3-win32-x64.zip': 'a'.repeat(64) } } } });
function macSource() {
  const metadata = runtimeSource();
  metadata.publishMacArm64 = 'preview';
  metadata.electronRuntime.darwinArm64 = { executableSha256: 'd'.repeat(64), frameworkSha256: 'e'.repeat(64) };
  metadata.build.electronDownload.checksums['electron-v45.3.3-darwin-arm64.zip'] = 'c'.repeat(64);
  return metadata;
}
function inventory(runtime, metadata = null) {
  const doc = { spdxVersion: 'SPDX-2.3', name: `nerdsshell@${version}`, packages: [
    { name: 'nerdsshell', versionInfo: version }, { name: 'runtime', versionInfo: '1.0.0' },
    ...(runtime ? [] : [{ name: 'dev', versionInfo: '2.0.0' }, { name: 'optional', versionInfo: '3.0.0' }])
  ].map((entry, index) => ({ ...entry, SPDXID: `SPDXRef-Package-${index}` })), relationships: [] };
  if (metadata) addRuntime(doc, metadata);
  return doc;
}
test('release inventory binds a local build dependency to its actual name and exact locked version', () => {
  const packages = { ...lock.packages,
    'node_modules/matcher': { link: true, resolved: 'scripts/matcher' },
    'scripts/matcher': { name: '@nerdsshell/matcher', version: '1.0.0', dev: true }
  };
  const sourceLock = { ...lock, packages };
  const full = inventory(false);
  assert.throws(() => validateInventory(JSON.stringify(full), version, sourceLock, false), /inventory differs/);
  full.packages.push({ name: '@nerdsshell/matcher', versionInfo: '1.0.0' });
  validateInventory(JSON.stringify(full), version, sourceLock, false);
  validateInventory(JSON.stringify(inventory(true)), version, sourceLock, true);
  const leaked = inventory(true);
  leaked.packages.push({ name: '@nerdsshell/matcher', versionInfo: '1.0.0' });
  assert.throws(() => validateInventory(JSON.stringify(leaked), version, sourceLock, true), /inventory differs/);
  const orphan = { ...packages, 'scripts/extra': { name: 'extra', version: '1.0.0' } };
  assert.throws(() => validateInventory(JSON.stringify(full), version, { ...lock, packages: orphan }, false), /placement/);
  const altered = { ...packages, 'scripts/matcher': { ...packages['scripts/matcher'], version: '2.0.0' } };
  assert.throws(() => validateInventory(JSON.stringify(full), version, { ...lock, packages: altered }, false), /inventory differs/);
  for (const target of ['scripts/missing', '../matcher', 'node_modules/runtime']) {
    const wrong = { ...packages, 'node_modules/matcher': { link: true, resolved: target } };
    assert.throws(() => validateInventory(JSON.stringify(full), version, { ...lock, packages: wrong }, false));
  }
});
function run(workflow = 'build.yml', id = 1) {
  return { id, head_sha: sha, head_branch: 'main', head_repository: { full_name: REPO }, event: 'push',
    path: `.github/workflows/${workflow}`, status: 'completed', conclusion: 'success', run_attempt: 1,
    run_started_at: '2026-10-14T00:00:00Z' };
}
function jobs(workflow, selected, mac = false) {
  const names = WORKFLOWS[workflow];
  return (workflow === 'build.yml' && mac ? [...names, 'macos'] : names).map(name => ({ name, run_id: selected.id, run_attempt: selected.run_attempt,
    status: 'completed', conclusion: 'success' }));
}
function artifact(selected = run()) {
  return { id: 10, name: 'NerdSSHell-Windows-x64', expired: false, size_in_bytes: 42,
    created_at: '2026-10-14T00:01:00Z', workflow_run: { id: selected.id, head_sha: selected.head_sha, head_branch: 'main' } };
}
function ownerPayload(temp, sourcePkg, payloads) {
  const directory = path.join(temp, 'owner-payload');
  fs.mkdirSync(directory);
  const names = [macImage, ...supplementNames(sourcePkg)];
  payloads[macImage] = Buffer.from('Owner-approved Developer ID disk image');
  // A valid empty tar ends in two zero blocks. Distinct padding gives each fixture its own digest.
  for (const [index, name] of names.entries()) {
    if (name.endsWith('.tar.gz')) payloads[name] = gzipSync(Buffer.alloc((index + 2) * 512));
    if (name === 'SOURCE-ACCESS.md') payloads[name] = Buffer.from('Source access for the pinned Electron runtime.\n');
    fs.writeFileSync(path.join(directory, name), payloads[name]);
  }
  const asarSha256 = hash('Accepted Mac application archive');
  const message = createEndorsement({ sha, version, asarSha256, pkg: sourcePkg }, directory);
  return { names, asarSha256, annotation: { sha: tagObject, tag, object: { type: 'commit', sha }, message } };
}
function fixture(t, { developerId = false, published = false, draft = developerId, newer = false,
  binaryRuntime = false, mac = developerId } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nerdsshell-publication-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const eventPath = path.join(temp, 'event.json'); fs.writeFileSync(eventPath, JSON.stringify({ inputs: { tag } }));
  const env = { RUNNER_TEMP: temp, GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_PATH: eventPath };
  const sourcePkg = mac ? macSource() : binaryRuntime ? runtimeSource() : pkg;
  if (developerId) sourcePkg.publishMacArm64 = 'developer-id';
  const files = { 'package.json': JSON.stringify(sourcePkg), 'package-lock.json': JSON.stringify(lock),
    'CHANGELOG.md': `# Changelog\n\n## ${version} — New fix\n\n- A meaningful fix.\n\n## 2.3.3\n\n- Prior fix.\n`,
    LICENSE: 'The exact source license\n', 'docs/THIRD-PARTY-NOTICES.md': 'The exact source notices\n' };
  const payloads = {
    [`NerdSSHell-${version}-x64-Setup.exe`]: Buffer.from('Accepted Windows installer'),
    [`NerdSSHell-user-manual-${version}.zip`]: Buffer.from('Deterministic tracked manual archive'),
    'LICENSE.txt': Buffer.from(files.LICENSE), 'SBOM.spdx.json': Buffer.from(JSON.stringify(inventory(false, sourcePkg))),
    'SBOM-runtime.spdx.json': Buffer.from(JSON.stringify(inventory(true, sourcePkg))),
    'THIRD-PARTY-NOTICES.md': Buffer.from(files['docs/THIRD-PARTY-NOTICES.md'])
  };
  if (mac) {
    payloads[macImage] = Buffer.from('Accepted ad hoc Mac disk image');
    payloads[macSpdx] = Buffer.from(JSON.stringify(macRuntimeInventory(inventory(true, sourcePkg), sourcePkg)));
  }
  const ciImage = payloads[macImage];
  const owner = developerId ? ownerPayload(temp, sourcePkg, payloads) : null;
  payloads['SHA256SUMS.txt'] = Buffer.from(Object.keys(payloads).sort().map(name => `${hash(payloads[name])}  ${name}\n`).join(''));
  const expected = Object.keys(payloads).sort().map((name, i) => ({ id: 100 + i, name,
    size: payloads[name].length, digest: `sha256:${hash(payloads[name])}`, state: 'uploaded',
    browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${name}` }));
  const state = { runs: Object.keys(WORKFLOWS).map((workflow, i) => run(workflow, i + 1)),
    jobChange: () => {}, tagRef: { ref: `refs/tags/${tag}`, object: { type: 'commit', sha } },
    lineage: { status: 'ahead', merge_base_commit: { sha } }, artifact: artifact(),
    release: published || draft ? { id: 44, tag_name: tag, target_commitish: sha, draft: !published, prerelease: false,
      html_url: `https://github.com/${REPO}/releases/tag/${tag}`, assets: published ? structuredClone(expected) : [] } : null,
    latest: { id: newer ? 99 : published ? 44 : 33, tag_name: newer ? 'v9.0.0' : published ? tag : 'v2.3.3', draft: false, prerelease: false },
    calls: [], uploads: [], downloads: 0, extraReleases: [], payloads, files, expected, downloadedChange: () => {}, macReceiptChange: () => {}, afterRequest: () => {} };
  if (mac) {
    state.macArtifact = { ...artifact(state.runs[0]), id: 11, name: macName };
    state.ciImage = ciImage;
  }
  if (owner) {
    state.owner = owner;
    state.tagRef.object = { type: 'tag', sha: tagObject };
    if (state.release?.draft) state.release.assets = structuredClone(expected.filter(item => owner.names.includes(item.name)));
  }
  async function request(endpoint, options = {}) {
    state.calls.push({ endpoint, ...options }); let result;
    if (endpoint === `${base}/git/ref/tags/${tag}`) result = state.tagRef;
    else if (endpoint === `${base}/git/tags/${state.tagRef?.object.sha}`) result = state.owner?.annotation;
    else if (endpoint === `${base}/commits/${tag}`) result = { sha };
    else if (endpoint === `${base}/git/ref/heads/main`) result = { object: { sha: mainSha } };
    else if (endpoint === `${base}/compare/${sha}...${mainSha}`) result = state.lineage;
    else if (/\/actions\/runs\/\d+$/.test(endpoint)) result = state.runs.find(item => endpoint.endsWith('/' + item.id));
    else if (endpoint === `${base}/releases/tags/${tag}`) result = state.release?.draft ? null : state.release;
    else if (endpoint === `${base}/releases/latest`) result = state.latest;
    else if (options.binary) {
      const item = state.release.assets.find(item => endpoint.endsWith('/' + item.id));
      result = state.payloads[item.name]; if (state.binaryChange) result = state.binaryChange(item, result);
      return result;
    } else if (options.upload) {
      const name = decodeURIComponent(endpoint.split('?name=')[1]); state.uploads.push(name);
      assert.ok(!state.release.assets.some(item => item.name === name), 'Assets must never be overwritten');
      state.release.assets.push({ id: 200 + state.uploads.length, name, state: 'uploaded', size: options.body.length,
        digest: `sha256:${hash(options.body)}`, browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${name}` });
      state.payloads[name] = options.body; result = state.release.assets.at(-1);
    } else if (options.method === 'POST') {
      assert.equal(endpoint, base + '/releases'); assert.ok(state.tagRef, 'Tag must exist before draft creation');
      state.release = { ...options.body, id: 44, html_url: `https://github.com/${REPO}/releases/tag/${tag}`, assets: [] }; result = state.release;
    } else if (options.method === 'PATCH') {
      assert.equal(endpoint, base + '/releases/44'); Object.assign(state.release, options.body); result = state.release;
      if (options.body.make_latest === 'true') state.latest = structuredClone(state.release);
    } else throw new Error('Unexpected test API call: ' + endpoint);
    state.afterRequest(endpoint, options); return structuredClone(result);
  }
  async function list(endpoint, key, options = {}) {
    state.calls.push({ endpoint, key, ...options });
    if (endpoint === base + '/releases') {
      assert.ok(!options.public, 'Public verification must never enumerate private drafts');
      return structuredClone([...(state.release ? [state.release] : []), ...state.extraReleases]);
    }
    if (key === 'workflow_runs') return structuredClone(state.runs.filter(item => endpoint.includes(item.path.split('/').at(-1))));
    if (key === 'jobs') {
      const selected = state.runs.find(item => endpoint.includes(`/runs/${item.id}/`));
      const workflow = selected.path.split('/').at(-1), result = jobs(workflow, selected, mac); state.jobChange(result, workflow); return result;
    }
    if (key === 'artifacts') return structuredClone([state.artifact, state.macArtifact].filter(Boolean));
    if (endpoint === `${base}/releases/${state.release?.id}/assets`) return structuredClone(state.release.assets);
    throw new Error('Unexpected test API list: ' + endpoint);
  }
  const git = args => {
    if (args[0] === 'show') { assert.ok(args[1].startsWith(sha + ':')); return state.files[args[1].slice(sha.length + 1)]; }
    assert.equal(args[0], 'archive'); assert.equal(args[3], sha); assert.equal(args[4], 'docs/wiki');
    fs.writeFileSync(args[2].slice('--output='.length), payloads[`NerdSSHell-user-manual-${version}.zip`]);
  };
  const download = (runId, build, name = 'NerdSSHell-Windows-x64') => {
    state.downloads++;
    if (name === macName) {
      assert.equal(runId, 1);
      const evidence = (name, bytes) => ({ name, size: bytes.length, sha256: hash(bytes) });
      const receipt = { sourceSha: sha, version, platform: 'darwin', arch: 'arm64',
        artifact: evidence(macImage, state.ciImage), runtimeSbom: evidence(macSpdx, payloads[macSpdx]),
        signing: { kind: 'ad-hoc', notarized: false } };
      if (owner) receipt.asarSha256 = owner.asarSha256;
      state.macReceiptChange(receipt);
      fs.writeFileSync(path.join(build, macImage), state.ciImage);
      fs.writeFileSync(path.join(build, macSpdx), payloads[macSpdx]);
      fs.writeFileSync(path.join(build, 'mac-release.json'), JSON.stringify(receipt));
      return;
    }
    assert.equal(runId, 1); fs.mkdirSync(path.join(build, 'dist')); fs.mkdirSync(path.join(build, 'docs'));
    const installer = `NerdSSHell-${version}-x64-Setup.exe`; fs.writeFileSync(path.join(build, 'dist', installer), payloads[installer]);
    fs.writeFileSync(path.join(build, 'dist', 'SHA256.txt'), `Algorithm: SHA256\nHash: ${hash(payloads[installer]).toUpperCase()}\n`);
    fs.writeFileSync(path.join(build, 'package-lock.json'), JSON.stringify(lock, null, 2).replaceAll('\n', '\r\n'));
    for (const name of ['SBOM.spdx.json', 'SBOM-runtime.spdx.json', 'THIRD-PARTY-NOTICES.md']) fs.writeFileSync(path.join(build, 'docs', name), payloads[name]);
    state.downloadedChange(build);
  };
  return { publisher: createPublisher({ client: { request, list }, env, git, download, log: () => {} }), state, temp, env, eventPath };
}
test('publication is generic for strict stable versions and synchronized source/changelog', () => {
  assert.equal(versionFromTag(tag), version); assert.equal(compareVersions('2.10.0', '2.9.9'), 1); assert.equal(compareVersions(version, version), 0);
  for (const bad of ['v1.2', 'v01.2.3', 'v1.2.3-beta', '1.2.3', '../main', 'v1.2.3\n']) assert.throws(() => versionFromTag(bad));
  validateSource(pkg, lock, `## ${version}\n\n- Fix.\n`, tag);
  assert.throws(() => validateSource({ ...pkg, version: '2.3.5' }, lock, `## ${version}\n- Fix.`, tag));
  assert.throws(() => validateSource(pkg, lock, '## 2.3.3\n- Fix.', tag));
  assert.throws(() => validateSource(pkg, lock, '## 2.3.40\n- Wrong version prefix.', tag));
  assert.throws(() => validateSource(pkg, lock, '## 2.3.4-beta\n- Prerelease is not stable.', tag));
  assert.throws(() => validateSource(pkg, { ...lock, version: '2.3.3' }, `## ${version}\n- Fix.`, tag));
});
test('exact-main push runs exclude stale source, fork, PR, unfinished, failed and bad identity', () => {
  validateRun(run(), sha, 'build.yml');
  for (const change of [r => r.head_sha = mainSha, r => r.head_branch = 'fix/test', r => r.event = 'pull_request',
    r => r.head_repository.full_name = 'other/NerdSSHell', r => r.conclusion = 'failure', r => r.status = 'in_progress',
    r => r.path = '.github/workflows/other.yml', r => r.id = '1', r => r.run_attempt = 0]) {
    const candidate = run(); change(candidate); assert.throws(() => validateRun(candidate, sha, 'build.yml'));
  }
});
test('latest exact-source workflow attempt must pass; earlier success cannot hide failed/incomplete reruns', () => {
  const runs = Object.keys(WORKFLOWS).map((workflow, i) => run(workflow, i + 1)); selectRuns(runs, sha);
  assert.throws(() => selectRuns(runs.slice(0, 2), sha));
  for (const extra of [{ ...runs[0], id: 5, conclusion: 'failure' }, { ...runs[0], id: 5, status: 'in_progress' }])
    assert.throws(() => selectRuns([...runs, extra], sha));
});
test('workflow success requires every concrete Windows/security/CodeQL job from exact run attempt', () => {
  for (const workflow of Object.keys(WORKFLOWS)) {
    const selected = run(workflow); validateJobs(jobs(workflow, selected), workflow, selected);
    for (const change of [list => list.pop(), list => list[0].conclusion = 'skipped', list => list[0].status = 'in_progress',
      list => list[0].run_id++, list => list[0].run_attempt++, list => list.push(list[0])]) {
      const candidate = jobs(workflow, selected); change(candidate); assert.throws(() => validateJobs(candidate, workflow, selected));
    }
  }
});
test('Windows artifact must be unexpired exact-source and newer than accepted run attempt', () => {
  validateArtifact(artifact(), run());
  for (const change of [a => a.expired = true, a => a.workflow_run.head_sha = mainSha, a => a.workflow_run.id = 99,
    a => a.workflow_run.head_branch = 'feature', a => a.created_at = '2026-10-13T00:00:00Z', a => a.size_in_bytes = 0]) {
    const candidate = artifact(); change(candidate); assert.throws(() => validateArtifact(candidate, run()));
  }
});
test('inventories bind full and runtime package/version sets to exact tagged lockfile', () => {
  validateInventory(JSON.stringify(inventory(false)), version, lock, false); validateInventory(JSON.stringify(inventory(true)), version, lock, true);
  assert.throws(() => validateInventory(JSON.stringify(inventory(false)), version, lock, true));
  const changed = inventory(false); changed.packages[1].versionInfo = '9.0.0';
  assert.throws(() => validateInventory(JSON.stringify(changed), version, lock, false));
});
test('both inventories identify the official binary runtime separately from its npm launcher', () => {
  const metadata = runtimeSource(), binary = runtimePackage(metadata);
  assert.equal(binary.versionInfo, '45.3.3');
  assert.equal(binary.downloadLocation, 'https://github.com/electron/electron/releases/download/v45.3.3/electron-v45.3.3-win32-x64.zip');
  assert.deepEqual(binary.checksums, [{ algorithm: 'SHA256', checksumValue: 'a'.repeat(64) }]);
  assert.ok(binary.sourceInfo.includes('Node.js 24.22.3') && binary.sourceInfo.includes('npm electron@45.3.2'));
  for (const runtime of [false, true]) {
    const doc = inventory(runtime, metadata);
    validateInventory(JSON.stringify(doc), version, lock, runtime, metadata);
    assert.throws(() => validateInventory(JSON.stringify(doc), version, lock, runtime));
    assert.throws(() => validateInventory(JSON.stringify(inventory(runtime)), version, lock, runtime, metadata));
    assert.throws(() => addRuntime(doc, metadata), /already inventoried/);
  }
});
test('publisher rejects altered, duplicate or unbound binary provenance', () => {
  const metadata = runtimeSource();
  const changes = [
    doc => doc.packages.at(-1).versionInfo = '45.3.2',
    doc => doc.packages.at(-1).downloadLocation = 'https://untrusted.example/electron.zip',
    doc => doc.packages.at(-1).checksums[0].checksumValue = 'c'.repeat(64),
    doc => doc.packages.at(-1).checksums[0].algorithm = 'SHA1',
    doc => doc.packages.at(-1).sourceInfo = 'A different embedded Node version or executable',
    doc => doc.packages.at(-1).SPDXID += '-substituted',
    doc => doc.packages.push(structuredClone(doc.packages.at(-1))),
    doc => doc.relationships = [],
    doc => doc.relationships.push(structuredClone(doc.relationships.at(-1))),
    doc => doc.relationships.at(-1).spdxElementId = 'SPDXRef-Foreign-Application'
  ];
  for (const runtime of [false, true]) for (const change of changes) {
    const doc = inventory(runtime, metadata); change(doc);
    assert.throws(() => validateInventory(JSON.stringify(doc), version, lock, runtime, metadata));
  }
});
test('explicit runtime metadata cannot omit hashes or disagree with the builder version', () => {
  const changes = [
    metadata => delete metadata.electronRuntime,
    metadata => metadata.build.electronVersion = '45.3.2',
    metadata => metadata.electronRuntime.version = '45.3.3-beta.1',
    metadata => metadata.electronRuntime.node = '24.22.3-rc.1',
    metadata => metadata.electronRuntime.chrome = '156.0.8078',
    metadata => metadata.electronRuntime.executableSha256 = 'not a checksum',
    metadata => metadata.devDependencies.electron = '^45.3.2',
    metadata => delete metadata.build.electronDownload.checksums['electron-v45.3.3-win32-x64.zip'],
    metadata => metadata.build.electronDownload.checksums['electron-v45.3.3-win32-x64.zip'] = 'A'.repeat(64)
  ];
  for (const change of changes) {
    const metadata = runtimeSource(); change(metadata);
    assert.throws(() => validateSource(metadata, lock, `## ${version}\n\n- Fix.\n`, tag));
  }
  assert.equal(runtimePackage(pkg), null, 'Historical tags retain their original inventory contract');
});
test('runtime publication accepts canonical inventories and refuses substituted bytes before draft creation', async t => {
  {
    const { publisher, state } = fixture(t, { binaryRuntime: true });
    await publisher.prepare(); await publisher.publish();
    assert.equal(state.release?.draft, false, 'Canonical runtime inventory survives preparation, publication and public byte verification');
  }
  {
    const { publisher, state } = fixture(t, { binaryRuntime: true });
    state.downloadedChange = directory => {
      const doc = inventory(true, runtimeSource()); doc.packages.at(-1).checksums[0].checksumValue = 'f'.repeat(64);
      fs.writeFileSync(path.join(directory, 'docs', 'SBOM-runtime.spdx.json'), JSON.stringify(doc));
    };
    await assert.rejects(publisher.prepare());
    assert.equal(state.release, null, 'Runtime substitution cannot create a release draft');
    assert.ok(state.calls.every(call => !call.method), 'Runtime substitution performs no release write');
  }
});
test('dual-platform publication includes the exact-source Mac preview and architecture-specific inventory', async t => {
  const { publisher, state } = fixture(t, { mac: true });
  await publisher.prepare();
  await publisher.publish();
  assert.equal(state.release.draft, false);
  assert.equal(state.release.assets.length, 9);
  assert.equal(state.uploads.filter(name => name === macImage).length, 1);
  assert.ok(state.uploads.includes(macSpdx));
  assert.match(state.release.body, /Apple Silicon Mac preview/);
  assert.match(state.release.body, /ad hoc signed and has no Apple notarization/);
  assert.match(state.release.body, /Windows installer is \*\*unsigned\*\*/);
});
test('a missing, foreign, mislabeled or modified Mac preview cannot create a release draft', async t => {
  const cases = [
    state => { delete state.macArtifact; },
    state => { state.jobChange = list => { if (list.at(-1).name === 'macos') list.pop(); }; },
    state => { state.jobChange = list => { if (list.at(-1).name === 'macos') list.at(-1).conclusion = 'failure'; }; },
    state => { state.macArtifact.workflow_run.head_sha = mainSha; },
    state => { state.macArtifact.expired = true; },
    state => { state.macReceiptChange = receipt => { receipt.sourceSha = mainSha; }; },
    state => { state.macReceiptChange = receipt => { receipt.signing.notarized = true; }; },
    state => { state.macReceiptChange = receipt => { receipt.artifact.sha256 = 'f'.repeat(64); }; },
    state => { state.payloads[macSpdx] = state.payloads['SBOM-runtime.spdx.json']; }
  ];
  for (const change of cases) {
    const { publisher, state } = fixture(t, { mac: true });
    change(state);
    await assert.rejects(publisher.prepare());
    assert.equal(state.release, null);
    assert.ok(state.calls.every(call => !call.method), 'Rejected candidate performs no release writes');
  }
});
test('Mac preview evidence is revalidated at publication', async t => {
  const { publisher, state } = fixture(t, { mac: true });
  await publisher.prepare();
  state.macArtifact.id++;
  await assert.rejects(publisher.publish(), /changed after preparation/);
  assert.equal(state.release, null);
});
test('Developer ID publication preserves all five approved draft assets and publishes their exact bytes', async t => {
  const { publisher, state, temp } = fixture(t, { developerId: true });
  const approved = structuredClone(state.release.assets);
  const checksums = state.payloads['SHA256SUMS.txt'];
  assert.equal(approved.length, 5);
  assert.notDeepEqual(state.ciImage, state.payloads[macImage]);
  await publisher.prepare();
  assert.ok(state.calls.some(call => call.endpoint === `${base}/git/tags/${tagObject}`));
  assert.equal(state.downloads, 2, 'Both accepted CI artifacts are still required');
  assert.ok(state.calls.every(call => !call.method));
  for (const item of approved) {
    assert.ok(state.calls.some(call => call.binary && !call.public && call.endpoint === `${base}/releases/assets/${item.id}`));
    assert.deepEqual(fs.readFileSync(path.join(temp, 'consumer-release', item.name)), state.payloads[item.name]);
  }
  await publisher.publish();
  assert.equal(state.release.id, 44);
  assert.equal(state.release.target_commitish, sha);
  assert.equal(state.release.draft, false);
  assert.equal(state.release.assets.length, 13);
  assert.deepEqual(state.uploads.sort(), state.expected.map(item => item.name).filter(name => !state.owner.names.includes(name)));
  assert.ok(!state.calls.some(call => call.method === 'POST' && !call.upload), 'No replacement draft is created');
  assert.deepEqual(state.payloads['SHA256SUMS.txt'], checksums);
  for (const item of approved) {
    assert.deepEqual(state.release.assets.find(asset => asset.name === item.name), item);
    assert.ok(state.calls.some(call => call.binary && call.public && call.endpoint === `${base}/releases/assets/${item.id}`));
  }
  assert.match(state.release.body, /Developer ID/);
  assert.match(state.release.body, /notari/i);
  assert.match(state.release.body, /Windows installer is \*\*unsigned\*\*/);
});
test('published Developer ID retry checks public assets without CI, uploads or release writes', async t => {
  const { publisher, state } = fixture(t, { developerId: true, published: true, newer: true });
  const previous = structuredClone(state.release);
  state.runs = [];
  await publisher.prepare();
  await publisher.publish();
  assert.deepEqual(state.release, previous);
  assert.equal(state.latest.id, 99);
  assert.equal(state.downloads, 0);
  assert.ok(state.calls.every(call => !call.method && !call.endpoint.includes('/actions/')));
  for (const item of previous.assets) {
    assert.ok(state.calls.some(call => call.binary && call.public && call.endpoint === `${base}/releases/assets/${item.id}`));
  }
});
test('historical Windows and Mac preview tags still verify without a Developer ID endorsement', async t => {
  for (const mac of [false, true]) {
    const { publisher, state } = fixture(t, { mac, published: true });
    state.tagRef.object = { type: 'tag', sha: tagObject };
    const previous = structuredClone(state.release);
    await publisher.prepare();
    await publisher.publish();
    assert.deepEqual(state.release, previous);
    assert.equal(state.release.assets.length, mac ? 9 : 7);
    assert.ok(state.calls.every(call => !call.method && call.endpoint !== `${base}/git/tags/${tagObject}`));
  }
});
test('annotated tag creation accepts the tag SHA or peeled commit and rejects a different push target', async t => {
  const { publisher, env, eventPath } = fixture(t, { developerId: true });
  env.GITHUB_EVENT_NAME = 'push';
  env.GITHUB_REF = `refs/tags/${tag}`;
  for (const after of [tagObject, sha, mainSha]) {
    fs.writeFileSync(eventPath, JSON.stringify({ ref: env.GITHUB_REF, created: true, deleted: false, after }));
    if (after === mainSha) await assert.rejects(publisher.context());
    else {
      const source = await publisher.context();
      assert.equal(source.sha, sha);
      assert.equal(source.tagObject, tagObject);
    }
  }
});
async function rejectDeveloperId(t, cases, { published = false, prepared = false } = {}) {
  for (const [reason, change] of Object.entries(cases)) {
    const { publisher, state } = fixture(t, { developerId: true, published });
    if (prepared) await publisher.prepare();
    change(state);
    const previous = structuredClone(state.release);
    await assert.rejects(prepared ? publisher.publish() : publisher.prepare(), reason);
    assert.deepEqual(state.release, previous, reason);
    assert.ok(state.calls.every(call => !call.method), reason + ' must fail before any mutation');
  }
}
test('Developer ID publication requires a direct annotated tag binding this exact source and payload', async t => {
  await rejectDeveloperId(t, {
    missingRef: s => { s.tagRef = null; },
    invalidObjectType: s => { s.tagRef.object.type = 'tree'; },
    lightweight: s => { s.tagRef.object = { type: 'commit', sha }; },
    missingAnnotation: s => { s.owner.annotation = null; },
    wrongObject: s => { s.owner.annotation.sha = mainSha; },
    wrongTag: s => { s.owner.annotation.tag = 'v2.3.5'; },
    nestedTag: s => { s.owner.annotation.object.type = 'tag'; },
    wrongCommit: s => { s.owner.annotation.object.sha = mainSha; },
    wrongSource: s => { s.owner.annotation.message = s.owner.annotation.message.replace(sha, mainSha); },
    extraText: s => { s.owner.annotation.message += 'unapproved text'; },
    alteredImageHash: s => {
      s.owner.annotation.message = s.owner.annotation.message.replace(hash(s.payloads[macImage]), '0'.repeat(64));
    }
  });
});
test('Developer ID drafts reject missing, conflicting, duplicate and substituted owner assets', async t => {
  await rejectDeveloperId(t, {
    missingDraft: s => { s.release = null; },
    wrongTarget: s => { s.release.target_commitish = mainSha; },
    prerelease: s => { s.release.prerelease = true; },
    branchTarget: s => { s.release.target_commitish = 'main'; },
    duplicateDraft: s => { s.extraReleases.push({ ...structuredClone(s.release), id: 45 }); },
    missingImage: s => { s.release.assets = s.release.assets.filter(item => item.name !== macImage); },
    missingSupplement: s => { s.release.assets = s.release.assets.filter(item => item.name !== 'SOURCE-ACCESS.md'); },
    unexpectedAsset: s => { s.release.assets.push({ ...s.release.assets[0], id: 150, name: 'extra.txt' }); },
    duplicateAsset: s => { s.release.assets.push({ ...s.release.assets[0], id: 150 }); },
    duplicateId: s => { s.release.assets[1].id = s.release.assets[0].id; },
    partialUpload: s => { s.release.assets[0].state = 'new'; },
    wrongSize: s => { s.release.assets[0].size++; },
    wrongDigest: s => { s.release.assets[0].digest = 'sha256:' + 'f'.repeat(64); },
    shortDownload: s => { s.binaryChange = (item, bytes) => item.name === macImage ? bytes.subarray(1) : bytes; },
    sameSizeSubstitution: s => {
      s.binaryChange = (item, bytes) => item.name === 'SOURCE-ACCESS.md' ? Buffer.alloc(bytes.length) : bytes;
    }
  });
});
test('Developer ID publication requires matching CI archive evidence and never substitutes the ad hoc image', async t => {
  await rejectDeveloperId(t, {
    missingArtifact: s => { delete s.macArtifact; },
    staleArtifact: s => { s.macArtifact.workflow_run.head_sha = mainSha; },
    wrongCiSource: s => { s.macReceiptChange = receipt => { receipt.sourceSha = mainSha; }; },
    missingArchiveDigest: s => { s.macReceiptChange = receipt => { delete receipt.asarSha256; }; },
    differentArchive: s => { s.macReceiptChange = receipt => { receipt.asarSha256 = hash('Different application'); }; },
    identicalImage: s => { s.ciImage = s.payloads[macImage]; }
  });
});
test('Developer ID publication requires the original draft, owner assets and immutable tag after preparation', async t => {
  await rejectDeveloperId(t, {
    lostDraft: s => { s.release = null; },
    replacedDraft: s => { s.release.id = 45; },
    replacedAsset: s => { s.release.assets[0].id = 151; },
    replacedCiArtifact: s => { s.macArtifact.id++; },
    removedAsset: s => { s.release.assets.pop(); },
    movedTag: s => { s.tagRef.object.sha = s.owner.annotation.sha = '4'.repeat(40); }
  }, { prepared: true });
});
test('a published Developer ID substitution fails even if release metadata and checksums also change', async t => {
  await rejectDeveloperId(t, {
    substitutedImage: s => {
      const replace = (name, bytes) => {
        s.payloads[name] = bytes;
        Object.assign(s.release.assets.find(item => item.name === name), { size: bytes.length, digest: 'sha256:' + hash(bytes) });
      };
      const original = hash(s.payloads[macImage]);
      replace(macImage, s.ciImage);
      replace('SHA256SUMS.txt', Buffer.from(s.payloads['SHA256SUMS.txt'].toString().replace(original, hash(s.ciImage))));
    }
  }, { published: true });
});
test('release assets reject replacements, duplicates and unexpected draft files', () => {
  const expected = [{ name: 'installer.exe', size: 42, sha256: 'a'.repeat(64) }];
  const asset = { id: 1, name: 'installer.exe', size: 42, digest: 'sha256:' + 'a'.repeat(64), state: 'uploaded' };
  validateAssets([asset], expected); validateAssets([], expected, true);
  for (const change of [a => a.name = 'other.exe', a => a.size++, a => a.digest = null, a => a.state = 'new']) {
    const candidate = { ...asset }; change(candidate); assert.throws(() => validateAssets([candidate], expected, true));
  }
  assert.throws(() => validateAssets([asset, asset], expected)); assert.throws(() => validateAssets([], expected));
});
test('missing owner tag fails before asset download or release mutation', async t => {
  const { publisher, state } = fixture(t); state.tagRef = null; await assert.rejects(publisher.prepare(), /Owner must create/);
  assert.equal(state.downloads, 0); assert.ok(state.calls.every(item => !item.method));
});
test('wrong tag commit fails before publication', async t => {
  const { publisher, state } = fixture(t); state.tagRef.object.sha = mainSha;
  await assert.rejects(publisher.prepare()); assert.equal(state.downloads, 0);
});
test('tag cannot authorize source outside protected main even with successful CI', async t => {
  const { publisher, state } = fixture(t); state.lineage = { status: 'diverged', merge_base_commit: { sha: mainSha } };
  await assert.rejects(publisher.prepare(), /protected-main history/); assert.equal(state.downloads, 0);
});
test('automatic publication accepts owner tag creation; rejects branch push/tag deletion/tag update', async t => {
  const { publisher, env, eventPath } = fixture(t); env.GITHUB_EVENT_NAME = 'push'; env.GITHUB_REF = `refs/tags/${tag}`;
  fs.writeFileSync(eventPath, JSON.stringify({ ref: env.GITHUB_REF, created: true, deleted: false, after: sha })); await publisher.context();
  for (const change of [{ created: false }, { deleted: true }, { ref: 'refs/heads/main' }, { after: mainSha }]) {
    fs.writeFileSync(eventPath, JSON.stringify({ ref: env.GITHUB_REF, created: true, deleted: false, after: sha, ...change }));
    await assert.rejects(publisher.context());
  }
});
test('missing/incomplete/skipped CI prevents accepted artifact download', async t => {
  for (const change of [s => s.runs.pop(), s => s.runs[1].status = 'in_progress', s => s.jobChange = list => list[0].conclusion = 'skipped']) {
    const { publisher, state } = fixture(t); change(state); await assert.rejects(publisher.prepare());
    assert.equal(state.downloads, 0); assert.equal(state.release, null);
  }
});
test('expired/stale artifact or stale lock/installer/inventory bytes fail before draft creation', async t => {
  for (const change of [s => s.artifact.expired = true, s => s.artifact.created_at = '2026-10-13T00:00:00Z',
    s => s.downloadedChange = build => fs.writeFileSync(path.join(build, 'package-lock.json'), '{}'),
    s => s.downloadedChange = build => fs.appendFileSync(path.join(build, 'dist', `NerdSSHell-${version}-x64-Setup.exe`), 'tamper'),
    s => s.downloadedChange = build => fs.writeFileSync(path.join(build, 'docs', 'SBOM-runtime.spdx.json'), JSON.stringify(inventory(false)))]) {
    const { publisher, state } = fixture(t); change(state); await assert.rejects(publisher.prepare()); assert.equal(state.release, null);
  }
});
test('new publication copies accepted installer, uploads seven assets, publishes and verifies public latest', async t => {
  const { publisher, state } = fixture(t); await publisher.prepare(); await publisher.publish();
  assert.equal(state.downloads, 1); assert.equal(state.uploads.length, 7); assert.equal(state.release.draft, false);
  assert.equal(state.release.make_latest, 'true'); assert.equal(state.release.target_commitish, sha);
  const creates = state.calls.filter(item => item.method === 'POST' && !item.upload);
  assert.equal(creates.length, 1); assert.equal(creates[0].body.draft, true); assert.equal(creates[0].body.make_latest, 'false');
  assert.ok(state.calls.every(item => !/\/git\//.test(item.endpoint) || !item.method));
  assert.ok(state.calls.some(item => item.public && item.endpoint.endsWith('/releases/latest')));
  assert.ok(state.calls.some(item => item.endpoint === base + '/releases' && !item.method), 'Newly created draft is discovered through the collection');
});
test('draft retry preserves identical existing asset IDs and uploads only missing files', async t => {
  const { publisher, state } = fixture(t, { draft: true }); state.release.assets = [structuredClone(state.expected[0])];
  const priorId = state.release.assets[0].id; await publisher.prepare(); await publisher.publish();
  assert.equal(state.uploads.length, 6); assert.equal(state.release.assets[0].id, priorId); assert.equal(state.release.draft, false);
  assert.equal(state.release.id, 44); assert.ok(!state.calls.some(item => item.method === 'POST' && !item.upload), 'Existing draft is never recreated');
});
test('authenticated fallback rejects duplicate same-tag drafts before build or release mutation', async t => {
  const { publisher, state } = fixture(t, { draft: true });
  state.extraReleases = [{ ...structuredClone(state.release), id: 45 }];
  await assert.rejects(publisher.prepare(), /Ambiguous releases/); assert.equal(state.downloads, 0);
  assert.ok(state.calls.every(item => !item.method)); assert.equal(state.release.id, 44);
});
test('discovered draft with conflicting or invalid target is refused before artifact download or uploads', async t => {
  for (const target of [mainSha, '', null, {}, 'main\n']) {
    const { publisher, state } = fixture(t, { draft: true }); state.release.target_commitish = target;
    await assert.rejects(publisher.prepare(), /Release source differs|Invalid release target/);
    assert.equal(state.downloads, 0); assert.equal(state.uploads.length, 0); assert.equal(state.release.draft, true);
    assert.ok(state.calls.every(item => !item.method));
  }
});
test('draft lookup uses authenticated paginated collection when published tag endpoint returns404', async () => {
  const calls = [], draft = { id: 44, tag_name: tag, draft: true, prerelease: false, target_commitish: sha };
  const client = createClient({ token: 'fixture-token', fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    if (new URL(url).pathname.endsWith('/releases/tags/' + tag)) return new Response('{}', { status: 404 });
    assert.equal(new URL(url).pathname, base + '/releases');
    assert.equal(new URL(url).searchParams.get('per_page'), '100');
    const page = new URL(url).searchParams.get('page');
    const releases = page === '1' ? Array.from({ length: 100 }, (_, index) => ({ id: index + 100, tag_name: 'v0.0.' + index })) : [draft];
    return new Response(JSON.stringify(releases));
  } });
  assert.deepEqual(await findRelease(client, tag), draft); assert.equal(calls.length, 3);
  assert.deepEqual(calls.slice(1).map(item => item.url.searchParams.get('page')), ['1', '2']);
  assert.ok(calls.every(item => item.options.headers.Authorization === 'Bearer fixture-token' && item.options.method === 'GET'));
  calls.length = 0;
  assert.equal(await findRelease(client, tag, true), null); assert.equal(calls.length, 1);
  assert.equal(calls[0].options.headers.Authorization, undefined, 'Public lookup has no credentials or draft fallback');
});
test('same-tag ambiguity across collection pages is rejected rather than choosing first draft', async () => {
  const draft = { id: 44, tag_name: tag, draft: true, prerelease: false, target_commitish: sha };
  const client = createClient({ token: 'fixture-token', fetchImpl: async url => {
    const request = new URL(url);
    if (request.pathname.endsWith('/releases/tags/' + tag)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(request.searchParams.get('page') === '1'
      ? [draft, ...Array.from({ length: 99 }, (_, index) => ({ id: index + 100, tag_name: 'v0.0.' + index }))]
      : [{ ...draft, id: 45 }]));
  } });
  await assert.rejects(findRelease(client, tag), /Ambiguous releases/);
});
test('public verification cannot accept a draft even if an endpoint incorrectly exposes one', async () => {
  let listed = false;
  const client = { request: async () => ({ id: 44, tag_name: tag, draft: true, prerelease: false }), list: async () => { listed = true; return []; } };
  await assert.rejects(findRelease(client, tag, true), /Drafts cannot satisfy public/); assert.equal(listed, false);
});
test('draft retry publishes canonical version/changelog/evidence notes instead of stale draft metadata', async t => {
  const { publisher, state } = fixture(t, { draft: true });
  state.release.name = 'v9.0.0'; state.release.body = 'Wrong version and stale validation';
  await publisher.prepare(); await publisher.publish();
  assert.equal(state.release.name, tag); assert.match(state.release.body, /A meaningful fix/);
  assert.match(state.release.body, new RegExp(sha)); assert.match(state.release.body, /actions\/runs\/1/);
});
test('changed prepared release notes cannot be published', async t => {
  const { publisher, state, temp } = fixture(t); await publisher.prepare();
  fs.appendFileSync(path.join(temp, 'release-notes.md'), '\nUnreviewed metadata mutation');
  await assert.rejects(publisher.publish(), /release notes changed/); assert.equal(state.release, null);
});
test('changed draft asset fails before upload/publication and remains draft', async t => {
  const { publisher, state } = fixture(t, { draft: true }); await publisher.prepare();
  state.release.assets = [{ ...state.expected[0], digest: 'sha256:' + '0'.repeat(64) }];
  await assert.rejects(publisher.publish(), /SHA-256 differs/); assert.equal(state.uploads.length, 0); assert.equal(state.release.draft, true);
});
test('published retry verifies remote bytes without build, upload, retarget or latest changes', async t => {
  const { publisher, state } = fixture(t, { published: true, newer: true }); const before = structuredClone(state.release);
  state.runs = []; await publisher.prepare(); await publisher.publish(); assert.equal(state.downloads, 0);
  assert.equal(state.uploads.length, 0); assert.deepEqual(state.release, before);
  assert.ok(state.calls.every(item => !item.method && !item.endpoint.includes('/actions/')));
  assert.ok(state.calls.some(item => item.public && item.binary));
});
test('published retry rejects corrupted bytes even when metadata digest looks correct', async t => {
  const { publisher, state } = fixture(t, { published: true }); state.binaryChange = (item, bytes) => Buffer.concat([bytes, Buffer.from('tamper')]);
  await assert.rejects(publisher.prepare(), /download size differs/); assert.ok(state.calls.every(item => !item.method));
});
test('published checksum manifest must match all six payloads, including inventories', async t => {
  const { publisher, state } = fixture(t, { published: true }); const name = 'SHA256SUMS.txt';
  state.payloads[name] = Buffer.from(state.payloads[name].toString().replace(/^[0-9a-f]{64}/, '0'.repeat(64)));
  state.release.assets.find(item => item.name === name).digest = `sha256:${hash(state.payloads[name])}`;
  await assert.rejects(publisher.prepare(), /manifest does not match/);
});
test('older unpublished recovery cannot replace a newer public latest', async t => {
  const { publisher, state } = fixture(t, { newer: true }); await publisher.prepare(); await publisher.publish();
  assert.equal(state.release.make_latest, 'false'); assert.equal(state.latest.id, 99);
});
test('CI rerun/tag move after preparation prevents draft mutation', async t => {
  for (const change of [s => s.runs[0].run_attempt++, s => s.tagRef.object.sha = mainSha]) {
    const { publisher, state } = fixture(t); await publisher.prepare(); change(state); await assert.rejects(publisher.publish());
    assert.equal(state.release, null); assert.equal(state.uploads.length, 0);
  }
});
test('draft payload download failure leaves draft without publication', async t => {
  const { publisher, state } = fixture(t); await publisher.prepare();
  state.binaryChange = (item, bytes) => Buffer.concat([bytes, Buffer.from('tamper')]); await assert.rejects(publisher.publish());
  assert.equal(state.release.draft, true); assert.ok(!state.calls.some(item => item.method === 'PATCH'));
});
test('API failure retains actionable ruleset errors/request ID and redacts token', async () => {
  const token = 'fixture-secret-token';
  const client = createClient({ token, fetchImpl: async () => new Response(JSON.stringify({ message: 'Repository rule violations',
    errors: [{ resource: 'Reference', code: 'creation_restricted', message: `Protected tag denied ${token}` }],
    documentation_url: 'https://docs.github.com/rest', authorization: token }),
    { status: 422, headers: { 'x-github-request-id': 'fixture-request' } }) });
  await assert.rejects(client.request(base + '/releases', { method: 'POST', body: { draft: true } }), error => {
    assert.match(error.message, /HTTP 422/); assert.match(error.message, /creation_restricted/);
    assert.match(error.message, /fixture-request/); assert.match(error.message, /documentation_url/);
    assert.ok(!error.message.includes(token)); return true;
  });
});
test('client forbids ref/destructive writes and never sends token to public verification/CDN', async () => {
  const calls = [], client = createClient({ token: 'fixture-token', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (new URL(url).origin === 'https://api.github.com') return new Response(null,
      { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/fixture?signature=safe' } });
    return new Response('asset');
  } });
  for (const options of [{ method: 'POST' }, { method: 'PATCH' }, { method: 'DELETE' }])
    await assert.rejects(client.request(base + '/git/refs/tags/' + tag, options), /forbidden/);
  await assert.rejects(client.request('/repos/other/NerdSSHell/releases'), /official repository/);
  assert.equal((await client.request(base + '/releases/assets/1', { binary: true })).toString(), 'asset');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-token'); assert.equal(calls[1].options.headers, undefined);
  await client.request(base + '/releases/assets/1', { binary: true, public: true });
  assert.equal(calls[2].options.headers.Authorization, undefined);
});
