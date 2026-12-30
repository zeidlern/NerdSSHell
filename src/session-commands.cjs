'use strict';
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { scriptText } = require('./action-catalog.cjs');
const CONFIRMATION_TIMEOUT_MS = 180000;

/** Match xterm's paste line endings and negotiated bracketed-paste behavior. */
function commandInput(code, bracketedPaste) {
  if (typeof bracketedPaste !== 'boolean') throw new Error('Invalid terminal paste mode.');
  const text = scriptText(code).replace(/\n/g, '\r');
  // One input event owns the whole paste and its Enter. Other keys/actions
  // cannot interleave between them in the existing per-view transport queue.
  return (bracketedPaste ? '\x1b[200~' + text + '\x1b[201~' : text) + '\r';
}

function destination({ runtime, remote }, localHostname) {
  const profile = runtime.profile;
  // The label comes from the live connection. Remote output, pane titles and
  // renderer-supplied strings must never choose or disguise a destination.
  const fields = profile.local ? ['id', 'local', 'name'] : ['id', 'local', 'name', 'username', 'host', 'port'];
  if (!remote.profile || fields.some(key => profile[key] !== remote.profile[key]) || !profile.name ||
      (!profile.local && (!profile.host || !profile.username || !Number.isInteger(profile.port)))) {
    throw new Error('Cannot verify the session destination. Command was not sent.');
  }
  const display = value => value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  const host = display(profile.local ? localHostname() : profile.host);
  if (!host) throw new Error('Cannot verify the session destination. Command was not sent.');
  if (profile.local) return `LOCAL · ${host} · ${display(profile.name)}`;
  const address = host.includes(':') ? `[${host}]` : host;
  return `REMOTE · ${display(profile.username)}@${address}:${profile.port}\nProfile · ${display(profile.name)}`;
}

// The menu token remains valid for normal input after a deliberate unlock.
// A pending approval must not survive even a lock/unlock cycle or channel swap.
function captureConfirmation(owner, localHostname) {
  const { runtime, remote, view, key } = owner;
  const { sessionId, sessionToken, paneId } = remote.pane(key);
  const profile = runtime.profile, label = destination(owner, localHostname);
  const record = remote.shells?.get(key), shellSerial = record?.serial, inputSerial = view.inputSerial;
  const control = remote.controls?.get(sessionId), stream = control?.stream;
  const samePane = pane => pane?.key === key && pane.sessionId === sessionId &&
    pane.sessionToken === sessionToken && pane.paneId === paneId && !pane.dead;
  function validate() {
    const channelChanged = record
      ? !record.stream || record.stream.destroyed || record.serial !== shellSerial
      : remote.controls?.get(sessionId) !== control || !control?.verified || control.closed ||
        control.sessionToken !== sessionToken || !stream || stream.destroyed || control.stream !== stream;
    if (channelChanged || !samePane(view.pane) || !samePane(remote.pane(key)) || view.inputSerial !== inputSerial ||
        runtime.profile !== profile || destination(owner, localHostname) !== label) {
      throw new Error('The terminal changed during confirmation. No input was sent.');
    }
  }
  validate();
  return { label, validate };
}

function installSessionCommands({ handle, connections, forKey, assertInput, resolveAction, confirmDisruptive, localHostname }) {
  let pending;
  // Weak keys release closed views without retaining their transport or data.
  const targets = new WeakMap();
  function capture(key) {
    if (typeof key !== 'string' || key.length > 240) throw new Error('Choose a valid session.');
    const runtime = forKey(key), remote = runtime.remote, view = remote.views.get(key), pane = remote.pane(key);
    if (!remote.connected || remote.closing || !view?.active || !view.initialized) throw new Error('The session is not ready. Command was not sent.');
    const token = pane.sessionToken, snapshot = view.snapshotSerial, client = remote.client;
    const record = remote.shells?.get(key), stream = record?.stream;
    return { runtime, remote, view, key, validate() {
      if (connections.get(runtime.profile.id) !== runtime || runtime.remote !== remote || !remote.connected || remote.closing ||
          remote.client !== client || remote.views.get(key) !== view || !view.active || !view.initialized ||
          view.snapshotSerial !== snapshot || remote.pane(key).sessionToken !== token ||
          remote.shells?.get(key) !== record || record?.stream !== stream || record?.dead || record?.channelClosed) {
        throw new Error('The session connection or identity changed. Command was not sent or retried. Select it again in the current session.');
      }
    } };
  }
  function context(key) {
    const owner = capture(key), prior = targets.get(owner.view);
    if (prior) {
      try { prior.owner.validate(); return prior.token; } catch { /* A new snapshot requires a new menu target. */ }
    }
    const token = randomUUID(); targets.set(owner.view, { token, owner }); return token;
  }
  handle('paneActionRun', async (key, request) => {
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
        Object.keys(request).some(name => !['target', 'actionId', 'argument', 'bracketedPaste'].includes(name)) ||
        typeof request.target !== 'string' || request.target.length !== 36 ||
        typeof request.actionId !== 'string' || request.actionId.length > 100 ||
        request.argument !== undefined && (typeof request.argument !== 'string' || request.argument.length > 128)) {
      throw new Error('Choose an action from this session’s current menu.');
    }
    const owner = capture(key), target = targets.get(owner.view);
    if (!target || target.token !== request.target || target.owner.key !== key) throw new Error('The session action menu changed. Select the command again.');
    target.owner.validate(); assertInput(key);
    // The main process resolves the stable ID against saved configuration and
    // the real target OS/shell. Renderer code and platform claims are rejected.
    const { actionId, argument = '', bracketedPaste } = request;
    const plan = resolveAction(key, actionId, argument);
    if (plan.shell === 'cmd' && plan.code.split(/\r\n?|\n/).some(line => line.length > 8191)) {
      throw new Error('A Command Prompt input line exceeds 8,191 characters. Command was not sent.');
    }
    const input = commandInput(plan.code, bracketedPaste);
    if (plan.risk === 'disruptive') {
      if (plan.id !== actionId) throw new Error('The selected action changed. Command was not sent.');
      if (pending) throw new Error('A command confirmation is already open. Close it first.');
      const approvedPlan = { ...plan }, confirmation = captureConfirmation(owner, localHostname);
      const controller = new AbortController(), expires = Date.now() + CONFIRMATION_TIMEOUT_MS;
      pending = { key, controller };
      const timer = setTimeout(() => controller.abort(), CONFIRMATION_TIMEOUT_MS);
      try {
        const answer = await confirmDisruptive({
          type: 'warning', title: 'Confirm terminal action', message: `${plan.title}?\n${confirmation.label}`,
          detail: [plan.description, plan.note,
            'The label identifies the outer terminal. The current program receives the command and Enter. Check for a nested SSH session, another program or unfinished input.',
            plan.code].filter(Boolean).join('\n\n'),
          buttons: ['Run command', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, signal: controller.signal
        });
        if (answer?.response !== 0 || controller.signal.aborted || Date.now() >= expires) {
          throw new Error('Command cancelled. No input was sent.');
        }
        target.owner.validate(); assertInput(key); confirmation.validate();
        if (targets.get(owner.view) !== target || !isDeepStrictEqual(resolveAction(key, actionId, argument), approvedPlan)) {
          throw new Error('The session or command changed during confirmation. No input was sent. Review it again.');
        }
      } finally {
        clearTimeout(timer);
        pending = undefined;
      }
    }
    target.owner.validate(); assertInput(key);
    // No await for ordinary actions or between final validation and admission.
    await owner.remote.input(key, input);
    return { key, actionId, title: plan.title };
  });
  return {
    context,
    cancelPending() { pending?.controller.abort(); },
    forget(key) {
      if (pending?.key === key) pending.controller.abort();
      const view = connections.get(String(key).split('/')[0])?.remote?.views?.get(key);
      if (view) targets.delete(view);
    },
    disconnect(id) {
      if (pending?.key.startsWith(id + '/')) pending.controller.abort();
      for (const view of connections.get(id)?.remote?.views?.values() || []) targets.delete(view);
    }
  };
}
module.exports = { commandInput, installSessionCommands };
