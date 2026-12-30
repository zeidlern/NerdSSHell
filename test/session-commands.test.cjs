'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Remote } = require('../src/remote.cjs');
const { Control } = require('../src/control.cjs');
const { commandInput, installSessionCommands } = require('../src/session-commands.cjs');
const { validateSettings, configuredActions, compileConfigured, previewFacts } = require('../src/action-settings.cjs');
const { compileAction, availableActions } = require('../src/action-catalog.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const customId = 'custom.01234567-1234-1234-1234-0123456789ab';
const otherId = 'custom.01234567-1234-1234-1234-0123456789ac';
function fixture({ os = 'Ubuntu', shell = 'powershell', local = os === 'Windows', confirmDisruptive, resolve } = {}) {
  const facts = { ...previewFacts(os, shell), local };
  const handlers = {}, written = [], connections = new Map();
  const profile = { id: 'fixture', name: 'Fixture', host: 'fixture.example', port: 2222, username: 'synthetic', auth: 'password', local }, pane = { key: 'fixture/one', sessionToken: 'session-one', sessionId: '$1', paneId: '%1' };
  const view = { active: true, initialized: true, snapshotSerial: 0, pane };
  const remote = { connected: true, closing: false, client: {}, profile, panes: [pane], views: new Map([[pane.key, view]]),
    pane(key) { const result = this.panes.find(item => item.key === key); if (!result) throw Error('Unknown pane'); return result; },
    input(key, text) { written.push({ key, text }); return Promise.resolve(); } };
  remote.controls = new Map([[pane.sessionId, { stream: {}, verified: true, sessionToken: pane.sessionToken }]]);
  const runtime = { profile, remote }; connections.set(profile.id, runtime);
  let locked = false, settings = validateSettings({ custom: [{ id: customId, os, ...(os === 'Windows' ? { shell } : {}), title: 'Fixture command', code: 'printf original' }] });
  const commands = installSessionCommands({ handle: (name, fn) => { handlers[name] = fn; }, connections,
    forKey: key => { const r = connections.get(key.split('/')[0]); if (!r) throw Error('Disconnected'); r.remote.pane(key); return r; },
    assertInput() { if (locked) throw Error('Input is locked'); }, confirmDisruptive, localHostname: () => 'fixture-workstation',
    resolveAction: resolve || ((_key, id, argument) => compileConfigured(id, facts, argument, settings)) });
  const request = (changes = {}) => ({ target: commands.context(pane.key), actionId: 'system.disk', argument: '', bracketedPaste: true, ...changes });
  return { handlers, commands, request, remote, runtime, connections, pane, view, written,
    setLocked: value => { locked = value; }, setCode: code => { settings = validateSettings({ custom: [{ ...settings.custom[0], code }] }); } };
}

test('command input matches paste normalization and includes Enter in the same event', () => {
  assert.equal(commandInput('printf "é"\r\nprintf "😀"', true), '\x1b[200~printf "é"\rprintf "😀"\x1b[201~\r');
  assert.equal(commandInput('echo one\necho two', false), 'echo one\recho two\r');
  for (const code of ['', 'echo\0bad', '\x1b[201~injected', 'a\u202eb', 'a\x03b']) assert.throws(() => commandInput(code, false));
  assert.throws(() => commandInput('echo ok', 'true'), /paste mode/);
});
test('the main process resolves a saved action ID and writes only to its captured terminal', async () => {
  const h = fixture(), other = { ...h.pane, key: 'fixture/two', sessionToken: 'session-two' };
  h.remote.panes.push(other); h.remote.views.set(other.key, { ...h.view, pane: other });
  const request = h.request();
  await assert.rejects(h.handlers.paneActionRun(other.key, request), /menu changed/);
  await h.handlers.paneActionRun(h.pane.key, request);
  assert.deepEqual(h.written, [{ key: 'fixture/one', text: '\x1b[200~df -h\x1b[201~\r' }]);
});
test('action IPC rejects renderer commands, OS claims, malformed parameters and disabled locks', async () => {
  const h = fixture();
  for (const changed of [{ risk: 'info' }, { code: 'echo not saved' }, { os: 'Windows' }, { argument: [] }, { argument: 'x'.repeat(129) }, { target: '' }, { actionId: {} }, { bracketedPaste: 'yes' }, { actionId: 'missing' }]) {
    await assert.rejects(h.handlers.paneActionRun(h.pane.key, h.request(changed)));
  }
  h.setLocked(true); await assert.rejects(h.handlers.paneActionRun(h.pane.key, h.request()), /locked/);
  h.setLocked(false); await assert.rejects(h.handlers.paneActionRun(h.pane.key, h.request({ actionId: 'services.status', argument: 'fake;id' })), /exact name/);
  assert.equal(h.written.length, 0);
});
function confirmingFixture(options = {}) {
  const prompts = [];
  const h = fixture({ ...options, confirmDisruptive: dialog => new Promise(answer => prompts.push({ dialog, answer })) });
  const run = (actionId = 'system.reboot', argument = '') => h.handlers.paneActionRun(h.pane.key, h.request({ actionId, argument }));
  return { ...h, prompts, run };
}
test('ordinary actions still enter the input queue synchronously, without a prompt', async () => {
  const h = confirmingFixture(), sent = h.run('system.disk');
  assert.equal(h.prompts.length, 0);
  assert.equal(h.written.length, 1);
  await sent;
});
test('disruptive built-ins require Cancel-default consent for the exact endpoint, consequences and input', async () => {
  for (const [id, argument = ''] of [['updates.install'], ['system.reboot'], ['system.shutdown'],
    ['services.restart', 'fixture.service'], ['docker.restart', 'demo']]) {
    const h = confirmingFixture(), plan = compileAction(id, previewFacts('Ubuntu'), argument);
    const pending = h.run(id, argument);
    assert.deepEqual(h.written, []);
    const [{ dialog, answer }] = h.prompts;
    assert.equal(dialog.type, 'warning');
    assert.deepEqual(dialog.buttons, ['Run command', 'Cancel']);
    assert.equal(dialog.defaultId, 1); assert.equal(dialog.cancelId, 1);
    assert.ok(dialog.message.includes(plan.title));
    assert.match(dialog.message, /REMOTE .*synthetic@fixture\.example:2222/);
    assert.match(dialog.message, /Fixture/);
    assert.ok(dialog.detail.includes(plan.description));
    assert.ok(dialog.detail.includes(plan.note));
    assert.ok(dialog.detail.endsWith(plan.code));
    answer({ response: 0 });
    const result = await pending;
    assert.equal(result.actionId, id);
    assert.deepEqual(h.written, [{ key: h.pane.key, text: commandInput(plan.code, true) }]);
  }
});
test('dismissal, invalid replies and a second activation cannot reuse permission', async () => {
  const h = confirmingFixture();
  for (const response of [1, -1, '0', null, undefined]) {
    const pending = h.run();
    await assert.rejects(h.run('system.shutdown'), /already open/);
    assert.equal(h.prompts.length, 1);
    h.prompts.pop().answer({ response });
    await assert.rejects(pending, /cancelled/);
    assert.deepEqual(h.written, []);
  }
  const retry = h.run();
  assert.equal(h.prompts.length, 1);
  h.prompts[0].answer({ response: 0 });
  await retry;
  assert.equal(h.written.length, 1);
});
test('an expired affirmative reply never enters the queue, even if the timeout callback was delayed', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const h = confirmingFixture(), pending = h.run('updates.install');
  now += 180000;
  h.prompts[0].answer({ response: 0 });
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(h.written, []);
});
test('native preview distinguishes IPv6 from the port and escapes deceptive profile text', async () => {
  const h = confirmingFixture();
  h.runtime.profile.host = '2001:db8::2';
  h.runtime.profile.name = 'Test\u202e\u2028LOCAL';
  h.pane.sessionName = 'Do not use remote titles';
  const pending = h.run();
  const [{ dialog, answer }] = h.prompts;
  assert.ok(dialog.message.includes('synthetic@[2001:db8::2]:2222'));
  assert.ok(dialog.message.includes('Test\\u202e\\u2028LOCAL'));
  assert.ok(!dialog.message.includes(h.pane.sessionName));
  answer({ response: 1 });
  await assert.rejects(pending, /cancelled/);
  h.remote.profile = { ...h.runtime.profile, username: 'unrelated' };
  await assert.rejects(h.run(), /destination/);
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(h.written, []);
});
test('confirmation cannot follow a new destination, pane, channel or lock state', async () => {
  const cases = {
    runtime: h => h.connections.set('fixture', { ...h.runtime }),
    profile: h => { h.runtime.profile = { ...h.runtime.profile }; },
    host: h => { h.runtime.profile.host = 'different.example'; },
    port: h => { h.runtime.profile.port = 22; },
    user: h => { h.runtime.profile.username = 'another'; },
    client: h => { h.remote.client = {}; },
    disconnected: h => { h.remote.connected = false; },
    view: h => h.remote.views.set(h.pane.key, { ...h.view }),
    pane: h => { h.pane.paneId = '%2'; },
    session: h => { h.pane.sessionId = '$2'; },
    token: h => { h.pane.sessionToken = 'new'; },
    dead: h => { h.pane.dead = true; },
    snapshot: h => { h.view.snapshotSerial++; },
    channel: h => h.remote.controls.set(h.pane.sessionId, { ...h.control }),
    closed: h => { h.control.closed = true; },
    unverified: h => { h.control.verified = false; },
    controlToken: h => { h.control.sessionToken = 'other'; },
    destroyed: h => { h.control.stream.destroyed = true; },
    stream: h => { h.control.stream = {}; },
    lock: h => h.setLocked(true),
    relocked: h => { h.setLocked(true); h.view.inputSerial = 1; h.setLocked(false); },
    forget: h => h.commands.forget(h.pane.key),
    disconnect: h => h.commands.disconnect('fixture'),
    reload: h => h.commands.cancelPending()
  };
  for (const [name, change] of Object.entries(cases)) {
    const h = confirmingFixture();
    h.control = h.remote.controls.get(h.pane.sessionId);
    const pending = h.run();
    change(h);
    if (['forget', 'disconnect', 'reload'].includes(name)) assert.equal(h.prompts[0].dialog.signal.aborted, true);
    h.prompts[0].answer({ response: 0 });
    await assert.rejects(pending, name);
    assert.deepEqual(h.written, [], name);
  }
});
test('standard-shell replacement, close and lock cycles revoke an open confirmation', async () => {
  for (const change of ['record', 'stream', 'channelClosed', 'serial']) {
    const h = confirmingFixture(), record = { stream: {}, serial: 0 };
    h.remote.shells = new Map([[h.pane.key, record]]);
    const pending = h.run('updates.install');
    if (change === 'record') h.remote.shells.set(h.pane.key, { ...record });
    if (change === 'stream') record.stream = {};
    if (change === 'channelClosed') record.channelClosed = true;
    if (change === 'serial') record.serial++;
    h.prompts[0].answer({ response: 0 });
    await assert.rejects(pending);
    assert.deepEqual(h.written, []);
  }
});
test('approval requires the same plan on a fresh main-process resolution', async () => {
  for (const field of ['id', 'risk', 'code', 'title', 'shell', 'description', 'note']) {
    const plan = compileAction('system.shutdown', previewFacts('Ubuntu'));
    const h = confirmingFixture({ resolve: () => plan });
    const pending = h.run('system.shutdown');
    plan[field] = 'changed';
    h.prompts[0].answer({ response: 0 });
    await assert.rejects(pending, /changed/);
    assert.deepEqual(h.written, [], field);
  }
});
test('one confirmation at a time distinguishes actions in different panes on the same host', async () => {
  const h = confirmingFixture();
  const first = h.run('system.shutdown');
  const sibling = 'fixture/sibling';
  const pane = { ...h.pane, key: sibling, paneId: '%9' };
  h.remote.panes.push(pane); h.remote.views.set(pane.key, { ...h.view, pane });
  const request = h.request({ target: h.commands.context(pane.key), actionId: 'system.shutdown' });
  await assert.rejects(h.handlers.paneActionRun(pane.key, request), /already open/);
  h.commands.cancelPending();
  await assert.rejects(h.handlers.paneActionRun(pane.key, request), /already open/);
  const [initial] = h.prompts; initial.answer({ response: 0 });
  await assert.rejects(first, /cancelled/);
  const next = h.handlers.paneActionRun(pane.key, request);
  h.prompts[1].answer({ response: 1 });
  await assert.rejects(next, /cancelled/);
  assert.deepEqual(h.written, []);
});
test('saved commands resolve from current configuration, including validation at the terminal boundary', async () => {
  const h = fixture(), request = h.request({ actionId: customId, bracketedPaste: false }); h.setCode('printf changed');
  await h.handlers.paneActionRun(h.pane.key, request); assert.equal(h.written[0].text, 'printf changed\r');
  await h.handlers.paneActionRun(h.pane.key, h.request({ actionId: 'services.status', argument: 'fixture@one.service', bracketedPaste: false }));
  assert.equal(h.written[1].text, "systemctl status --no-pager -- 'fixture@one.service'\r");
});
test('compiled CMD actions reject overlong individual lines before dispatch while preserving other shells and multiline input', async () => {
  const cmd = fixture({ os: 'Windows', shell: 'cmd' }), long = 'echo ' + 'x'.repeat(8187);
  cmd.setCode(long);
  await assert.rejects(cmd.handlers.paneActionRun(cmd.pane.key, cmd.request({ actionId: customId, bracketedPaste: false })), /8,191.*not sent/);
  assert.equal(cmd.written.length, 0);
  const boundary = long.slice(0, 8191); cmd.setCode(boundary);
  await cmd.handlers.paneActionRun(cmd.pane.key, cmd.request({ actionId: customId, bracketedPaste: false }));
  assert.equal(cmd.written[0].text, boundary + '\r');
  const multiline = 'x'.repeat(4095) + '\n' + 'y'.repeat(4096); cmd.setCode(multiline);
  await cmd.handlers.paneActionRun(cmd.pane.key, cmd.request({ actionId: customId, bracketedPaste: false }));
  assert.equal(cmd.written[1].text, multiline.replace('\n', '\r') + '\r');
  const powershell = fixture({ os: 'Windows', shell: 'powershell' }); powershell.setCode(long);
  await powershell.handlers.paneActionRun(powershell.pane.key, powershell.request({ actionId: customId, bracketedPaste: false }));
  assert.equal(powershell.written[0].text, long + '\r');
});
for (const change of ['runtime', 'remote', 'client', 'view', 'session token', 'snapshot', 'inactive', 'not initialized', 'disconnected', 'closing', 'forgotten']) {
  test(`a ${change} change invalidates an old action target without sending input`, async () => {
    const h = fixture(), request = h.request();
    if (change === 'runtime') h.connections.set('fixture', { ...h.runtime });
    if (change === 'remote') h.runtime.remote = { ...h.remote };
    if (change === 'client') h.remote.client = {};
    if (change === 'view') h.remote.views.set(h.pane.key, { ...h.view });
    if (change === 'session token') h.pane.sessionToken = 'replacement';
    if (change === 'snapshot') h.view.snapshotSerial++;
    if (change === 'inactive') h.view.active = false;
    if (change === 'not initialized') h.view.initialized = false;
    if (change === 'disconnected') h.remote.connected = false;
    if (change === 'closing') h.remote.closing = true;
    if (change === 'forgotten') h.commands.forget(h.pane.key);
    await assert.rejects(h.handlers.paneActionRun(h.pane.key, request)); assert.equal(h.written.length, 0);
  });
}
test('recovery issues a fresh target but never replays an old command', async () => {
  const h = fixture(), prior = h.request(); h.view.snapshotSerial++; const next = h.request(); assert.notEqual(next.target, prior.target);
  await assert.rejects(h.handlers.paneActionRun(h.pane.key, prior), /menu changed/);
  assert.equal(h.written.length, 0); await h.handlers.paneActionRun(h.pane.key, next); assert.equal(h.written.length, 1);
});
test('a replaced nonpersistent shell record or stream cannot inherit an earlier action target', async () => {
  for (const change of ['record', 'stream', 'closed']) {
    const h = fixture(), record = { stream: {}, serial: 0 };
    h.remote.shells = new Map([[h.pane.key, record]]); const request = h.request();
    if (change === 'record') h.remote.shells.set(h.pane.key, { ...record });
    if (change === 'stream') record.stream = {};
    if (change === 'closed') record.channelClosed = true;
    await assert.rejects(h.handlers.paneActionRun(h.pane.key, request), /changed/); assert.equal(h.written.length, 0);
  }
});
test('cleanup tolerates a partially initialized or already removed runtime', () => {
  const h = fixture(); h.connections.set('fixture', { profile: h.runtime.profile, remote: {} });
  h.commands.forget(h.pane.key); h.commands.disconnect('fixture'); h.connections.delete('fixture'); h.commands.disconnect('fixture');
});

class Stream extends EventEmitter {
  constructor() { super(); this.commands = []; this.number = 0; }
  write(command) { this.commands.push(command.trim()); return true; }
  reply() { const n = ++this.number; this.emit('data', Buffer.from(`%begin ${n} ${n} 1\n%end ${n} ${n} 1\n`)); }
  destroy() {}
}
function queueFixture(t) {
  const stream = new Stream(), control = new Control(stream); control.feed(Buffer.from('%begin 0 0 0\n%end 0 0 0\n'));
  const h = fixture(), remote = new Remote(h.runtime.profile);
  remote.connected = true; remote.panes = h.remote.panes; remote.views = h.remote.views; remote.controls.set('$1', control); remote.control = async () => control;
  h.runtime.remote = remote; h.remote = remote; t.after(() => remote.disconnect());
  const sent = () => Buffer.concat(stream.commands.filter(command => command.startsWith("send-keys -H -t '%1' ")).map(command => Buffer.from(command.split("' ")[1].replace(/ /g, ''), 'hex'))).toString();
  async function drain() { for (let attempt = 0; attempt < 30; attempt++) { await tick(); if (control.active) stream.reply(); } }
  return { ...h, remote, stream, control, sent, drain };
}
test('long Actions, Favorites and ordinary keys share the actual transport event order', async t => {
  const h = queueFixture(t), code = 'printf ' + 'é'.repeat(700); h.setCode(code);
  const one = h.handlers.paneActionRun(h.pane.key, h.request({ actionId: customId }));
  const two = h.handlers.paneActionRun(h.pane.key, h.request({ bracketedPaste: false }));
  const key = h.remote.input(h.pane.key, 'MANUAL'); await h.drain(); await Promise.all([one, two, key]);
  assert.equal(h.sent(), commandInput(code, true) + 'df -h\rMANUAL');
});
test('disconnect during a partially sent command discards its Enter and subsequent queued action', async t => {
  const h = queueFixture(t); h.setCode('printf ' + 'x'.repeat(1200));
  const pending = Promise.allSettled([h.handlers.paneActionRun(h.pane.key, h.request({ actionId: customId })), h.handlers.paneActionRun(h.pane.key, h.request())]);
  await tick(); h.remote.disconnect(); const results = await pending;
  assert.ok(results.every(result => result.status === 'rejected')); assert.equal(Buffer.byteLength(h.sent()), 512);
  assert.equal(h.sent().includes('\r'), false); assert.equal(h.sent().includes('df -h'), false);
});
test('locking during queued action input invalidates remaining bytes and its Enter', async t => {
  const h = queueFixture(t); h.setCode('printf ' + 'x'.repeat(1200));
  const pending = Promise.allSettled([h.handlers.paneActionRun(h.pane.key, h.request({ actionId: customId })), h.handlers.paneActionRun(h.pane.key, h.request())]);
  await tick(); h.view.inputSerial = (h.view.inputSerial || 0) + 1; h.setLocked(true); await h.drain();
  assert.ok((await pending).every(result => result.status === 'rejected')); assert.equal(Buffer.byteLength(h.sent()), 512); assert.equal(h.sent().includes('\r'), false);
});

test('Windows custom action migration preserves PowerShell and makes new CMD actions explicit', () => {
  const checked = validateSettings({ custom: [
    { id: customId, os: 'Windows', title: 'Existing PowerShell', code: 'Write-Output old' },
    { id: otherId, os: 'Windows', shell: 'cmd', title: 'Command Prompt', code: 'echo %CD%' }
  ], favoritesByOS: { Windows: [customId, otherId] } });
  assert.equal(checked.custom[0].shell, 'powershell');
  assert.deepEqual(configuredActions(previewFacts('Windows'), checked).filter(action => action.id.startsWith('custom.')).map(action => action.id), [customId]);
  assert.deepEqual(configuredActions(previewFacts('Windows', 'cmd'), checked).filter(action => action.id.startsWith('custom.')).map(action => action.id), [otherId]);
  assert.throws(() => compileConfigured(customId, previewFacts('Windows', 'cmd'), '', checked), /unavailable/);
  assert.throws(() => compileConfigured(otherId, previewFacts('Windows'), '', checked), /unavailable/);
  assert.equal(compileConfigured(otherId, previewFacts('Windows', 'cmd'), '', checked).shell, 'cmd');
  assert.throws(() => validateSettings({ custom: [{ ...checked.custom[0], shell: 'bash' }] }), /PowerShell or Command Prompt/);
});
test('Command Prompt built-in recipes use supported CMD syntax without PowerShell or Unix tokens', () => {
  const cmd = previewFacts('Windows', 'cmd'), commands = availableActions(cmd).filter(action => action.enabled).map(action => compileAction(action.id, cmd));
  assert.equal(commands.length, 10); assert.ok(commands.every(plan => plan.shell === 'cmd'));
  for (const plan of commands) assert.doesNotMatch(plan.code, /Get-|Select-Object|\$PSVersionTable|sudo|systemctl|apt\b/);
  assert.equal(compileAction('updates.check', cmd).code, 'start "" ms-settings:windowsupdate');
  assert.equal(compileAction('system.processes', cmd).code, 'tasklist');
  assert.throws(() => compileAction('updates.install', cmd), /Windows Update/);
  assert.throws(() => previewFacts('Windows', 'bash')); assert.throws(() => compileAction('system.disk', { system: 'Windows', shell: 'bash' }));
});

test('local power actions identify the workstation and show the exact no-force CMD or PowerShell command', async () => {
  for (const shell of ['cmd', 'powershell']) for (const [actionId, flag] of [['system.reboot', '/r'], ['system.shutdown', '/s']]) {
    const h = confirmingFixture({ os: 'Windows', shell });
    h.remote.shells = new Map([[h.pane.key, { stream: {}, serial: 0 }]]);
    h.runtime.profile.host = 'localhost';
    const plan = compileAction(actionId, previewFacts('Windows', shell));
    assert.equal(plan.risk, 'disruptive');
    const executable = shell === 'cmd' ? '"%SystemRoot%\\System32\\shutdown.exe"' : '& "$env:SystemRoot\\System32\\shutdown.exe"';
    assert.equal(plan.code, executable + ' ' + flag + ' /t 0');
    const pending = h.run(actionId);
    const [{ dialog, answer }] = h.prompts;
    assert.match(dialog.message, /LOCAL .*fixture-workstation/);
    assert.doesNotMatch(dialog.message, /REMOTE|localhost|:2222/);
    assert.ok(dialog.detail.endsWith(plan.code));
    answer({ response: 1 });
    await assert.rejects(pending, /cancelled/);
    assert.deepEqual(h.written, []);
  }
});
