'use strict';

// Synthetic terminal output for screenshots. Nothing in this file runs a command.
const color = (code, text) => '\x1b[' + code + 'm' + text + '\x1b[0m';
const cyan = text => color('1;36', text);
const green = text => color('1;32', text);
const yellow = text => color('1;33', text);
const gray = text => color('90', text);
const white = text => color('1;37', text);
const shell = (user, path) => green(user + '@lab') + gray(':') + cyan(path) + '$ ';

const workspace = [
  shell('dev', '~/projects/atlas') + 'git status -sb',
  cyan('## feature/local-search'),
  green(' M') + ' src/search/index.ts',
  green(' M') + ' tests/retrieval.test.ts',
  '',
  shell('dev', '~/projects/atlas') + 'cat PLAN.md',
  '',
  white('  Local document search'),
  gray('  ────────────────────────────────────'),
  '  ' + green('✓') + ' Parse Markdown and plain text',
  '  ' + green('✓') + ' Keep stable paragraph IDs',
  '  ' + green('✓') + ' Rank passages by relevance',
  '  ' + cyan('›') + ' Include the source in each answer',
  '',
  shell('dev', '~/projects/atlas') + 'npm test',
  '',
  gray('  Running the local test suite'),
  green('  PASS') + '  search/index.test.ts',
  green('  PASS') + '  search/sources.test.ts',
  green('  PASS') + '  cases/empty-input.test.ts',
  '',
  green('  All checks passed'),
  '',
  shell('dev', '~/projects/atlas') + 'git diff --stat',
  '  src/search/index.ts       |  ' + green('++++++') + color('31', '--'),
  '  tests/retrieval.test.ts   |  ' + green('+++++'),
  '',
  shell('dev', '~/projects/atlas') + ''
];

const service = [
  shell('ops', '~/services') + 'tail -f atlas.log',
  '',
  gray('  09:38:12') + cyan('  INFO  ') + 'Starting local model server',
  gray('  09:38:13') + cyan('  INFO  ') + 'Reading model configuration',
  gray('  09:38:15') + cyan('  INFO  ') + 'Loading tokenizer',
  gray('  09:38:17') + cyan('  INFO  ') + 'Connecting vector store',
  gray('  09:38:20') + green('  READY ') + 'Listening on localhost',
  '',
  white('  Indexing workspace'),
  gray('  ────────────────────────────────────'),
  '  docs/getting-started.md       ' + green('done'),
  '  docs/architecture.md          ' + green('done'),
  '  docs/troubleshooting.md       ' + green('done'),
  '  notes/release-checklist.md    ' + green('done'),
  '',
  gray('  09:39:01') + green('  READY ') + 'Search index loaded',
  gray('  09:39:08') + cyan('  GET   ') + '/health            ' + green('200'),
  gray('  09:39:12') + cyan('  POST  ') + '/v1/embeddings     ' + green('200'),
  gray('  09:40:44') + cyan('  POST  ') + '/v1/search         ' + green('200'),
  '',
  yellow('  Watching for changes…'),
  ''
];

const review = [
  shell('dev', '~/projects/atlas') + 'cat REVIEW.md',
  '',
  cyan('  Code review') + gray('  /  search results'),
  '',
  '  Include the document name in every citation.',
  '  Link each snippet to its original paragraph.',
  '',
  '  ' + green('✓') + ' Group results by source',
  '  ' + green('✓') + ' Handle duplicate file names',
  '  ' + yellow('○') + ' Test renaming a document',
  '',
  shell('dev', '~/projects/atlas')
];

const server = [
  shell('ops', '/srv/atlas') + 'ls -F',
  cyan('config/    docs/    models/    tests/'),
  'README.md  atlas.log  compose.yaml',
  '',
  shell('ops', '/srv/atlas') + 'git branch',
  green('* main'),
  '  feature/local-search',
  '',
  shell('ops', '/srv/atlas') + 'cat .env.example',
  gray('# Local development only'),
  'MODEL_HOST=localhost',
  'LOG_LEVEL=info',
  '',
  shell('ops', '/srv/atlas')
];

module.exports = index => [workspace, service, review, server][index % 4].join('\r\n');
