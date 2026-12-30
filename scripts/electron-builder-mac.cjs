'use strict';
const { build } = require('../package.json');

module.exports = {
  appId: build.appId,
  productName: build.productName,
  copyright: build.copyright,
  electronVersion: build.electronVersion,
  electronDownload: build.electronDownload,
  asar: build.asar,
  electronFuses: build.electronFuses,
  npmRebuild: build.npmRebuild,
  directories: build.directories,
  files: [
    ...build.files.filter(pattern => !pattern.includes('/prebuilds/')),
    '!src/{elevated-console.cs,installer-safety.nsh,update-runner.ps1}',
    '!node_modules/node-pty/prebuilds/{win32-*,darwin-x64,linux-*}/**/*'
  ],
  asarUnpack: ['node_modules/node-pty/prebuilds/darwin-arm64/{pty.node,spawn-helper}'],
  mac: {
    category: 'public.app-category.developer-tools',
    extendInfo: { NSLocalNetworkUsageDescription: 'Connect over SSH and SFTP to the servers you choose on your local network.' },
    // Both local and Developer ID signing run after Electron Builder finishes the bundle.
    identity: null,
    notarize: false
  }
};
