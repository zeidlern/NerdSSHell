'use strict';

const { PassThrough, Writable } = require('node:stream');
const { create, extract: extractTar } = require('node-tar');

function extract(options) {
  if (options.file) return extractTar(options);

  const input = new PassThrough();
  const extraction = extractTar({ ...options, input: input.iterator({ destroyOnReturn: false }) });
  const output = new Writable({
    write(chunk, encoding, done) {
      input.write(chunk, encoding, done);
    },
    final(done) {
      input.end();
      extraction.then(() => done(), done);
    },
    destroy(error, done) {
      input.destroy();
      done(error);
    }
  });
  // Tar 8 can finish reading before the HTTP response ends. Node-gyp still
  // needs the entire upstream response through its checksum stream.
  extraction.then(() => input.resume(), error => output.destroy(error));
  return output;
}

module.exports = { create, extract };
