'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHash } = require('node:crypto'), { EventEmitter } = require('node:events'), { PassThrough, Writable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { armUpdate, validatePlan, bootstrap, cleanupOwned } = require('../src/update-handoff.cjs');
const { verifyRecoveryLayout } = require('../scripts/Verify-Packaged.cjs');
function fixture(t) {
  const stage = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-update-'));
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nerdsshell-handoff-test-'));
  const install = path.join(home, 'owned installation'); fs.mkdirSync(install);
  const executablePath = path.join(install, 'NerdSSHell.exe'), userDataDirectory = path.join(home, 'owned data');
  fs.mkdirSync(userDataDirectory); fs.writeFileSync(path.join(userDataDirectory, 'sentinel'), 'owned synthetic data');
  fs.writeFileSync(executablePath, 'MZ fixture application');
  const bytes = Buffer.from('MZ fixture installer'), installerPath = path.join(stage, 'NerdSSHell-1.2.3-x64-Setup.exe'); fs.writeFileSync(installerPath, bytes);
  const plan = { stageDirectory: stage, installerPath, targetVersion: '1.2.3', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), executablePath, userDataDirectory, parentPid: 1001 };
  t.after(() => { for (const directory of [stage, home]) fs.rmSync(directory, { recursive: true, force: true }); });
  return { plan, stage, home };
}
function launcher(f, { ready = true, readyLine, ack = true, closeOnCancel = true, closedEarly = false } = {}) {
  const commands = [], calls = []; let child;
  const execute = (file, args, options) => {
    calls.push({ file, args, options }); const nonce = JSON.parse(fs.readFileSync(path.join(f.stage, 'update-manifest.json'))).nonce;
    child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.unref = () => { child.unreferenced = true; };
    child.stdin = new Writable({ write(bytes, encoding, done) {
      const command = bytes.toString().trim(); commands.push(command);
      if (command === 'GO ' + nonce && ack) queueMicrotask(() => child.stdout.write('GO ' + nonce + '\n'));
      if (command === 'CANCEL ' + nonce && closeOnCancel) queueMicrotask(() => { child.stdout.write('CANCEL ' + nonce + '\n'); child.emit('close', 0); });
      done();
    }, destroy(error, done) { queueMicrotask(() => child.emit('close', 1)); done(error); } });
    queueMicrotask(() => { if (closedEarly) child.emit('close', 1); else if (ready) child.stdout.write((readyLine || 'READY ' + nonce) + '\n'); });
    return child;
  };
  return { execute, commands, calls, get child() { return child; } };
}
test('validated plan binds a direct temporary stage, strict release asset and original explicit data override', t => {
  const f = fixture(t), value = validatePlan(f.plan); assert.equal(value.manifest.installerPath, fs.realpathSync.native(f.plan.installerPath)); assert.equal(value.manifest.userDataDirectory, fs.realpathSync.native(f.plan.userDataDirectory));
  assert.equal(value.manifest.parentPid, 1001); assert.equal(value.installer.size, BigInt(f.plan.size));
  const defaultData = validatePlan({ ...f.plan, userDataDirectory: undefined }); assert.equal(Object.hasOwn(defaultData.manifest, 'userDataDirectory'), false);
});
test('version, checksum, size, PID and path ambiguities are rejected before any process is launched', t => {
  const f = fixture(t);
  for (const patch of [{ targetVersion: '1.2.3-beta' }, { targetVersion: '01.2.3' }, { targetVersion: '65536.2.3' }, { sha256: 'a'.repeat(64).toUpperCase() }, { size: 0 }, { size: 536870913 }, { parentPid: 0 }, { parentPid: 1.5 }, { stageDirectory: f.home }, { executablePath: 'relative.exe' }, { executablePath: f.plan.executablePath + '\n' }, { userDataDirectory: path.join(f.home, 'missing') }]) assert.throws(() => validatePlan({ ...f.plan, ...patch }));
  const nested = path.join(f.stage, 'nested'); fs.mkdirSync(nested); assert.throws(() => validatePlan({ ...f.plan, stageDirectory: nested }));
  const wrong = path.join(f.stage, 'other.exe'); fs.copyFileSync(f.plan.installerPath, wrong); assert.throws(() => validatePlan({ ...f.plan, installerPath: wrong }));
});
test('hardlinked installer and junction/symlink stage or explicit data are refused', t => {
  const f = fixture(t), link = path.join(f.home, 'hardlink'); fs.linkSync(f.plan.installerPath, link); assert.throws(() => validatePlan(f.plan)); fs.unlinkSync(link);
  const alias = path.join(f.home, 'alias'); fs.symlinkSync(f.stage, alias, process.platform === 'win32' ? 'junction' : 'dir'); assert.throws(() => validatePlan({ ...f.plan, stageDirectory: alias }));
  assert.throws(() => validatePlan({ ...f.plan, userDataDirectory: alias }));
});
test('explicit user data cannot be silently destroyed by installing into its directory or cleaning its stage', t => {
  const f = fixture(t), nestedData = path.join(path.dirname(f.plan.executablePath), 'nested user data'); fs.mkdirSync(nestedData);
  for (const userDataDirectory of [path.dirname(f.plan.executablePath), nestedData, f.stage, path.dirname(f.stage)]) assert.throws(() => validatePlan({ ...f.plan, userDataDirectory }));
});
test('helper bootstrap binds exact source checksum and literal paths, without policy override or shell execution', () => {
  const root = path.resolve("fixture's directory"), text = bootstrap(path.join(root, 'runner.ps1'), path.join(root, 'manifest.json'), 'a'.repeat(64), 'b'.repeat(64));
  assert.match(text, /fixture''s directory/); assert.match(text, /ComputeHash/); assert.match(text, /ScriptBlock/); assert.doesNotMatch(text, /ExecutionPolicy|cmd\.exe|Invoke-Expression/i);
  assert.throws(() => bootstrap('relative', path.join(root, 'manifest'), 'a'.repeat(64))); assert.throws(() => bootstrap(path.join(root, 'runner'), path.join(root, 'manifest'), 'bad'));
});
test('handoff hash mismatch and occupied fixed helper name fail closed without launch', async t => {
  const f = fixture(t), l = launcher(f); fs.writeFileSync(f.plan.installerPath, 'MZ different content'); await assert.rejects(armUpdate(f.plan, { platform: 'win32', execute: l.execute })); assert.equal(l.calls.length, 0);
  const g = fixture(t), m = launcher(g); fs.writeFileSync(path.join(g.stage, 'update-runner.ps1'), 'unowned'); await assert.rejects(armUpdate(g.plan, { platform: 'win32', execute: m.execute })); assert.equal(m.calls.length, 0); assert.equal(fs.readFileSync(path.join(g.stage, 'update-runner.ps1'), 'utf8'), 'unowned');
});
test('READY never implies GO: cancellation is acknowledged, leaves synthetic user data untouched and removes only owned stage files', async t => {
  const f = fixture(t), l = launcher(f); const handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 50 }); assert.equal(l.commands.length, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(f.stage, 'update-manifest.json')));
  for (const name of ['stageIdentity','installerIdentity','runnerIdentity','manifestIdentity']) assert.match(manifest[name], /^\d+:\d+:\d+$/);
  assert.equal(l.calls[0].options.detached, false); assert.equal(l.calls[0].options.windowsHide, true); assert.equal(l.calls[0].options.shell, false); assert.deepEqual(l.calls[0].args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  await handle.cancel(); assert.equal(l.commands.length, 1); assert.match(l.commands[0], /^CANCEL /); assert.equal(fs.existsSync(f.stage), false); assert.equal(fs.readFileSync(path.join(f.plan.userDataDirectory, 'sentinel'), 'utf8'), 'owned synthetic data'); await assert.rejects(handle.release());
});
test('awaited GO is nonce bound, leaves control channel open, and remains cancellable before actual parent exit', async t => {
  const f = fixture(t), l = launcher(f), handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 50 }); await handle.release(); assert.match(l.commands[0], /^GO /); assert.equal(l.child.stdin.writableEnded, false); assert.equal(l.child.unreferenced, true); await assert.rejects(handle.release());
  await handle.cancel(); assert.match(l.commands[1], /^CANCEL /); assert.equal(fs.existsSync(f.stage), false);
});
test('unknown/wrong nonce readiness, early helper exit and startup timeout never issue GO', async t => {
  for (const config of [{ readyLine: 'READY wrong-nonce' }, { closedEarly: true }, { ready: false }]) {
    const f = fixture(t), l = launcher(f, config); await assert.rejects(armUpdate(f.plan, { platform: 'win32', execute: l.execute, startupMs: 20 })); await new Promise(resolve => setImmediate(resolve)); assert.equal(l.commands.some(line => line.startsWith('GO ')), false); assert.equal(fs.existsSync(f.stage), true, 'Unconfirmed independent worker state is retained.');
  }
});
test('unacknowledged GO is cancelled so a later unrelated parent quit cannot approve installation', async t => {
  const f = fixture(t), l = launcher(f, { ack: false }), handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 20 }); await assert.rejects(handle.release()); await new Promise(resolve => setImmediate(resolve)); assert.match(l.commands[1], /^CANCEL /); await handle.cancel(); assert.equal(fs.existsSync(f.stage), false);
});
test('cancellation while GO acknowledgement is pending rejects release and uses one explicit cancellation', async t => {
  const f = fixture(t), l = launcher(f, { ack: false }), handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 30 }); const released = handle.release(); const rejected = assert.rejects(released); await handle.cancel(); await rejected; assert.equal(l.commands.filter(line => line.startsWith('CANCEL ')).length, 1);
});
test('cancellation after acknowledged GO and broker exit reaches the independent nonce marker channel', async t => {
  const f = fixture(t), l = launcher(f), handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 80 }); await handle.release(); l.child.emit('close', 0);
  const nonce = JSON.parse(fs.readFileSync(path.join(f.stage, 'update-manifest.json'))).nonce;
  const cancelled = handle.cancel();
  assert.equal(fs.readFileSync(path.join(f.stage, 'update-cancel'), 'ascii'), 'CANCEL ' + nonce + '\n');
  setTimeout(() => fs.writeFileSync(path.join(f.stage, 'update-stopped'), 'STOPPED ' + nonce + '\n'), 10);
  await cancelled; assert.equal(fs.existsSync(f.stage), false); assert.equal(fs.readFileSync(path.join(f.plan.userDataDirectory, 'sentinel'), 'utf8'), 'owned synthetic data');
});
test('unconfirmed independent cancellation rejects and preserves original installer and cancellation until a later positive stop', async t => {
  const f = fixture(t), l = launcher(f), handle = await armUpdate(f.plan, { platform: 'win32', execute: l.execute, commandMs: 25 }); await handle.release(); l.child.emit('close', 0);
  const nonce = JSON.parse(fs.readFileSync(path.join(f.stage, 'update-manifest.json'))).nonce;
  await assert.rejects(handle.cancel(), /could not be confirmed/); assert.equal(fs.existsSync(f.plan.installerPath), true); assert.equal(fs.readFileSync(path.join(f.stage, 'update-cancel'), 'ascii'), 'CANCEL ' + nonce + '\n');
  await assert.rejects(handle.release()); fs.writeFileSync(path.join(f.stage, 'update-stopped'), 'STOPPED ' + nonce + '\n'); await handle.cancel(); assert.equal(fs.existsSync(f.stage), false);
});
test('cleanup preserves unknown files and replacements and cannot traverse a substituted directory', t => {
  const f = fixture(t), checked = validatePlan(f.plan), unknown = path.join(f.stage, 'unowned'); fs.writeFileSync(unknown, 'keep'); cleanupOwned(checked.stage, [checked.installer]); assert.equal(fs.readFileSync(unknown, 'utf8'), 'keep'); assert.equal(fs.existsSync(f.plan.installerPath), false);
  // Keep the original inode allocated: unlink/create may legally reuse it on Linux.
  const replacement = fixture(t), replacementChecked = validatePlan(replacement.plan);
  fs.renameSync(replacement.plan.installerPath, path.join(replacement.home, 'original-installer'));
  fs.writeFileSync(replacement.plan.installerPath, 'replacement');
  assert.notEqual(fs.lstatSync(replacement.plan.installerPath, { bigint: true }).ino, replacementChecked.installer.ino);
  cleanupOwned(replacementChecked.stage, [replacementChecked.installer]);
  assert.equal(fs.readFileSync(replacement.plan.installerPath, 'utf8'), 'replacement');
  const substituted = fixture(t), substitutedChecked = validatePlan(substituted.plan);
  fs.renameSync(substituted.stage, path.join(substituted.home, 'original-stage'));
  fs.mkdirSync(substituted.stage); fs.writeFileSync(substituted.plan.installerPath, 'substituted-directory');
  assert.notEqual(fs.lstatSync(substituted.stage, { bigint: true }).ino, substitutedChecked.stage.ino);
  cleanupOwned(substitutedChecked.stage, [substitutedChecked.installer]);
  assert.equal(fs.readFileSync(substituted.plan.installerPath, 'utf8'), 'substituted-directory');
});
test('Windows runner source keeps process lifetime, registry scope, no-kill, exact arguments and nonrecursive cleanup contracts', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/update-runner.ps1'), 'utf8');
  assert.match(source, /parent\.Handle/); assert.match(source, /parent\.StartTime/); assert.match(source, /parent\.MainModule\.FileName/); assert.match(source, /ReadLineAsync/); assert.match(source, /CANCEL /); assert.match(source, /parent\.HasExited/); assert.match(source, /Assert-NoUpdateInstances/); assert.match(source, /Registry64/); assert.match(source, /48ee049e-c2f6-57b2-ab6e-7f5df516dcc0/); assert.match(source, /\/S \/'\+\$Scope\+' \/D='/); assert.match(source, /\$held\.MarkDelete\(\)/); assert.match(source, /SetFileInformationByHandle/); assert.match(source, /manifest\.installerIdentity/); assert.match(source, /Conflicting registration/); assert.match(source, /targetVersion/); assert.doesNotMatch(source, /Stop-Process|\.Kill\(|taskkill|ExecutionPolicy|--force-run|--delete-app-data|Recurse/);
});
test('Windows recovery validates legacy and Electron 45 payloads, including absent and leftover components', { skip: process.platform !== 'win32' }, t => {
  const { home } = fixture(t), install = path.join(home, 'recovery-layout');
  const common = [
    'NerdSSHell.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'ffmpeg.dll', 'icudtl.dat',
    'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json', 'vk_swiftshader.dll', 'vulkan-1.dll',
    'locales/en-US.pak', 'resources/app.asar', 'resources/app.asar.unpacked/node_modules/ssh2/util/pagent.exe',
    ...['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'].map(name => 'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/' + name)
  ];
  for (const name of common) {
    const file = path.join(install, name);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'fixture ' + name);
  }
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const code = `
    $ErrorActionPreference='Stop'
    . ([ScriptBlock]::Create([IO.File]::ReadAllText(${quote(path.resolve(__dirname, '../src/update-runner.ps1'))})))
    $install=${quote(install)}
    function Assert-RecoveryRefused([string]$version){
      try {[void](Get-UpdateRecoveryIdentity $install $version)}catch{return}
      throw "Incomplete or nonordinary $version layout accepted"
    }
    foreach($version in @('1.2.9','1.2.10','1.2.12')){
      if([version]$version -ge [version]'1.2.10'){$required='NerdSSHell_wer.dll';$alternate='dxil.dll'}
      else{$required='dxil.dll';$alternate='NerdSSHell_wer.dll'}
      $required=Join-Path $install $required;$alternate=Join-Path $install $alternate
      Assert-RecoveryRefused $version
      [IO.File]::WriteAllText($required,'required')
      $records=@(Get-UpdateRecoveryIdentity $install $version)
      $absent=@($records|Where-Object {$null -eq $_.hash})
      if($records.Count -ne 21 -or $absent.Count -ne 1 -or $absent[0].path -cne $alternate -or -not (Test-UpdateRecoveryIdentity $records)){throw "Ordinary $version layout refused"}
      [IO.File]::WriteAllText($alternate,'retained')
      if(Test-UpdateRecoveryIdentity $records){throw 'Added alternate accepted'}
      $withBoth=@(Get-UpdateRecoveryIdentity $install $version)
      if(-not (Test-UpdateRecoveryIdentity $withBoth)){throw 'Existing ordinary alternate refused'}
      [IO.File]::WriteAllText($alternate,'modified')
      if(Test-UpdateRecoveryIdentity $withBoth){throw 'Changed alternate accepted'}
      [IO.File]::Delete($alternate)
      if(Test-UpdateRecoveryIdentity $withBoth){throw 'Removed existing alternate accepted'}
      [void][IO.Directory]::CreateDirectory($alternate)
      Assert-RecoveryRefused $version
      [IO.Directory]::Delete($alternate)
      $core=Join-Path $install 'dxcompiler.dll';$moved=Join-Path $install 'fixture.saved'
      [IO.File]::Move($core,$moved);Assert-RecoveryRefused $version
      if(Test-UpdateRecoveryIdentity $records){throw 'Missing common file accepted'}
      [IO.File]::Move($moved,$core)
      [IO.File]::Delete($required)
      if(Test-UpdateRecoveryIdentity $records){throw 'Removed required variant accepted'}
    }
    # The new package has no Pageant executable. The old one still requires it.
    $required=Join-Path $install 'NerdSSHell_wer.dll'
    [IO.File]::WriteAllText($required,'required')
    $pageant=Join-Path $install 'resources/app.asar.unpacked/node_modules/ssh2/util/pagent.exe'
    $withPageant=@(Get-UpdateRecoveryIdentity $install '1.4.5')
    if(-not(Test-UpdateRecoveryIdentity $withPageant)){throw 'Existing ordinary Pageant leftover refused'}
    [IO.File]::Delete($pageant)
    if(Test-UpdateRecoveryIdentity $withPageant){throw 'Removed Pageant leftover accepted'}
    [IO.Directory]::Delete([IO.Path]::GetDirectoryName($pageant))
    Assert-RecoveryRefused '1.4.4'
    $withoutPageant=@(Get-UpdateRecoveryIdentity $install '1.4.5')
    $absent=@($withoutPageant|Where-Object {$null -eq $_.hash})
    if($withoutPageant.Count -ne 21 -or $absent.Count -ne 2 -or -not(Test-UpdateRecoveryIdentity $withoutPageant)){throw 'Pageant-free 1.4.5 layout refused'}
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($pageant))
    [IO.File]::WriteAllText($pageant,'unexpected leftover')
    if(Test-UpdateRecoveryIdentity $withoutPageant){throw 'Added Pageant leftover accepted'}
    [IO.File]::Delete($pageant)
    [void][IO.Directory]::CreateDirectory($pageant)
    Assert-RecoveryRefused '1.4.5'
    [IO.Directory]::Delete($pageant)
    [IO.File]::WriteAllText($pageant,'legacy fixture')
    [IO.File]::Delete($required)
    [Console]::WriteLine('PASS')`;
  const shell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
    { windowsHide: true, shell: false, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), 'PASS');

  const runner = fs.readFileSync(path.join(__dirname, '../src/update-runner.ps1'));
  fs.writeFileSync(path.join(install, 'dxil.dll'), 'legacy fixture file');
  assert.throws(() => verifyRecoveryLayout(install, '1.2.12', runner), /do not satisfy the update recovery layout/);
  fs.unlinkSync(path.join(install, 'dxil.dll'));
  fs.writeFileSync(path.join(install, 'NerdSSHell_wer.dll'), 'current fixture file');
  verifyRecoveryLayout(install, '1.2.12', runner);
});

test('Windows Toolhelp snapshot proves actual parent lineage and rejects independent IDs and ancestry cycles', {skip:process.platform!=='win32'}, () => {
  const source=path.join(__dirname,'../src/update-runner.ps1'),quote=value=>"'"+value.replaceAll("'","''")+"'";
  const code="$ErrorActionPreference='Stop';. ([ScriptBlock]::Create([IO.File]::ReadAllText("+quote(source)+")));$parents=[NerdSSHell.UpdateProcesses]::Parents();if(-not $parents.ContainsKey($PID) -or $parents[$PID] -ne "+process.pid+" -or -not [NerdSSHell.UpdateProcesses]::DescendsFrom($parents,$PID,"+process.pid+")){throw 'Actual child lineage mismatch'};$fixture=New-Object 'System.Collections.Generic.Dictionary[int,int]';$fixture.Add(2,1);$fixture.Add(3,2);$fixture.Add(4,5);$fixture.Add(5,4);if(-not [NerdSSHell.UpdateProcesses]::DescendsFrom($fixture,3,1) -or [NerdSSHell.UpdateProcesses]::DescendsFrom($fixture,6,1) -or [NerdSSHell.UpdateProcesses]::DescendsFrom($fixture,4,1)){throw 'Independent or cyclic lineage accepted'};Write-Output 'PASS'";
  const result=spawnSync(path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,shell:false,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/PASS/);
});
test('Windows drain accepts an original exiting during inspection but refuses reused IDs and unknown inspection failures', {skip:process.platform!=='win32'}, () => {
  const source=path.join(__dirname,'../src/update-runner.ps1'),quote=value=>"'"+value.replaceAll("'","''")+"'";
  const code=`$ErrorActionPreference='Stop';. ([ScriptBlock]::Create([IO.File]::ReadAllText(${quote(source)})));
    $start=[DateTime]::UtcNow;$original=[pscustomobject]@{Id=7;StartTime=$start;HasExited=$true};
    $current=[pscustomobject]@{Id=7;StartTime=$start;HasExited=$false;Handle=[IntPtr]1};
    Assert-UpdateShutdownProcess $current @($original);
    Add-Member -InputObject $current -MemberType ScriptProperty -Name Handle -Value {throw 'Process ended before handle opened'} -Force;
    $current.HasExited=$true;Assert-UpdateShutdownProcess $current @($original);
    function Expect-Refused($Current,$Original,[string]$Label){$refused=$false;try{Assert-UpdateShutdownProcess $Current @($Original)}catch{$refused=$true};if(-not $refused){throw ('Unsafe process identity accepted: '+$Label)}};
    $original.HasExited=$false;$current.HasExited=$false;Expect-Refused $current $original 'known live handle error';
    $original.HasExited=$true;$current.Id=8;Expect-Refused $current $original 'unknown handle error';
    Add-Member -InputObject $current -MemberType NoteProperty -Name Handle -Value ([IntPtr]1) -Force;
    $current.Id=7;$current.StartTime=$start.AddTicks(1);Expect-Refused $current $original 'reused PID';
    Write-Output 'PASS'`;
  const result=spawnSync(path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,shell:false,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/PASS/);
});
