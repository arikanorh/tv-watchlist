// The page and the relay load core.js instead of carrying their own copies. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../relay/worker.js', import.meta.url), 'utf8');

test('the page loads core.js under its own version (a new version is a new URL for the service worker)', () => {
  const v = /const APP_VERSION = '([^']+)'/.exec(html)?.[1];
  assert.ok(v, 'APP_VERSION found');
  assert.match(html, new RegExp(`<script src="core\\.js\\?v=${v.replace(/\./g, '\\.')}"></script>`), 'core.js?v= matches APP_VERSION');
});

test('the relay imports core.js', () => {
  assert.match(worker, /import TVCore from '\.\.\/core\.js';/);
});

test('no second copy of the shared functions', () => {
  for (const name of ['checkLines', 'syncMerge', 'mergeList', 'noteText', 'pushText', 'followNote', 'oneFollow', 'fmtPrice', 'usPhase', 'm3obj', 'm3ids']) {
    for (const [file, src] of [['index.html', html], ['relay/worker.js', worker]])
      assert.doesNotMatch(src, new RegExp(`(function ${name}\\b|const ${name} = )`), `${name} defined again in ${file}`);
  }
});
