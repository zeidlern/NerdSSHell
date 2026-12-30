'use strict';
const { app, BrowserWindow, ipcMain, dialog: nativeDialog, clipboard, Menu, shell, protocol, net, Notification, session, safeStorage } = require('electron');
if (process.versions?.electron) require('./runtime-identity.cjs').assertRuntime(process.versions, require('../package.json').electronRuntime);
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { UI_URL, assetPath } = require('./app-protocol.cjs');
const { PRODUCT_NAME, APP_ID, WINDOW_ICON } = require('./branding.cjs');
const { selectUserDataDirectory } = require('./application-identity.cjs');
const { randomUUID } = require('node:crypto');
const { setInterval, clearInterval } = require('node:timers');
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const { OutputBuffer } = require('./output-buffer.cjs');
const { StateStore, Archive, publishExport } = require('./storage.cjs');
const { PasswordStore } = require('./password-store.cjs');
const { cancelOnRight } = require('./dialog-policy.cjs');
const dialog = cancelOnRight(nativeDialog, presentMessageBox);
const { MixedRemote } = require('./mixed-remote.cjs');
const { installSessionActions, isStandardSession } = require('./session-actions.cjs');
const { createFileOperations } = require('./file-operations.cjs');
const { installWorkbench } = require('./workbench.cjs');
const { installDesktopTools } = require('./desktop-tools.cjs');
const { installPublicLinks } = require('./public-links.cjs');
const macAppStore = process.mas === true;
// The MAS archive omits all desktop update mechanisms.
const { StartupUpdater, eligibleStartup } = macAppStore ? {} : require('./release-updater.cjs');
const { MacPreviewUpdater } = macAppStore ? {} : require('./mac-preview-updater.cjs');
const { createReleaseFetch } = macAppStore ? {} : require('./release-transport.cjs');
const { armUpdate } = macAppStore ? {} : require('./update-handoff.cjs');
const { installSessionCommands } = require('./session-commands.cjs');
const { createSessionNotifications } = require('./session-notifications.cjs');
const { configureScratchpadSpelling, installScratchpadSpelling } = require('./scratchpad-spelling.cjs');
let workbench, sessionCommands, sessionNotifications, startupUpdater, macPreviewUpdater, updateCheckTimer;
function stopUpdateChecks() { if (updateCheckTimer) { clearInterval(updateCheckTimer); updateCheckTimer = undefined; } }
const { profile, integer, pasteText } = require('./core.cjs');
const { parseAddress } = require('./quick-connect.cjs');
const { MAX_OPEN_VIEWS, ViewBudget, resourceLimitError } = require('./session-limits.cjs');
let window, store, passwords, quitting = false, quitPending = false, promptChain = Promise.resolve(), queuedPrompts = 0, promptGeneration = 0, rendererHasLoaded = false, rendererReloading = false, rendererLoadGeneration = 0;
const credentialVersions = new Map();
const quickEntries = new Map(), quickViewReservations = new Set(), genericOpenWaits = new Map(), genericWaitTransports = new Map(); let pendingQuick = 0;
const connections = new Map(), archives = new Map(), prompts = new Map();
const fileOperations = createFileOperations({ forKey, getRemote: id => connections.get(id)?.remote, dialog, getWindow: () => window, confirm, emit });
const viewBudget = new ViewBudget(connections);
const output = new OutputBuffer({ emit: (type, data) => { emit(type, data); if (type === 'output') standardBackpressure(data.key); }, recover: key => forKey(key).remote.snapshot(key) });
const uiURL = UI_URL;
protocol.registerSchemesAsPrivileged([{ scheme: 'nerdsshell', privileges: { standard: true, secure: true } }]);
function emit(type, data = {}) {
  workbench?.observe(type, data);
  if (['snapshot', 'detached', 'ended', 'standard-ended'].includes(type)) sessionCommands?.forget(data.key);
  if (['detached', 'ended', 'standard-ended'].includes(type)) sessionNotifications?.forget(data.key);
  if (type === 'status' && ['connecting', 'disconnected'].includes(data.state)) sessionNotifications?.clearProfile(data.profileId); if (window && !window.isDestroyed() && !window.webContents.isDestroyed?.()) window.webContents.send('nerdsshell:event', { type, ...data }); }
function confirm(title, message, detail = '', { signal, valid } = {}) {
  return dialog.showMessageBox(window, { type: 'question', title, message, detail,
    buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, noLink: true, signal, valid }).then(result => result.response === 1);
}
function presentMessageBox(...args) {
  const options = args.at(-1), buttons = options.buttons || ['OK'];
  const cancelId = buttons.length === 1 ? 0 : options.cancelId;
  if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > 8 || buttons.some(label => typeof label !== 'string' || !label || label.length > 160) || !Number.isInteger(cancelId) || cancelId < 0 || cancelId >= buttons.length) throw new Error('Invalid confirmation buttons.');
  if (quitting || rendererReloading || !window || window.isDestroyed() || window.webContents.isDestroyed?.() || args.length > 1 && args[0] !== window) return Promise.resolve({ response: cancelId });
  return queuePrompt({ kind: 'confirmation', title: options.title || 'NerdSSHell', message: options.message || '', detail: options.detail || '',
    buttons, cancelId, defaultId: cancelId, signal: options.signal, valid: options.valid }).then(value => {
    const index = typeof value === 'string' && /^choice:[0-7]$/.test(value) ? Number(value.slice(7)) : cancelId;
    return { response: index < buttons.length ? index : cancelId };
  });
}
function ask(options) {
  if (!options.confirm) return queuePrompt(options);
  // Convert before queueing: calling confirm() from inside the same queue would
  // enqueue behind ourselves and deadlock server-support approvals.
  return queuePrompt({ ...options, kind: 'confirmation', buttons: ['Continue', 'Cancel'], cancelId: 1, defaultId: 1 }).then(value => {
    if (options.valid && !options.valid()) return null;
    return value === 'choice:0';
  });
}
function queuePrompt(options) {
  if (queuedPrompts + prompts.size >= 64) return Promise.reject(new Error('Too many dialogs are waiting. Finish or cancel one before trying again.'));
  queuedPrompts++; const generation = promptGeneration;
  const task = promptChain.then(() => { queuedPrompts--; return generation === promptGeneration ? requestPrompt(options, generation) : null; });
  promptChain = task.catch(() => {}); return task;
}
function requestPrompt(options, generation) {
  const { valid = () => true, onRemember, signal, ...publicOptions } = options;
  if (quitting || rendererReloading || signal?.aborted || !valid() || !window || window.isDestroyed() || window.webContents.isDestroyed?.()) return null;
  publicOptions.rememberPasswordAvailable = options.kind !== 'confirmation' && options.rememberPasswordAvailable === true;
  publicOptions.rememberPassword = publicOptions.rememberPasswordAvailable && options.rememberPassword === true;
  return new Promise(resolve => {
    const id = randomUUID();
    const abort = () => { if (!prompts.has(id)) return; done(null); try { emit('promptCancelled', { id }); } catch {} };
    const timer = setTimeout(abort, 180000);
    const done = (value, remember) => {
      if (!prompts.has(id)) return;
      clearTimeout(timer); signal?.removeEventListener('abort', abort); prompts.delete(id);
      if (quitting || rendererReloading || generation !== promptGeneration || !valid() || !window || window.isDestroyed() || window.webContents.isDestroyed?.()) { resolve(null); return; }
      if (publicOptions.kind === 'confirmation' && value !== null && (!/^choice:[0-7]$/.test(value) || Number(value.slice(7)) >= publicOptions.buttons.length)) value = null;
      if (value !== null && publicOptions.rememberPasswordAvailable) onRemember?.(remember ?? publicOptions.rememberPassword);
      resolve(value);
    };
    done.profileId = options.profileId; done.rememberPasswordAvailable = publicOptions.rememberPasswordAvailable;
    prompts.set(id, done);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { emit('prompt', { id, ...publicOptions }); } catch { done(null); }
  });
}
function cancelAllPrompts() {
  promptGeneration++;
  sessionCommands?.cancelPending();
  for (const [id, answer] of [...prompts]) {
    try { emit('promptCancelled', { id }); } catch {}
    answer(null);
  }
}
function cancelProfilePrompts(id) {
  for (const [promptId, answer] of prompts) {
    if (answer.profileId !== id) continue;
    emit('promptCancelled', { id: promptId }); answer(null);
  }
}
function retryConnection(id, connection) {
  clearTimeout(connection.timer);
  const delay = Math.min(30000, 1000 * 2 ** Math.min(connection.attempts++, 5));
  connection.timer = setTimeout(() => {
    connection.timer = undefined;
    if (connections.get(id) !== connection || !connection.wanted || quitting) return;
    connect(id).catch(() => {});
  }, delay);
}
function saved(id) { const p = store.data.profiles.find(x => x.id === id); if (!p) throw new Error('Unknown connection.'); return p; }
function credentialVersion(id) { if (!credentialVersions.has(id)) credentialVersions.set(id, randomUUID()); return credentialVersions.get(id); }
function invalidatePassword(id) { credentialVersions.set(id, randomUUID()); const r = connections.get(id); if (r?.secrets) delete r.secrets.password; if (r?.remote?.secrets) delete r.remote.secrets.password; }
function samePasswordTarget(a, b) { return a.id === b.id && a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port && a.username === b.username && a.auth === b.auth; }
function putProfile(p) {
  const prior = store.data.profiles;
  try { return store.putProfile(p); } catch (error) { store.data.profiles = prior; throw error; }
}
function passwordPreference(p, rememberPassword) {
  const updated = p.rememberPassword === rememberPassword ? p : putProfile({ ...p, rememberPassword });
  const r = connections.get(p.id); if (r) r.profile = updated;
  emit('profile', { profile: updated }); return updated;
}
function forgetPassword(id) {
  const p = saved(id); invalidatePassword(id); passwords.delete(id);
  return passwordPreference(p, false);
}
function rejectRememberedPassword(p, error, version, remote, continued = false) {
  if (p.auth !== 'password' || !p.rememberPassword || error.level !== 'client-authentication' || error.code === 'NERDSSHELL_HOST_VERIFICATION' || remote.passwordRejected !== true || remote.passwordFactorAccepted === true || credentialVersion(p.id) !== version) return;
  const r = connections.get(p.id); if (r?.secrets) delete r.secrets.password; if (remote.secrets) delete remote.secrets.password;
  try { if (passwords.delete(p.id)) emit('notice', { message: continued ? 'The remembered SSH password was rejected and removed. Your interactive sign-in stays connected.' : 'The remembered password was rejected and removed. Connect again to enter an updated password.' }); }
  catch { emit('notice', { message: 'The remembered password was rejected, but could not be removed. Use Forget password before signing in again.' }); }
}
async function rememberSuccessfulPassword(p, r, remote, choice, version, active) {
  if (choice === undefined || credentialVersion(p.id) !== version || !samePasswordTarget(saved(p.id), p)) return;
  const prior = saved(p.id);
  if (choice === false && !prior.rememberPassword) return;
  if (choice && remote.passwordAuthenticated !== true) {
    emit('notice', { message: 'This sign-in did not authenticate the SSH password. Interactive responses are not remembered.' }); return;
  }
  try {
    if (!choice) { passwords.delete(p.id); passwordPreference(prior, false); return; }
    let beforeUpdate, updated;
    try {
      await passwords.set(prior, r.secrets.password, () => {
        if (quitting || !active() || credentialVersion(p.id) !== version) return false;
        beforeUpdate = saved(p.id);
        if (!samePasswordTarget(beforeUpdate, p)) return false;
        updated = passwordPreference(beforeUpdate, true);
        return true;
      });
    } catch (error) {
      if (updated && updated !== beforeUpdate && credentialVersion(p.id) === version && saved(p.id) === updated) {
        passwordPreference(updated, beforeUpdate.rememberPassword);
      }
      throw error;
    }
  } catch (error) { emit('notice', { message: error.publishedOwnedCopyPossible === true ? 'Signed in, but remembering could not finish. An encrypted copy may remain. Check file access and use Forget password.' : 'Signed in, but the password preference could not be saved. Review Remember password or use Forget password.' }); }
}
function runtime(id) { const r = connections.get(id); if (!r?.remote?.connected) throw new Error('This server is disconnected.'); return r; }
function forKey(key) {
  if (typeof key !== 'string' || key.length > 240) throw new Error('Invalid session.');
  const r = runtime(key.split('/')[0]); r.remote.pane(key); return r;
}
function archive(p) {
  if (!archives.has(p.id)) archives.set(p.id, new Archive(app.getPath('userData'), p.id, p.archiveMB));
  const a = archives.get(p.id); a.limit = p.archiveMB * 1024 * 1024; a.segmentBytes = Math.min(4 * 1024 * 1024, a.limit); return a;
}
function publishStatus(r, state, detail = '') { r.state = state; r.detail = detail; emit('status', { profileId: r.profile.id, state, detail }); }
function discardOutput(key) { output.discard(key); }
function standardBackpressure(key) {
  const remote = connections.get(String(key).split('/')[0])?.remote, state = output.states.get(key);
  remote?.setOutputPaused?.(key, !!state && (state.inflight || state.bytes >= 262144 || state.overflow));
}
function queueOutput(key, bytes) { output.queue(key, bytes); standardBackpressure(key); }
function standardCount(id) {
  return [...connections].filter(([key]) => id === undefined || key === id).reduce((n, [, r]) => n + (r.remote?.activeShellCount?.() || 0), 0);
}
async function approveDisconnect(id) {
  const consent = disconnectConsent(id);
  if (consent.count && !await confirm('Close nonpersistent consoles?', `This will close ${consent.count} standard SSH or local console(s).`, 'Running work may stop and cannot be reattached. Persistent remote sessions are unaffected.')) return null;
  return consent.validate;
}
function disconnectConsent(id) {
  const selected = () => [...connections].filter(([key]) => id === undefined || key === id);
  const original = selected().map(([key, runtime]) => ({ key, runtime, remote: runtime.remote, client: runtime.remote?.client,
    count: runtime.remote?.activeShellCount?.() || 0, shells: [...(runtime.remote?.shells || new Map())].filter(([, shell]) => !shell.dead) }));
  return { count: original.reduce((sum, item) => sum + item.count, 0), validate() {
    const current = selected();
    if (current.length !== original.length || original.some(item => {
      const runtime = connections.get(item.key), remote = runtime?.remote;
      const shells = [...(remote?.shells || new Map())].filter(([, shell]) => !shell.dead);
      return runtime !== item.runtime || remote !== item.remote || remote?.client !== item.client ||
        (remote?.activeShellCount?.() || 0) !== item.count || shells.length !== item.shells.length || item.shells.some(([key, shell]) => remote.shells.get(key) !== shell || shell.dead);
    })) throw new Error('Connections or nonpersistent consoles changed during confirmation. Try again to review the current work.');
  } };
}
function reserveQuickView() {
  const retained = [...quickEntries.values()].reduce((count, entry) => count + entry.panes.size, 0);
  if (retained + quickViewReservations.size >= MAX_OPEN_VIEWS) throw resourceLimitError('Close an unused Quick Connect tab before opening more (limit 64 including ended transcripts).');
  const token = {}; quickViewReservations.add(token); return token;
}
async function launchWithViewSlot(remote, operation) {
  const token = quickEntries.has(remote?.profile?.id) ? reserveQuickView() : null;
  try { return await viewBudget.launch(remote, operation); }
  finally { if (token) quickViewReservations.delete(token); }
}
function finishGenericOpenWaits(error) {
  for (const job of [...genericOpenWaits.values()]) job.finish(error);
}
function deferredGenericOpen(key, r, remote) {
  const existing = genericOpenWaits.get(key);
  if (existing) { existing.validate(); return existing.task; }
  const client = remote.client, shell = remote.shells?.get(key), view = remote.views.get(key);
  const ownerWindow = window, contents = ownerWindow?.webContents, frame = contents?.mainFrame, generation = rendererLoadGeneration;
  const job = { key, remote, client, shell, view, openedView: null, done: false, timer: null, task: null, finish: null, validate() {
    if (quitting) throw new Error('NerdSSHell is closing.');
    if (window !== ownerWindow || !ownerWindow || ownerWindow.isDestroyed() || contents?.isDestroyed?.() || contents !== window.webContents || contents.mainFrame !== frame || frame?.url !== uiURL || rendererLoadGeneration !== generation) throw new Error('The app view changed while opening this shell. Try again after it loads.');
    if (connections.get(r.profile.id) !== r || r.remote !== remote || remote.client !== client || !remote.connected || remote.closing || remote.shells?.get(key) !== shell || !shell || shell.dead || !remote.views.get(key)?.active || remote.views.get(key) !== view && remote.views.get(key) !== job.openedView) throw new Error('This SSH shell changed or disconnected while the app view was reloading.');
  } };
  job.validate();
  const wait = new Promise((resolve, reject) => {
    job.finish = error => {
      if (job.done) return; job.done = true; clearTimeout(job.timer);
      const watched = genericWaitTransports.get(remote);
      watched?.jobs.delete(job);
      if (watched && !watched.jobs.size) {
        watched.client?.off?.('close', watched.closed); remote.off('disconnected', watched.closed); remote.off('ended', watched.ended); remote.off('detached', watched.ended); genericWaitTransports.delete(remote);
      }
      if (!error) { try { job.validate(); } catch (changed) { error = changed; } }
      if (error) { if (genericOpenWaits.get(key) === job) genericOpenWaits.delete(key); reject(error); } else resolve();
    };
  });
  job.task = wait.then(() => {
    job.validate();
    if (rendererReloading) throw new Error('The app view started loading again. Try opening this shell after it finishes.');
    return viewBudget.open(remote, key, () => { const task = remote.open(key); job.openedView = remote.views.get(key); return task; });
  }).finally(() => { if (genericOpenWaits.get(key) === job) genericOpenWaits.delete(key); });
  genericOpenWaits.set(key, job);
  let watched = genericWaitTransports.get(remote);
  if (watched && watched.client !== client) { watched.closed(); watched = genericWaitTransports.get(remote); }
  if (!watched) {
    watched = { client, jobs: new Set(), closed: null, ended: null };
    watched.closed = () => { for (const pending of [...watched.jobs]) pending.finish(new Error('This SSH connection closed while the app view was reloading.')); };
    watched.ended = endedKey => { for (const pending of [...watched.jobs]) if (pending.key === endedKey) pending.finish(new Error('This SSH shell ended while the app view was reloading.')); };
    genericWaitTransports.set(remote, watched); client?.once?.('close', watched.closed); remote.on('disconnected', watched.closed); remote.on('ended', watched.ended); remote.on('detached', watched.ended);
  }
  watched.jobs.add(job);
  job.timer = setTimeout(() => job.finish(new Error('The app view took too long to reload. Try opening this shell again.')), 15000);
  return job.task;
}

function rendererProfile(p) {
  const r = connections.get(p.id), remote = r?.remote;
  if (p.terminalType !== 'generic' || !remote?.connected || remote.closing) return p;
  return { ...p, quickPanes: remote.panes.map(pane => ({ ...pane })), quickState: { state: r.state, detail: r.detail || '' } };
}
function prepareGenericRendererReload() {
  for (const [id, r] of connections) {
    const remote = r.remote;
    if (r.profile.terminalType !== 'generic' || !remote?.connected || remote.closing) continue;
    for (const [key, view] of remote.views) {
      const shell = remote.shells?.get(key);
      if (!view.active || !view.initialized || !shell || shell.dead) continue;
      remote.setOutputPaused?.(key, true);
      // A new identity invalidates old queued input and file-browser ownership.
      // The next open resumes this shell with an honest empty Standard snapshot.
      remote.views.set(key, { ...view, initialized: false });
      fileOperations.cancelView(key); sessionCommands?.forget(key); sessionNotifications?.forget(key); discardOutput(key);
    }
  }
}
function quickPublic(entry) {
  const r = connections.get(entry.id);
  return { ...entry.profile, temporary: true, quick: true, quickPanes: [...entry.panes.values()],
    quickState: { state: r?.state || (entry.pending ? 'connecting' : 'disconnected'), detail: r?.detail || '' } };
}
function quickMetadata(p) {
  return { id: p.id, name: p.name, host: p.host, port: p.port, username: p.username,
    terminalType: 'generic', sessionMode: 'standard', scrollback: p.scrollback,
    autoConnect: false, startup: 'none', rememberPassword: false, record: false };
}
function releaseQuickTransport(entry, discard = false) {
  const id = entry.id, r = connections.get(id);
  entry.controller?.abort(); cancelProfilePrompts(id); fileOperations.cancelProfile(id);
  workbench?.disconnect(id); sessionCommands?.disconnect(id); sessionNotifications?.clearProfile(id);
  if (r) {
    r.wanted = false; r.promptToken = randomUUID(); clearTimeout(r.timer); r.timer = undefined;
    r.remote?.disconnect(); r.remote?.removeAllListeners(); r.secrets = {}; r.remote = null;
    connections.delete(id);
  }
  credentialVersions.delete(id);
  if (discard) for (const key of output.keys()) if (key.startsWith(id + '/')) discardOutput(key);
  entry.profile = quickMetadata(entry.profile);
}
function removeQuick(entry) {
  if (quickEntries.get(entry.id) !== entry) return;
  releaseQuickTransport(entry, true); quickEntries.delete(entry.id); entry.panes.clear();
  emit('quick-removed', { profileId: entry.id });
}
function retainQuick(entry, key) {
  if (quickEntries.get(entry.id) !== entry) return;
  const pane = entry.panes.get(key);
  if (pane) entry.panes.set(key, { ...pane, dead: true });
  Promise.resolve().then(() => {
    if (quickEntries.get(entry.id) !== entry || entry.pending) return;
    const r = connections.get(entry.id);
    if (!r?.remote?.activeShellCount?.()) {
      if (r) publishStatus(r, 'disconnected', 'This temporary SSH shell ended. Enter the address again to start a new connection.');
      releaseQuickTransport(entry);
      if (!entry.panes.size) removeQuick(entry);
    }
  });
}
function closeQuickView(key) {
  const entry = quickEntries.get(String(key).split('/')[0]); if (!entry) return;
  entry.panes.delete(key);
  const r = connections.get(entry.id);
  if (!r?.remote?.activeShellCount?.() && !entry.pending) releaseQuickTransport(entry);
  if (!entry.panes.size && !entry.pending) removeQuick(entry);
}
function cancelPendingQuick() {
  for (const entry of [...quickEntries.values()]) if (entry.pending) { entry.cancelled = true; removeQuick(entry); }
}
async function quickConnect(address) {
  if (pendingQuick >= 4) throw new Error('Finish or cancel a Quick Connect attempt first (limit four at once).');
  if (quickEntries.size >= MAX_OPEN_VIEWS) throw new Error('Close an unused Quick Connect tab before opening more.');
  const defaults = store.data.quickConnect.defaults, target = parseAddress(address, defaults);
  const id = 'quick-' + randomUUID();
  const entry = { id, profile: { id, name: target.host.slice(0, 80), ...target, auth: defaults.auth, keyPath: defaults.keyPath,
    terminalType: 'generic', sessionMode: 'standard', autoConnect: false, startup: 'none', record: false, rememberPassword: false,
    scrollback: 100000 }, panes: new Map(), controller: new AbortController(), pending: true, cancelled: false };
  const reservation = reserveQuickView();
  pendingQuick++;
  try {
    return await viewBudget.launch(null, async launchOptions => {
      quickEntries.set(id, entry); emit('profile', { profile: quickPublic(entry) });
      let username = target.username;
      if (!username) username = await ask({ title: 'Quick Connect username', message: 'Username for ' + target.host,
        secret: false, profileId: id, signal: entry.controller.signal,
        valid: () => quickEntries.get(id) === entry && !entry.cancelled && !quitting });
      if (username === null || entry.cancelled || quickEntries.get(id) !== entry || quitting) throw new Error('Quick Connect cancelled.');
      entry.profile = profile({ ...entry.profile, username });
      emit('profile', { profile: quickPublic(entry) });
      const panes = await connect(id, undefined, launchOptions);
      if (entry.cancelled || quickEntries.get(id) !== entry || !connections.get(id)?.remote?.connected || !connections.get(id)?.remote?.activeShellCount?.() || !panes?.length) throw entry.failure || new Error('Quick Connect cancelled.');
      entry.pending = false;
      try { emit('quick-preferences', store.rememberQuickConnect({ host: entry.profile.host, port: entry.profile.port, username: entry.profile.username })); }
      catch { emit('notice', { message: 'Connected, but the Quick Connect recent destination could not be saved.' }); }
      return { profile: quickPublic(entry), pane: panes[0] };
    });
  } catch (error) { removeQuick(entry); throw error; }
  finally { quickViewReservations.delete(reservation); pendingQuick--; entry.pending = false; }
}
function saveQuickConnect(id, name) {
  const entry = quickEntries.get(id), r = connections.get(id), remote = r?.remote;
  if (!entry || entry.pending || r?.busy || r?.authPrompts || !remote?.connected || remote.closing || !remote.activeShellCount?.()) throw new Error('Only a connected Quick Connect shell can be saved.');
  if (typeof name !== 'string' || !name.trim()) throw new Error('Enter a connection name.');
  const next = profile({ ...r.profile, name: name.trim(), terminalType: 'generic', sessionMode: 'standard', autoConnect: false, startup: 'none', record: false, rememberPassword: false });
  const savedProfile = putProfile(next); // Atomic failure retains the temporary entry and its live shell.
  r.profile = savedProfile; remote.profile = savedProfile;
  if (remote.standard) remote.standard.profile = savedProfile;
  entry.promoted = true; quickEntries.delete(id); entry.controller = null; entry.panes.clear();
  emit('profile', { profile: savedProfile }); return savedProfile;
}
function persistedWorkspace(value) {
  const persistentIds = new Set(store.data.profiles.map(p => p.id));
  for (const [id, r] of connections) if (r.profile.local) persistentIds.add(id);
  const valid = key => typeof key === 'string' && (persistentIds.has(key.split('/')[0]) || /^local:(?:(?:cmd|powershell|pwsh)(?:-admin)?|zsh)$/.test(key.split('/')[0]));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workspace.');
  return { ...value, order: Array.isArray(value.order) ? value.order.filter(valid) : [],
    slots: Array.isArray(value.slots) ? value.slots.map(key => valid(key) ? key : null) : [], active: valid(value.active) ? value.active : '' };
}

async function connect(id, secrets, quickLaunchOptions) {
  const temporary = quickEntries.get(id);
  const p = temporary?.profile || saved(id); let r = connections.get(id);
  if (r?.busy) return;
  if (r?.remote?.connected) return r.remote.panes;
  if (!r) { r = { profile: p, wanted: true, attempts: 0, secrets: {}, state: 'disconnected' }; connections.set(id, r); }
  r.profile = p; r.wanted = true; r.busy = true; clearTimeout(r.timer); r.timer = undefined;
  r.remote?.disconnect();
  r.secrets = secrets || r.secrets; publishStatus(r, 'connecting', 'Signing in…');
  const token = r.promptToken = randomUUID();
  const passwordVersion = temporary ? null : credentialVersion(id); let rememberChoice;
  const active = () => connections.get(id) === r && r.remote === remote && r.wanted && r.promptToken === token && r.state !== 'disconnected' && (!temporary || temporary.promoted || quickEntries.get(id) === temporary && !temporary.cancelled);
  const RemoteClass = MixedRemote;
  const remote = r.remote = new RemoteClass(p, { ask: options => {
    const eligible = !temporary && p.auth === 'password' && options.credentialKind === 'ssh-password' && options.secret === true && credentialVersion(id) === passwordVersion;
    if (temporary) r.authPrompts = (r.authPrompts || 0) + 1;
    const task = ask({ ...options, profileId: id, valid: active, signal: temporary?.controller?.signal,
      rememberPasswordAvailable: eligible && passwords?.isAvailable() === true, rememberPassword: rememberChoice ?? p.rememberPassword,
      onRemember: choice => { if (eligible && credentialVersion(id) === passwordVersion) rememberChoice = choice; } });
    return temporary ? task.finally(() => { r.authPrompts--; }) : task;
  }, secrets: r.secrets, pins: store.data.pins,
    savePin: (target, fp) => {
      if (!active()) throw new Error('Sign-in cancelled.');
      store.pinHost(target, fp);
    },
    trust: async v => {
      if (!active()) return false;
      const accepted = await ask({ kind: 'host-trust', title: 'Verify server identity', profileId: id, valid: active, signal: temporary?.controller?.signal,
        message: `First connection to ${v.host}:${v.port}\n\nFingerprint: ${v.fingerprint}\n\nCompare this fingerprint with a trusted source before continuing. Trusting the key saves this server identity on this device.` });
      return active() && accepted === 'trust';
    } });
  remote.allowDiscovery = p.sessionMode !== 'standard'; // Legacy Standard profiles stay probe-free until explicitly enabled.
  remote.on('panes', panes => { if (!active()) return; if (temporary && !temporary.promoted) for (const pane of panes) temporary.panes.set(pane.key, { ...pane }); emit('panes', { profileId: id, panes }); });
  remote.on('snapshot', (key, snapshot) => { if (!active()) return; discardOutput(key); emit('snapshot', { key, ...snapshot }); });
  remote.on('output', (key, bytes) => { if (!active()) return; if (p.record) { const a = archive(p); a.append(key, bytes); if (a.error && !a.reported) { a.reported = true; emit('notice', { message: 'History recording stopped: ' + a.error.message }); } } queueOutput(key, bytes); });
  remote.on('notice', message => { if (active()) emit('notice', { message }); });
  remote.on('ended', key => { if (!active()) return; fileOperations.cancelView(key); if (isStandardSession(remote, key)) { output.flush(key); emit('standard-ended', { key }); if (temporary) retainQuick(temporary, key); } else { discardOutput(key); emit('ended', { key }); } });
  remote.on('detached', key => { if (!active()) return; fileOperations.cancelView(key); discardOutput(key); emit('detached', { key }); });
  remote.on('disconnected', error => {
    if (!active() || quitting) return;
    if (!temporary) rejectRememberedPassword(p, error, passwordVersion, remote);
    fileOperations.cancelProfile(id); cancelProfilePrompts(id);
    workbench?.disconnect(id); sessionCommands?.disconnect(id);
    for (const key of output.keys()) if (key.startsWith(id + '/')) discardOutput(key);
    remote.disconnect();
    publishStatus(r, 'disconnected', error.message);
    if (temporary && !temporary.promoted) { if (temporary.pending && !temporary.cancelled) temporary.failure = error; for (const key of temporary.panes.keys()) retainQuick(temporary, key); releaseQuickTransport(temporary, true); if (!temporary.panes.size && !temporary.pending) removeQuick(temporary); return; }
    // Auth/trust failures require an explicit user action; network loss uses bounded backoff.
    if (p.sessionMode === 'standard' || error.code === 'NERDSSHELL_HOST_VERIFICATION' || error.level === 'client-authentication') { r.wanted = false; r.secrets = {}; return; }
    retryConnection(id, r);
  });
  try {
    if (!temporary && p.auth === 'password' && p.rememberPassword && r.secrets.password === undefined) {
      let remembered;
      try { remembered = await passwords.get(p); }
      catch (error) {
        if (process.platform !== 'darwin' || error.code !== 'PASSWORD_STORAGE_UNAVAILABLE') throw error;
      }
      if (!active()) { remote.disconnect(); return []; }
      if (remembered != null && credentialVersion(id) === passwordVersion) r.secrets.password = remembered;
    }
    let panes = await remote.connect();
    if (!r.wanted || r.remote !== remote) { remote.disconnect(); return []; }
    if (!temporary && remote.passwordRejected === true) rejectRememberedPassword(p, { level: 'client-authentication' }, passwordVersion, remote, true);
    if (p.sessionMode === 'standard') {
      if (quickLaunchOptions) await remote.createSession('Shell', false, quickLaunchOptions);
      else await viewBudget.launch(remote, launchOptions => remote.createSession('Shell', false, launchOptions));
      panes = remote.panes;
    }
    if (!active()) { remote.disconnect(); return []; }
    if (!temporary) {
      const saving = rememberSuccessfulPassword(p, r, remote, rememberChoice, passwordVersion, active);
      // A macOS permission dialog can stay open independently of the SSH session.
      if (process.platform === 'darwin') saving.catch(() => {});
      else await saving;
    }
    if (!active()) { remote.disconnect(); return []; }
    r.attempts = 0; publishStatus(r, 'connected', `${p.username}@${p.host}`); emit('connected', { profileId: id, panes }); return panes;
  } catch (e) {
    if (!active()) { remote.disconnect(); return []; }
    if (!temporary) rejectRememberedPassword(p, e, passwordVersion, remote);
    cancelProfilePrompts(id);
    remote.disconnect(); publishStatus(r, 'disconnected', e.message);
    if (p.sessionMode === 'standard' || e.level === 'client-authentication' || String(e.code).startsWith('PASSWORD_STORAGE_') || ['NERDSSHELL_HOST_VERIFICATION', 'NERDSSHELL_RESOURCE_LIMIT'].includes(e.code) || /auth|identity|key|cancel|support|passphrase|agent|permission|known_hosts/i.test(e.message)) { r.wanted = false; r.secrets = {}; }
    else if (r.wanted && !quitting) retryConnection(id, r);
    throw e;
  } finally { if (r.promptToken === token) r.busy = false; }
}
function disconnect(id) {
  const quick = quickEntries.get(id);
  if (quick) { quick.cancelled = true; const r = connections.get(id); if (!r && !quick.pending) { removeQuick(quick); return; } if (r) publishStatus(r, 'disconnected', 'Temporary SSH connection closed. Enter the address again to start a new connection.'); for (const key of quick.panes.keys()) quick.panes.set(key, { ...quick.panes.get(key), dead: true }); releaseQuickTransport(quick, true); if (quick.pending || !quick.panes.size) removeQuick(quick); return; }
  workbench?.disconnect(id); sessionCommands?.disconnect(id); sessionNotifications?.clearProfile(id); fileOperations.cancelProfile(id); const r = connections.get(id); if (!r) return; r.promptToken = randomUUID(); r.busy = false; cancelProfilePrompts(id); r.wanted = false; clearTimeout(r.timer); r.timer = undefined; for (const key of output.keys()) if (key.startsWith(`${id}/`)) discardOutput(key); r.remote?.disconnect(); r.secrets = {}; publishStatus(r, 'disconnected', r.profile.sessionMode === 'standard' ? 'Disconnected. Standard shells are not restorable; connect to start a new shell.' : 'Disconnected. Persistent work was left running; Standard shells are not restorable.'); }
function handle(name, fn) {
  ipcMain.handle(`nerdsshell:${name}`, async (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== uiURL) throw new Error('Untrusted request.');
    if (quitting) throw new Error('NerdSSHell is closing.');
    return fn(...args);
  });
}
function registerIPC() {
  passwords ||= new PasswordStore(app.getPath('userData'), safeStorage, { platform: process.platform });
  installDesktopTools({ handle, app, dialog, getWindow: () => window, confirm, adminLaunch: id => workbench.openAdministrator(id) });
  fileOperations.register(handle);
  handle('licenseNotices', async (...args) => {
    if (args.length) throw new Error('License notices take no arguments.');
    const documents = await Promise.all(['LICENSE', 'docs/THIRD-PARTY-NOTICES.md']
      .map(file => fs.promises.readFile(path.join(__dirname, '..', file), 'utf8')));
    return documents.join('\n\n');
  });
  handle('state', () => ({ profiles: [...store.data.profiles.map(rendererProfile), ...[...quickEntries.values()].map(quickPublic)], quickConnect: store.data.quickConnect, workspace: store.data.workspace, appearance: store.data.appearance, notifications: store.data.notifications, sessionDefaults: store.data.sessionDefaults, sessionLimits: { maxOpenViews: MAX_OPEN_VIEWS }, version: app.getVersion(), dataDirectory: app.getPath('userData'), platform: process.platform, macAppStore, rememberPasswordAvailable: passwords.isAvailable() }));
  handle('saveAppearance', value => store.setAppearance(value));
  handle('savePreferences', value => { const saved = store.setPreferences(value); sessionNotifications?.refreshPreferences(); return saved; });
  handle('sessionAttention', (key, state) => sessionNotifications?.update(key, state));
  handle('activeSession', key => sessionNotifications?.setActive(key));
  handle('quickConnect', quickConnect);
  handle('quickConnectDefaults', value => { const next = store.setQuickConnectDefaults(value); emit('quick-preferences', next); return next; });
  handle('quickConnectClearHistory', () => { const next = store.clearQuickConnectHistory(); emit('quick-preferences', next); return next; });
  handle('quickConnectSave', saveQuickConnect);
  handle('saveProfile', async p => { if (quickEntries.has(p?.id)) throw new Error('Use Save connection to preserve this temporary shell.'); p = profile(p); const prior = store.data.profiles.find(x => x.id === p.id), approved = await approveDisconnect(p.id); if (!approved) throw new Error('Connection edit cancelled.'); approved(); if (store.data.profiles.find(x => x.id === p.id) !== prior) throw new Error('Connection settings changed during confirmation. Review them again.');
    if (prior && (!samePasswordTarget(prior, p) || !p.rememberPassword)) { invalidatePassword(p.id); passwords.delete(p.id); }
    if (connections.has(p.id)) { disconnect(p.id); connections.delete(p.id); } return putProfile(p); });
  handle('deleteProfile', async id => { const p = saved(id), consent = disconnectConsent(id); if (!await confirm('Remove saved connection', `Remove ${p.name}?`, 'Persistent sessions and local history files will not be deleted. Any standard SSH shells on this connection will close; their running work may stop.')) return false; consent.validate(); if (saved(id) !== p) throw new Error('Connection settings changed during confirmation. Review them again.'); invalidatePassword(id); passwords.delete(id); disconnect(id); connections.delete(id); store.data.profiles = store.data.profiles.filter(x => x.id !== id); store.save(); credentialVersions.delete(id); return true; });
  handle('forgetPassword', id => forgetPassword(id));
  handle('connect', id => { saved(id); return connect(id); }); handle('disconnect', async id => { const approved = await approveDisconnect(id); if (!approved) return false; approved(); disconnect(id); return true; });
  handle('discover', id => runtime(id).remote.discover());
  handle('open', key => { const { remote } = forKey(key); if (remote.profile.terminalType === 'generic' && (rendererReloading || genericOpenWaits.has(key))) return deferredGenericOpen(key, connections.get(remote.profile.id), remote); return viewBudget.open(remote, key, () => remote.open(key)); });
  installSessionActions({ handle, runtime, connections, forKey, dialog, getWindow: () => window, launchWithViewSlot, afterClose: closeQuickView,
    forget: key => { workbench?.forget(key); sessionCommands?.forget(key); sessionNotifications?.forget(key); fileOperations.cancelView(key); discardOutput(key); } });
  handle('input', (key, data) => { workbench?.assertInput(key); return forKey(key).remote.input(key, data); });
  handle('resize', (key, cols, rows) => { integer(cols, 20, 1000, 'columns'); integer(rows, 5, 500, 'rows'); return forKey(key).remote.resize(key, cols, rows); });
  handle('rename', (key, name) => forKey(key).remote.rename(key, name));
  handle('snapshot', key => forKey(key).remote.snapshot(key));
  handle('workspace', w => store.setWorkspace(persistedWorkspace(w)));
  handle('promptReply', (id, value, remember) => {
    if (value !== null && (typeof value !== 'string' || value.length > 4096) || remember !== undefined && typeof remember !== 'boolean') throw new Error('Invalid response.');
    const done = prompts.get(id); if (remember === true && done && !done.rememberPasswordAvailable) throw new Error('This prompt cannot remember a password.');
    done?.(value, remember);
  });
  handle('ack', (key, epoch, sequence) => { output.ack(key, epoch, sequence); standardBackpressure(key); });
  handle('chooseKey', async () => { const r = await dialog.showOpenDialog(window, { title: 'Choose SSH private key', properties: ['openFile'] }); return r.canceled ? null : r.filePaths[0]; });
  handle('copy', value => { if (typeof value !== 'string' || value.length > 8 * 1024 * 1024) throw new Error('Selection is too large. Export history instead.'); return clipboard.writeText(value); });
  handle('paste', async () => { const text = pasteText(await clipboard.readText()); if (/[\r\n]/.test(text) && !await confirm('Paste multiple lines?', 'The clipboard contains multiple lines.', 'Pasting can execute commands in applications that do not protect multiline input.\n\n' + text.slice(0, 1800))) return null; return text; });
  handle('fullscreen', () => { window.setFullScreen(!window.isFullScreen()); return window.isFullScreen(); });
  handle('history', async (key, query) => { if (typeof query !== 'string' || query.length > 500) throw new Error('Search is too long.'); const p = saved(String(key).split('/')[0]); return archive(p).search(key, query); });
  handle('export', async key => {
    const p = saved(String(key).split('/')[0]);
    const r = await dialog.showSaveDialog(window, { title: 'Export recorded output', defaultPath: `NerdSSHell-${new Date().toISOString().slice(0, 10)}.txt`, filters: [{ name: 'Text', extensions: ['txt'] }] });
    if (r.canceled || !r.filePath) return null;
    const temp = r.filePath + `.${randomUUID()}.tmp`;
    try { await archive(p).exportTo(key, temp); publishExport(temp, r.filePath); } finally { try { fs.unlinkSync(temp); } catch {} }
    return r.filePath;
  });
  handle('dataFolder', () => shell.openPath(app.getPath('userData')));
  installPublicLinks({ handle, shell, allowReleases: !macAppStore });
  workbench = installWorkbench({ handle, connections,
    // The provider gates discovery, command review and direct local launches before any folder dialog.
    shellProvider: macAppStore ? () => [] : undefined,
    getStore: () => store, app, dialog, getWindow: () => window, emit, queueOutput, discardOutput, output, forKey, actionTarget: key => sessionCommands.context(key), launchWithViewSlot, pendingPromptCount: () => prompts.size });
  sessionCommands = installSessionCommands({ handle, connections, forKey, assertInput: key => workbench.assertInput(key),
    resolveAction: (key, id, argument) => workbench.resolvePaneAction(key, id, argument),
    localHostname: require('node:os').hostname,
    confirmDisruptive: async options => {
      const parent = window;
      const valid = () => !quitting && !quitPending && !rendererReloading && parent && parent === window &&
        !parent.isDestroyed() && !parent.webContents.isDestroyed?.() && !options.signal.aborted;
      if (!valid()) return null;
      // A renderer promptReply must not be able to approve a disruptive terminal action.
      const answer = await nativeDialog.showMessageBox(parent, options);
      return valid() ? answer : null;
    } });
}
// Resolve storage before the single-instance lock so upgrades share the same
// owned profile/lock. Explicit CLI profiles keep acceptance and custom profiles
// isolated; packaged builds never honor the source-only test environment.
const storageChoice = selectUserDataDirectory({
  appDataDirectory: app.getPath('appData'), isPackaged: app.isPackaged,
  testDataDirectory: process.env.NERDSSHELL_TEST_DATA,
  userDataOverride: app.commandLine?.getSwitchValue?.('user-data-dir')
});
fs.mkdirSync(storageChoice.directory, { recursive: true, mode: 0o700 });
app.setPath('userData', storageChoice.directory);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  const focusWindow = () => {
    if (!window || window.isDestroyed() || quitting) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  };
  app.on('second-instance', focusWindow);
  if (process.platform === 'darwin') app.on('activate', focusWindow);
  app.whenReady().then(() => {
    // Current AUMID matches the new shortcuts; the pinned installer GUID and
    // explicit storage selection retain upgrades and existing user data.
    if (process.platform === 'win32') app.setAppUserModelId?.(APP_ID);
    protocol.handle('nerdsshell', async request => {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      const asset = assetPath(request.url, request.initiatorOrigin, path.join(__dirname, '..'));
      if (!asset) return new Response('Not found', { status: 404 });
      try { return await net.fetch(pathToFileURL(asset).href); }
      catch (error) { console.error('NerdSSHell UI asset load failed:', error); return new Response('Resource unavailable', { status: 500 }); }
    });
    store = new StateStore(app.getPath('userData')); passwords = new PasswordStore(app.getPath('userData'), safeStorage, { platform: process.platform }); registerIPC();
    if (session) configureScratchpadSpelling(session.defaultSession);
    window = new BrowserWindow({ width: 1440, height: 920, minWidth: 850, minHeight: 540, backgroundColor: '#11151d', title: PRODUCT_NAME,
      ...(process.platform !== 'darwin' ? { icon: path.join(__dirname, '..', WINDOW_ICON) } : {}),
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: true, backgroundThrottling: false } });
    installScratchpadSpelling({ getWindow: () => window, Menu });
    sessionNotifications = createSessionNotifications({ getWindow: () => window, Notification, getPreferences: () => store.data.notifications,
      resolveSession: key => {
        const r = forKey(key), view = r.remote.views.get(key), pane = r.remote.pane(key);
        if (!view?.active || !view.initialized || pane.dead || r.remote.closing) return null;
        return { identity: view, label: `${r.profile.name} · ${pane.sessionName}` };
      }, onActivate: key => emit('attention-activate', { key }), onAudio: data => emit('attention-audio', data) });
    window.on('close', event => { if (!quitting && (standardCount() || app.nerdsshellScratchpadDirty)) { event.preventDefault(); app.quit(); } });
    const currentVersion = app.getVersion(), debugging = !!app.commandLine?.getSwitchValue?.('remote-debugging-port');
    const updateReady = () => rendererHasLoaded && !rendererReloading && !quitting && !quitPending && !window.isDestroyed() && !window.webContents.isDestroyed?.();
    if (!macAppStore && app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64' && path.basename(process.execPath) === PRODUCT_NAME && !debugging) {
      macPreviewUpdater = new MacPreviewUpdater({ currentVersion, fetch: createReleaseFetch(net),
        offer: async (release, signal) => {
          const valid = () => !signal.aborted && updateReady();
          if (!valid()) return false;
          const choice = await queuePrompt({ kind: 'confirmation', title: 'NerdSSHell update ready', message: `NerdSSHell ${release.version} is ready to open.`,
            detail: 'The Apple Silicon preview passed its published checksum and macOS disk image checks. Save your notes and finish any local or Standard SSH work, then quit NerdSSHell before replacing it in Applications.',
            buttons: ['Open Disk Image', 'Not Now'], cancelId: 1, defaultId: 1, signal, valid });
          return choice === 'choice:0' && valid();
        }, notice: message => { if (updateReady()) emit('notice', { message }); },
        openImage: (imagePath, signal) => {
          if (signal.aborted || !updateReady()) throw new Error('The update window is no longer available.');
          return shell.openPath(imagePath);
        } });
    }
    const macMenu = process.platform === 'darwin' && Menu.buildFromTemplate?.([
      macPreviewUpdater ? { role: 'appMenu', submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => { if (updateReady()) macPreviewUpdater.check({ manual: true }).catch(() => {}); } },
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
      ] } : { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] }
    ]);
    Menu.setApplicationMenu(macMenu || null);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', e => e.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    const cancelUpdates = () => {
      startupUpdater?.cancel().catch(() => {});
      macPreviewUpdater?.cancel().catch(() => {});
    };
    window.webContents.on('did-start-loading', () => { rendererLoadGeneration++; finishGenericOpenWaits(new Error('The app view started a new navigation. Try opening this shell again.')); rendererReloading = rendererHasLoaded; if (rendererHasLoaded && !quitting) { prepareGenericRendererReload(); cancelUpdates(); } cancelPendingQuick(); cancelAllPrompts(); });
    window.webContents.on('did-finish-load', () => { rendererHasLoaded = true; rendererReloading = false; finishGenericOpenWaits(); });
    window.webContents.on('destroyed', () => { stopUpdateChecks(); finishGenericOpenWaits(new Error('The app view was destroyed.')); if (!quitting) cancelUpdates(); cancelPendingQuick(); cancelAllPrompts(); });
    window.webContents.on('render-process-gone', () => { finishGenericOpenWaits(new Error('The app view process exited.')); rendererReloading = true; if (!quitting) { prepareGenericRendererReload(); cancelUpdates(); } cancelPendingQuick(); cancelAllPrompts(); });
    return window.loadURL(uiURL).then(() => {
      const windowsEligible = !macAppStore && eligibleStartup({ packaged: app.isPackaged, platform: process.platform, arch: process.arch, executablePath: process.execPath, debugging, currentVersion });
      if (!windowsEligible && !macPreviewUpdater) return;
      let windowsCheckActive = false, firstWindowsCheck = true;
      const offeredVersions = new Set();
      const check = () => {
        if (!updateReady()) return;
        if (macPreviewUpdater) { macPreviewUpdater.check().catch(() => {}); return; }
        // A check is single-flight, including consent, download and installer handoff.
        if (windowsCheckActive || startupUpdater?.ready || startupUpdater?.handoff || startupUpdater?.committed) return;
        windowsCheckActive = true;
        startupUpdater = new StartupUpdater({ currentVersion, fetch: createReleaseFetch(net), quietCheckFailure: !firstWindowsCheck,
          offer: async (release, signal) => {
            if (!updateReady() || offeredVersions.has(release.version) || signal.aborted) return false;
            const choice = await queuePrompt({ kind: 'confirmation', title: 'NerdSSHell update available', message: 'NerdSSHell ' + release.version + ' is available. Upgrade now?',
              detail: 'Published on the official GitHub repository. The Windows installer will be downloaded and checked against its published checksum. It may be unsigned; Windows security and permission prompts still apply. The app will restart, preserving saved connections and Persistent work. Standard/local consoles and unsaved notes receive their normal quit confirmations.',
              buttons: ['Upgrade', 'Not now'], cancelId: 1, defaultId: 1, signal, valid: () => !signal.aborted && updateReady() });
            // The real cancel button returns null; a live dismissal still counts.
            if (!signal.aborted && updateReady()) offeredVersions.add(release.version);
            return choice === 'choice:0' && !signal.aborted && updateReady();
          }, notice: message => emit('notice', { message }), requestQuit: () => app.quit(), armUpdate,
          executablePath: process.execPath, userDataDirectory: app.commandLine?.getSwitchValue?.('user-data-dir') || undefined });
        firstWindowsCheck = false;
        startupUpdater.start().catch(() => {}).finally(() => { windowsCheckActive = false; });
      };
      check();
      updateCheckTimer = setInterval(check, UPDATE_CHECK_INTERVAL_MS);
      updateCheckTimer.unref?.();
    });
  }).catch(e => { console.error('NerdSSHell startup failed:', e); dialog.showErrorBox('NerdSSHell could not start', e.message); app.exit(1); });
  app.on('will-quit', stopUpdateChecks);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); if (quitPending) return; quitPending = true; startupUpdater?.quitAttempt();
    sessionCommands?.cancelPending();
    Promise.resolve().then(async () => {
      const scratchRevision = app.nerdsshellScratchpadRevision || 0;
      if (app.nerdsshellScratchpadDirty && !await confirm('Discard unsaved scratchpad?', 'Quit without saving your scratchpad?', 'Cancel to keep editing or use Save As. Notes are not stored automatically.')) return;
      const approved = await approveDisconnect(); if (!approved) return;
      await startupUpdater?.prepareQuit();
      approved();
      if (app.nerdsshellScratchpadDirty && (app.nerdsshellScratchpadRevision || 0) !== scratchRevision) throw new Error('Scratchpad changed during confirmation. Save it or review quitting again.');
      quitting = true; macPreviewUpdater?.cancel().catch(() => {}); finishGenericOpenWaits(new Error('NerdSSHell is closing.')); sessionNotifications?.dispose();
      cancelPendingQuick();
      for (const id of connections.keys()) disconnect(id);
      for (const done of prompts.values()) done(null);
      fileOperations.abortTransfers();
      await Promise.allSettled([...archives.values()].map(a => a.close()));
      if (startupUpdater?.handoff) await startupUpdater.release();
      app.quit();
    }).catch(async e => { if (startupUpdater?.handoff) { await startupUpdater.cancel(true).catch(() => {}); quitting = false; } emit('notice', { message: e.message }); }).finally(async () => { if (!quitting) await startupUpdater?.cancel().catch(() => {}); quitPending = false; });
  });
}
