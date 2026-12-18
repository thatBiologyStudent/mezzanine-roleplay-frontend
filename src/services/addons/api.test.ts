import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonFrameSrc, addonUrl } from './api';
import type { Manifest } from './types';

const BASE = 'http://mzaddon.localhost/';

test('addonUrl addresses the addon root (entry file) and files below it', () => {
  assert.equal(
    addonUrl('dev.mezzanine.regression', '', BASE),
    'http://mzaddon.localhost/dev.mezzanine.regression/',
  );
  assert.equal(
    addonUrl('dev.mezzanine.regression', 'main.js', BASE),
    'http://mzaddon.localhost/dev.mezzanine.regression/main.js',
  );
  assert.equal(
    addonUrl('dev.mezzanine.regression', 'assets/style.css', BASE),
    'http://mzaddon.localhost/dev.mezzanine.regression/assets/style.css',
  );
});

test('addonUrl encodes each path segment separately and keeps the slashes', () => {
  assert.equal(
    addonUrl('dev.mezzanine.regression', 'assets/some file.png', BASE),
    'http://mzaddon.localhost/dev.mezzanine.regression/assets/some%20file.png',
  );
  assert.equal(
    addonUrl('a.b', 'x/y z/ü.png', BASE),
    'http://mzaddon.localhost/a.b/x/y%20z/%C3%BC.png',
  );
});

test('addonUrl drops empty segments', () => {
  assert.equal(addonUrl('a.b', '/x//y/', BASE), 'http://mzaddon.localhost/a.b/x/y');
});

const manifest = { entry: 'index.html', name: 'Test' } as Manifest;

test('addonFrameSrc: installed addons (file/github) use the protocol base', () => {
  assert.equal(
    addonFrameSrc({ id: 'com.example.a', source: { kind: 'file' } }, manifest, BASE),
    'http://mzaddon.localhost/com.example.a/'
  );
  assert.equal(
    addonFrameSrc(
      { id: 'com.example.a', source: { kind: 'github', owner: 'o', repo: 'r', tag: 'v1' } },
      manifest,
      BASE
    ),
    'http://mzaddon.localhost/com.example.a/'
  );
});

test('addonFrameSrc: dev records load from the dev server', () => {
  const dev = { id: 'com.example.a', source: { kind: 'dev' as const, url: 'http://localhost:5173' } };
  assert.equal(addonFrameSrc(dev, manifest, BASE), 'http://localhost:5173/index.html');
  assert.equal(
    addonFrameSrc(dev, { ...manifest, entry: 'pages/main.html' }, BASE),
    'http://localhost:5173/pages/main.html'
  );
  // No manifest yet (still loading): the default entry.
  assert.equal(addonFrameSrc(dev, null, BASE), 'http://localhost:5173/index.html');
});
