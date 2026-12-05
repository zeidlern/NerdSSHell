'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function handlers(isMac = false) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');
  const start = source.indexOf('function handleTerminalClipboard(');
  const end = source.indexOf("window.addEventListener('beforeunload'", start);
  assert.ok(start >= 0 && end > start, 'terminal shortcut listeners must be present');
  const listeners = new Map(), calls = [], copies = [];
  const host = {};
  const terminal = { hasSelection: () => true };
  const view = { host, terminal };
  const context = {
    isMac,
    document: {
      querySelector: () => null,
      addEventListener: (type, handler, capture) => listeners.set(type, { handler, capture })
    },
    views: new Map([['disposable-pane', view]]),
    paste: async key => { calls.push(key); },
    copySelection: async selection => { copies.push(selection); },
    run: task => task
  };
  vm.runInNewContext(source.slice(source.indexOf('function primaryModifier('), source.indexOf('api.onEvent(event => {')) + source.slice(start, end), context);
  return { listeners, calls, copies, host, terminal, context };
}

function event(host, key = 'v', modifiers = {}) {
  let prevented = 0, stopped = 0;
  return {
    type: 'keydown', key, ctrlKey: true, altKey: false, shiftKey: false, ...modifiers,
    target: { closest: selector => selector === '.terminal-host' ? host : null },
    preventDefault: () => prevented++, stopImmediatePropagation: () => stopped++,
    get prevented() { return prevented; }, get stopped() { return stopped; }
  };
}

test('Ctrl+V in a terminal uses the confirmed paste path exactly once', () => {
  const { listeners, calls, host } = handlers();
  assert.equal(listeners.get('keydown').capture, true, 'shortcut must run before xterm key handling');
  const e = event(host);
  listeners.get('keydown').handler(e);
  assert.deepEqual(calls, ['disposable-pane']);
  assert.equal(e.prevented, 1, 'native paste must be suppressed to avoid duplicate input');
  assert.equal(e.stopped, 1);
});

test('Ctrl+V outside a terminal keeps normal text-field paste behavior', () => {
  const { listeners, calls } = handlers();
  const e = event(null);
  listeners.get('keydown').handler(e);
  assert.deepEqual(calls, []);
  assert.equal(e.prevented, 0);
  assert.equal(e.stopped, 0);
});

test('native paste events still use the confirmed path for menu paste', () => {
  const { listeners, calls, host } = handlers();
  const e = event(host);
  listeners.get('paste').handler(e);
  assert.deepEqual(calls, ['disposable-pane']);
  assert.equal(e.prevented, 1);
  assert.equal(e.stopped, 1);
});

test('Windows Control+C copies a selection and sends an interrupt without one', () => {
  const { copies, context, host, terminal } = handlers();
  const pane = { key: 'disposable-pane' };
  assert.equal(context.handleTerminalKey(event(host, 'c'), terminal, pane), false);
  assert.deepEqual(copies, [terminal]);
  terminal.hasSelection = () => false;
  assert.equal(context.handleTerminalKey(event(host, 'c'), terminal, pane), true);
  assert.equal(context.handleTerminalKey(event(host, 'c', { shiftKey: true }), terminal, pane), false);
});

test('Mac Command+V uses confirmed paste only for the focused terminal', () => {
  const { listeners, calls, host } = handlers(true), onKey = listeners.get('keydown').handler;
  const command = { metaKey: true, ctrlKey: false }, field = event(null, 'v', command), pane = event(host, 'v', command);
  onKey(field); onKey(event(host)); onKey(pane);
  assert.deepEqual(calls, ['disposable-pane']);
  assert.equal(field.prevented, 0);
  assert.equal(pane.prevented, 1); assert.equal(pane.stopped, 1);
});

test('Mac Command+C copies the terminal selection while Control+C is passed to xterm', () => {
  const { listeners, copies, context, host, terminal } = handlers(true);
  const command = { metaKey: true, ctrlKey: false }, pane = { key: 'disposable-pane', local: true };
  const cmdC = event(host, 'c', command);
  assert.equal(context.handleTerminalKey(event(host, 'c'), terminal, pane), true);
  assert.equal(context.handleTerminalKey(cmdC, terminal, pane), false);
  assert.equal(cmdC.prevented, 1);
  assert.deepEqual(copies, [terminal]);
  const menuCopy = listeners.get('copy').handler, fieldCopy = event(null, 'c', command);
  menuCopy(fieldCopy); menuCopy(event(host, 'c', command));
  assert.equal(fieldCopy.prevented, 0); assert.deepEqual(copies, [terminal, terminal]);
  terminal.hasSelection = () => false;
  assert.equal(context.handleTerminalKey(event(host, 'c', command), terminal, pane), false);
  assert.deepEqual(copies, [terminal, terminal]);
});

test('Mac Option shortcuts still work when the displayed key is a different character', () => {
  const { context, host } = handlers(true), modifiers = { metaKey: true, ctrlKey: false, altKey: true };
  const quick = event(host, 'œ', { ...modifiers, code: 'KeyQ' });
  assert.equal(context.isQuickConnectShortcut(quick), true);
  assert.equal(context.isAppShortcut(quick), true);
  assert.equal(context.layoutShortcutKey(event(host, '¡', { ...modifiers, code: 'Digit1' })), '1');
  assert.equal(context.isAppShortcut(event(host, 'Tab', { metaKey: true, ctrlKey: false })), false, 'The system owns Command+Tab');
  assert.equal(context.isAppShortcut(event(host, 'Tab')), true, 'Control+Tab still switches terminal tabs');
});
