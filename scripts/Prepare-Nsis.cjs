'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');

// Review the installed app-builder-lib template again when updating the lock.
const upstreamSha256 = '74c4dbb4163cdd90ca4850b75d304e916235c882d6af7b5cdad63bffbc977072';
const preparedSha256 = '1b40d98797834bc76570fd0196e49b254014f1ace91d855d4222661caee1b5e1';
const sameScopeUninstall = '!insertmacro uninstallOldVersion SHELL_CONTEXT';
const crossScopeUninstall = [
  '${if} $installMode == "all"',
  '  !insertmacro uninstallOldVersion HKEY_CURRENT_USER',
  '  !insertmacro handleUninstallResult HKEY_CURRENT_USER',
  '${endIf}',
  ''
].join('\n');
const selectedScopeOnly = '; Upgrade only the selected installation scope.\n!define NERDSSHELL_SCOPE_UNINSTALL\n';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function prepareTemplate(filename) {
  const source = fs.readFileSync(filename);
  const digest = sha256(source);
  if (digest === preparedSha256) return;
  if (digest !== upstreamSha256) throw new Error('Review the changed NSIS install section before building an installer.');

  const prepared = source.toString('utf8')
    .replace(sameScopeUninstall, '!insertmacro NerdSSHellCheckInstallScope\n' + sameScopeUninstall)
    .replace(crossScopeUninstall, selectedScopeOnly);
  if (sha256(prepared) !== preparedSha256) throw new Error('The prepared NSIS install section did not match the reviewed template.');
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, prepared, { flag: 'wx' });
    fs.renameSync(temporary, filename);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function artifactBuildStarted({ targetPresentableName }) {
  if (targetPresentableName !== 'nsis') return;
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const appBuilder = path.dirname(builderRequire.resolve('app-builder-lib/package.json'));
  prepareTemplate(path.join(appBuilder, 'templates', 'nsis', 'installSection.nsh'));
}

module.exports = { artifactBuildStarted, prepareTemplate };
