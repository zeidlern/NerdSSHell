'use strict';

// ssh2 1.17.0 retries a successful SSH key factor and uses the global
// password for a password-change request even with a per-attempt authHandler.
// Apply the two protocol corrections only to the reviewed registry bytes.
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const file = require.resolve('ssh2/lib/client.js');
const upstream = 'edd3484daa9d942bc5a6412edc9cf11f85df40b2db10b07877bbfe694beac7f4';
const reviewed = '7205a8c2093893d06c320e46e0288ffcd77e41c963e3addfe81154bbed269f92';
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
