import test from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed, isIpLiteral } from './netHost';

// Mirrors the Rust rules in src-tauri/src/addons/manifest.rs (validate_network_host)
// and protocol.rs (host_source): https only (http for localhost), wildcard matches
// proper subdomains only, IP literals refused.

test('exact https hosts are allowed', () => {
  assert.equal(hostAllowed('https://api.example.com/zen', ['api.example.com']), true);
  assert.equal(hostAllowed('https://api.example.com:8443/x', ['api.example.com']), true);
  assert.equal(hostAllowed('https://API.EXAMPLE.COM/', ['api.example.com']), true);
});

test('http is refused except for localhost', () => {
  assert.equal(hostAllowed('http://api.example.com/', ['api.example.com']), false);
  assert.equal(hostAllowed('http://localhost:5173/x', ['localhost']), true);
  assert.equal(hostAllowed('https://localhost/x', ['localhost']), true);
  assert.equal(hostAllowed('http://localhost/', ['example.com']), false);
});

test('wildcard hosts match proper subdomains only', () => {
  const granted = ['*.cdn.example.com'];
  assert.equal(hostAllowed('https://a.cdn.example.com/x', granted), true);
  assert.equal(hostAllowed('https://a.b.cdn.example.com/x', granted), true);
  assert.equal(hostAllowed('https://cdn.example.com/x', granted), false, 'bare domain does not match');
  assert.equal(hostAllowed('https://example.com/x', granted), false);
  assert.equal(hostAllowed('https://notcdn.example.com/x', granted), false);
});

test('undeclared hosts are refused', () => {
  assert.equal(hostAllowed('https://evil.example.org/', ['api.example.com']), false);
  assert.equal(hostAllowed('https://api.example.com.evil.org/', ['api.example.com']), false);
});

test('IP literals are refused even when declared', () => {
  assert.equal(isIpLiteral('192.168.1.1'), true);
  assert.equal(isIpLiteral('127.0.0.1'), true);
  assert.equal(isIpLiteral('::1'), true);
  assert.equal(isIpLiteral('[::1]'), true);
  assert.equal(isIpLiteral('api.example.com'), false);
  assert.equal(hostAllowed('https://192.168.1.1/', ['192.168.1.1']), false);
  assert.equal(hostAllowed('https://[::1]/', ['::1']), false);
});

test('reserved localhost hosts are refused', () => {
  assert.equal(hostAllowed('https://tauri.localhost/', ['tauri.localhost']), false);
  assert.equal(hostAllowed('http://ipc.localhost/', ['ipc.localhost']), false);
  assert.equal(hostAllowed('https://mzaddon.localhost/', ['mzaddon.localhost']), false);
});

test('invalid URLs are refused', () => {
  assert.equal(hostAllowed('not a url', ['api.example.com']), false);
  assert.equal(hostAllowed('', ['api.example.com']), false);
  assert.equal(hostAllowed('ftp://api.example.com/x', ['api.example.com']), false);
});
