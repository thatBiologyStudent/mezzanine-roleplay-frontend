import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonUrl } from './api';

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
