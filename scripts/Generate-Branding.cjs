'use strict';

// Offline, opt-in artwork export. Only the verified SDK performs image decoding.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { assertVersions, sdkExecutable } = require('./lib/electron-sdk.cjs');
const { PRODUCT_NAME, TAGLINE, ICON_SIZES, ICO_SIZES, WINDOW_ICON } = require('../src/branding.cjs');

const root = path.resolve(__dirname, '..');
const production = 'assets/branding/nerdsshell/production';
const approved = require('../assets/branding/nerdsshell/production/manifest.json');
const themes = ['light', 'dark'];
const microSizes = [16, 20, 24];
const icon = (theme, size) => `ui/branding/app-${theme}-${size}.png`;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const write = (dir, name, bytes) => fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx' });

function render(dir, nativeImage) {
  const masters = {};
  for (const theme of [...themes, 'micro']) {
    const name = `app-${theme}-master.png`;
    const bytes = fs.readFileSync(path.join(dir, production, name));
    assert.equal(hash(bytes), approved.masterSha256[name], `Unapproved master: ${name}`);
    const image = nativeImage.createFromBuffer(bytes);
    const { width, height } = image.getSize();
    assert.ok(width === height && width >= 512, `Invalid decoded master: ${name}`);
    const pixels = image.toBitmap();
    let transparent = false, opaque = false;
    for (let i = 3; i < pixels.length && !(transparent && opaque); i += 4) {
      transparent ||= pixels[i] === 0;
      opaque ||= pixels[i] === 255;
    }
    assert.ok(transparent && opaque, `${name} requires transparent and opaque pixels`);
    masters[theme] = image;
  }
  for (const theme of themes) {
    for (const size of ICON_SIZES) {
      const master = microSizes.includes(size) ? masters.micro : masters[theme];
      write(dir, icon(theme, size), master.resize({ width: size, height: size, quality: 'best' }).toPNG());
    }
  }
}

function windowsIcon(frames) {
  // The ICO directory uses zero for 256px. Each frame is an untouched dark PNG.
  const table = Buffer.alloc(6 + 16 * frames.length);
  table.writeUInt16LE(1, 2);
  table.writeUInt16LE(frames.length, 4);
  let offset = table.length;
  frames.forEach((frame, index) => {
    const entry = 6 + 16 * index;
    table[entry] = table[entry + 1] = ICO_SIZES[index] % 256;
    table.writeUInt16LE(1, entry + 4);
    table.writeUInt16LE(32, entry + 6);
    table.writeUInt32LE(frame.length, entry + 8);
    table.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
  });
  return Buffer.concat([table, ...frames]);
}

function wordmark(theme, png, tagline) {
  const foreground = theme === 'dark' ? '#f4f7fb' : '#142636';
  const secondary = theme === 'dark' ? '#b5c1cf' : '#526174';
  const subline = tagline ? `    <text x="235" y="173" font-size="29" fill="${secondary}" textLength="775" lengthAdjust="spacingAndGlyphs">${TAGLINE}</text>\n` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="220" viewBox="0 0 1040 220" role="img" aria-labelledby="title">
  <title id="title">${PRODUCT_NAME}${tagline ? ' — ' + TAGLINE : ''}</title>
  <image x="0" y="0" width="220" height="220" href="data:image/png;base64,${png.toString('base64')}"/>
  <g font-family="Segoe UI, Arial, sans-serif">
    <text x="235" y="${tagline ? 127 : 144}" font-size="100" font-weight="700" fill="${foreground}" textLength="775" lengthAdjust="spacingAndGlyphs">Nerd<tspan fill="#00aaf0">SSH</tspan>ell</text>
${subline}  </g>
</svg>
`;
}

function generate(output, scratch) {
  const { pngDimensions, verifySourceBranding } = require('./Verify-Branding.cjs');
  const dir = path.join(scratch, 'artwork');
  fs.mkdirSync(path.join(dir, production), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ui/branding'), { recursive: true });
  const masterSha256 = {};
  for (const theme of [...themes, 'micro']) {
    const name = `app-${theme}-master.png`;
    const bytes = fs.readFileSync(path.join(root, production, name));
    masterSha256[name] = hash(bytes);
    assert.equal(masterSha256[name], approved.masterSha256[name], `Unapproved master: ${name}`);
    const [width, height] = pngDimensions(bytes);
    assert.ok(width === height && width >= 512, `Expected square RGBA master: ${name}`);
    write(dir, `${production}/${name}`, bytes);
  }

  const env = { ...process.env, NERDSSHELL_BRANDING_STAGE: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const child = spawnSync(path.resolve(sdkExecutable()), [__filename, '--user-data-dir=' + path.join(scratch, 'profile')], {
    cwd: root, env, windowsHide: true, stdio: 'inherit', timeout: 60000, killSignal: 'SIGKILL'
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, 'Electron artwork rendering failed');

  const read = name => fs.readFileSync(path.join(dir, name));
  const names = [WINDOW_ICON];
  write(dir, WINDOW_ICON, windowsIcon(ICO_SIZES.map(size => read(icon('dark', size)))));
  for (const theme of themes) {
    names.push(...ICON_SIZES.map(size => icon(theme, size)));
    for (const tagline of [false, true]) {
      const name = `${production}/wordmark-${theme}${tagline ? '-tagline' : ''}.svg`;
      write(dir, name, wordmark(theme, read(icon(theme, 256)), tagline));
      names.push(name);
    }
  }
  const manifest = {
    productName: PRODUCT_NAME, tagline: TAGLINE, design: approved.design, referenceCommit: approved.referenceCommit,
    pngSizes: ICON_SIZES, icoSizes: ICO_SIZES, microSizes, masterSha256,
    outputs: Object.fromEntries(names.sort().map(name => [name, hash(read(name))]))
  };
  write(dir, production + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  verifySourceBranding(dir);
  fs.mkdirSync(output, { mode: 0o700 });
  for (const folder of ['assets', 'ui']) {
    fs.cpSync(path.join(dir, folder), path.join(output, folder), { recursive: true, force: false, errorOnExist: true });
  }
  const { assets, frames } = verifySourceBranding(output);
  console.log(`Verified ${assets} assets and ${frames} ICO frames in ${output}`);
}

if (process.versions.electron) {
  const { app, nativeImage } = require('electron');
  try {
    assertVersions(process.versions);
    app.dock?.hide();
    render(process.env.NERDSSHELL_BRANDING_STAGE, nativeImage);
    app.exit(0);
  } catch (error) {
    console.error(error.message);
    app.exit(1);
  }
} else if (require.main === module) {
  try {
    assert.ok(process.argv.length === 3 && process.argv[2].trim() && !process.argv[2].startsWith('-'),
      'Usage: node scripts/Generate-Branding.cjs <new-output-directory>');
    const output = path.resolve(process.argv[2]);
    assert.ok(!fs.existsSync(output), 'Choose a new output directory. Existing artwork is never overwritten.');
    const scratch = fs.mkdtempSync(path.join(path.dirname(output), '.branding-'));
    try { generate(output, scratch); }
    finally { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
