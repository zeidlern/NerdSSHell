'use strict';

const mac = require('./electron-builder-mac.cjs');
const { version } = require('../package.json');

// Only the separate, unsigned staging command uses this configuration.
module.exports = {
  ...mac,
  publish: null, // Also suppress the default GitHub app-update.yml in MAS resources.
  directories: { output: `dist/mas-unsigned-${version}` },
  electronDownload: { checksums: {
    'electron-v45.8.2-mas-arm64.zip': '816591a70063b1fb114c9eb9d76b3082d0e0b1586700119f4f559bf1922ccc2a'
  } },
  files: [
    ...mac.files,
    '!src/{mac-preview-updater,release-updater,release-transport,update-handoff}.cjs',
    '!node_modules/node-pty/{prebuilds,lib,typings}/**/*'
  ],
  asarUnpack: [],
  extraResources: [{ from: 'scripts/mas/PrivacyInfo.xcprivacy', to: 'PrivacyInfo.xcprivacy' }],
  mac: { ...mac.mac, target: [{ target: 'mas', arch: ['arm64'] }] },
  mas: {
    identity: null,
    type: 'distribution',
    entitlements: 'scripts/mas/entitlements.plist',
    entitlementsInherit: 'scripts/mas/entitlements.inherit.plist'
  }
};
