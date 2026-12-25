'use strict';

// ssh2 2.0.0 retries a successful SSH key factor and uses the global
// password for a password-change request even with a per-attempt authHandler.
// Apply the two protocol corrections only to the reviewed registry bytes.
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const file = require.resolve('ssh2/lib/client.js');
const upstream = 'f4c276f7d9b43d64bfff94af8dd1997d521323866bafbc3eb508ce4d25e60559';
const reviewed = 'a24193bd9c0aec99c0dd77842e119dca6833c2f3e1d09abcbe6e8a52ddc931e3';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const source = fs.readFileSync(file, 'utf8');
if (hash(source) !== reviewed) {
  assert.equal(hash(source), upstream, 'Review the SSH client compatibility changes for this dependency');
  const patched = source.replace('USERAUTH_FAILURE: (p, authMethods, partialSuccess) => {', `$&
          if (partialSuccess) {
            curPartial = true;
            curAuthsLeft = authMethods;
            return tryNextAuth();
          }`).replace('this.config.username,\n                this.config.password,\n                newPassword',
    'curAuth.username,\n                curAuth.password,\n                newPassword');
  assert.equal(hash(patched), reviewed);
  const stage = file + '.' + randomUUID();
  try {
    fs.writeFileSync(stage, patched, { flag: 'wx' });
    fs.renameSync(stage, file);
  } finally { fs.rmSync(stage, { force: true }); }
}
