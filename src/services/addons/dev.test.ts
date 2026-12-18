import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDevUrl } from './dev';

test('normalizeDevUrl accepts localhost and 127.0.0.1 with a port', () => {
  assert.equal(normalizeDevUrl('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(normalizeDevUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.equal(normalizeDevUrl('  http://localhost:8080  '), 'http://localhost:8080');
});

test('normalizeDevUrl drops trailing slashes', () => {
  assert.equal(normalizeDevUrl('http://localhost:5173/'), 'http://localhost:5173');
  assert.equal(normalizeDevUrl('http://localhost:5173///'), 'http://localhost:5173');
});

test('normalizeDevUrl refuses anything else', () => {
  assert.throws(() => normalizeDevUrl('https://localhost:5173'), /local dev server/);
  assert.throws(() => normalizeDevUrl('http://example.com:5173'), /local dev server/);
  assert.throws(() => normalizeDevUrl('localhost:5173'), /local dev server/);
  assert.throws(() => normalizeDevUrl('http://localhost:5173/path'), /local dev server/);
  assert.throws(() => normalizeDevUrl('http://localhost:'), /local dev server/);
  assert.throws(() => normalizeDevUrl('http://localhost:0'), /port/);
  assert.throws(() => normalizeDevUrl('http://localhost:99999'), /port/);
  assert.throws(() => normalizeDevUrl('http://localhost:abc'), /local dev server/);
});
