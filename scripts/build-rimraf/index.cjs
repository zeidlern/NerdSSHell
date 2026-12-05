'use strict';

const { rm, rmSync } = require('node:fs');

// temp 0.9.4 cleans up paths it created, using the callback and sync APIs.
// File and directory names are literal paths, including on Windows.
function cleanupOptions({ maxBusyTries = 3 } = {}) {
  return { recursive: true, force: true, maxRetries: maxBusyTries, retryDelay: 100 };
}

function cleanup(file, options, callback) {
  rm(file, cleanupOptions(options), callback);
}

cleanup.sync = (file, options) => rmSync(file, cleanupOptions(options));

module.exports = cleanup;
