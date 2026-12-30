'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// The runtime pins also bind the Chromium fork, applied patches and platform
// credits. Recheck these against all official SDK archives on every update.
const electron = '45.8.2';
const chromium = '156.0.8078.159';
const nodePty = '1.2.0-beta.19';
const ffmpeg = '9db86ce5b5b454dfc96c435f9f0723012980c37f';
const patches = [
  'link_with_loader_path.patch',
  'cherry-pick-f4bee18dadeb.patch',
  'cherry-pick-5eed87f44b0a.patch',
  'cherry-pick-fb424c4f78d1.patch',
  'cherry-pick-42a2a7a2b2ce.patch',
  'cherry-pick-53a707254426.patch',
  'cherry-pick-14908894b769.patch',
  'cherry-pick-878e4c23c639.patch',
  'cherry-pick-69fcec9338cd.patch'
];
const electronLicense = '5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d';
const chromiumCredits = {
  'darwin-arm64': 'c53638bf45845d195cc3db2c21163eb4b515e7c8e4dd2d3637881d4be235f1b8',
  'mas-arm64': 'c53638bf45845d195cc3db2c21163eb4b515e7c8e4dd2d3637881d4be235f1b8',
  'win32-x64': '438eec3367c72097014af514ec0b7ddb3c8cc0830f7f699ab396931ed96ee888'
};

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function checkedText(root, file, expected) {
  // Only source materials in a Windows checkout can be converted to CRLF.
  const text = fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(digest(text), expected, `Review the changed notice source ${file}`);
  return text;
}

function nativeNotices(root, metadata) {
  assert.equal(metadata.electronRuntime?.version, electron, 'Review native notices for the new Electron runtime');
  assert.equal(metadata.build?.electronVersion, electron, 'Review native notices for the builder runtime');
  assert.equal(metadata.electronRuntime?.chrome, chromium, 'Review Chromium and FFmpeg source and notices');
  assert.equal(metadata.dependencies?.['node-pty'], nodePty, 'Review the node-pty native notices');
  const pty = checkedText(root, 'node_modules/node-pty/src/unix/pty.cc',
    'ed94d9d98aa67d4e134cfbcb4643013b17cdfacbcc17906abb22efa9728e51c0');
  const tmux = pty.split('\n').slice(664, 680).map(line => line.replace(/^\/\/ ?/, '')).join('\n');
  const terminal = checkedText(root, 'docs/licenses/Microsoft-Terminal.txt',
    'ad0cf28f3381ca9bb0bf101d127402d44c17bfa0991e1a00bff7ae6679e9dada');
  const octicons = checkedText(root, 'docs/licenses/Octicons.txt',
    'd8e5ea9d8468513d1483a88b97d118bebb5dc27e193292d9fb9687a8f4a03f83');
  const chromiumText = checkedText(root, 'docs/licenses/Chromium.txt',
    '368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b');
  const ffmpegText = checkedText(root, 'docs/licenses/FFmpeg-CREDITS.txt',
    '903a6faa336b60d419bc6eb2bcffe4ca8bd9446735e5de4fcc901c80e9f22327');
  const electronText = checkedText(root, 'node_modules/electron/LICENSE', electronLicense);
  const patchDir = `https://github.com/electron/electron/blob/v${electron}/patches/ffmpeg`;
  const block = text => '```text\n' + text.trimEnd() + '\n```';
  return `# Third-party notices for NerdSSHell

## FFmpeg and source code

NerdSSHell uses libraries from [FFmpeg](https://ffmpeg.org/) under the GNU Lesser General Public License version 2.1 or later. Copyright belongs to the FFmpeg developers and other contributors. The full FFmpeg notices and LGPL text appear below.

For the source bundle, look for NerdSSHell-Electron-${electron}-FFmpeg-source.tar.gz in the distribution materials or contact the [NerdSSHell maintainer](https://github.com/zeidlern/NerdSSHell/blob/main/SUPPORT.md). The upstream sources and changes are identified here.

- [Electron ${electron} dependencies](https://github.com/electron/electron/blob/v${electron}/DEPS) select Chromium ${chromium}.
- [Chromium dependencies](https://github.com/chromium/chromium/blob/${chromium}/DEPS) select [Chromium’s FFmpeg fork at ${ffmpeg}](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/${ffmpeg}/).
- [FFmpeg build rules](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/${ffmpeg}/BUILD.gn) and [platform configurations](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/${ffmpeg}/chromium/config/)

Electron applies these [FFmpeg patches](${patchDir}/.patches) in order.

${patches.map(name => `- [${name}](${patchDir}/${name})`).join('\n')}

## Artwork

The penguin in the NerdSSHell mascot is a stylized adaptation of Tux, created by Larry Ewing (lewing@isc.tamu.edu) using GIMP. Third-party names and marks belong to their respective owners. No endorsement or affiliation is implied.

## Native terminal libraries

The Unix component of [node-pty ${nodePty}](https://github.com/microsoft/node-pty/blob/v${nodePty}/src/unix/pty.cc#L665-L680) incorporates code from tmux.

${block(tmux)}

The Windows build includes [ConPTY and OpenConsole 1.25.260303002](https://github.com/microsoft/node-pty/commit/c11e72b7986df6062f938f43fc238591c47ed18b) from [Microsoft Terminal](https://github.com/microsoft/terminal/blob/c6e7f3244b0c3aef86607db46a4df14e9e95a34a/LICENSE).

${block(terminal)}

## Desktop runtime

See LICENSE.electron.txt and LICENSES.chromium.html for the runtime and bundled components, including Node.js. Find both files in Contents/Resources inside the Mac application bundle or alongside the Windows executable.

### [Electron ${electron}](https://github.com/electron/electron/blob/v${electron}/LICENSE)

${block(electronText)}

### [Chromium ${chromium}](https://github.com/chromium/chromium/blob/${chromium}/LICENSE)

${block(chromiumText)}

### [GitHub Octicons in the Electron sample application](https://github.com/electron/electron/blob/92d1a918d11316d88acb9b483b10ef1bfbb465b7/default_app/octicon/LICENSE)

${block(octicons)}

### [FFmpeg credits and license](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/${ffmpeg}/CREDITS.chromium)

${block(ffmpegText)}

`;
}

function verifyNativeNotices(root, metadata, notices) {
  assert.ok(notices.startsWith(nativeNotices(root, metadata)), 'Missing or altered native, artwork or runtime notices');
}

function verifyRuntimeNotices(directory, platform) {
  assert.ok(Object.hasOwn(chromiumCredits, platform), 'Unknown runtime notice platform');
  for (const [file, expected] of [['LICENSE.electron.txt', electronLicense], ['LICENSES.chromium.html', chromiumCredits[platform]]]) {
    const source = path.join(directory, file);
    assert.ok(fs.lstatSync(source).isFile(), `Expected ordinary runtime notice ${file}`);
    assert.equal(digest(fs.readFileSync(source)), expected, `Packaged ${file} differs from the official ${platform} runtime`);
  }
}

module.exports = { nativeNotices, verifyNativeNotices, verifyRuntimeNotices };
