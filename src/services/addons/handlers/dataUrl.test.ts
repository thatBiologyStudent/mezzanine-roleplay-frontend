import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blobToDataUrl,
  bytesToBase64,
  dataUrlToBlob,
  parseDataUrl,
  parseImageDataUrl,
} from './dataUrl';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

test('parseDataUrl parses mime and bytes', () => {
  const parsed = parseDataUrl(PNG_DATA_URL);
  assert.ok(parsed);
  assert.equal(parsed.mime, 'image/png');
  assert.ok(parsed.bytes.length > 0);
  assert.equal(parseDataUrl('data:;base64,aGk=')?.mime, 'application/octet-stream');
});

test('parseDataUrl rejects malformed input', () => {
  assert.equal(parseDataUrl('https://example.com/x.png'), null);
  assert.equal(parseDataUrl('data:'), null);
  assert.equal(parseDataUrl('data:text/plain,hello'), null, 'only base64 data URLs are accepted');
  assert.equal(parseDataUrl('data:image/png;base64,!!!notbase64!!!'), null);
  assert.equal(parseDataUrl(''), null);
});

test('parseImageDataUrl filters mimes and enforces the size cap', () => {
  const len = parseDataUrl(PNG_DATA_URL)!.bytes.length;
  const img = parseImageDataUrl(PNG_DATA_URL, len);
  assert.equal(img?.mime, 'image/png');
  assert.equal(parseImageDataUrl('data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 1024), null);
  assert.equal(parseImageDataUrl('data:text/plain;base64,aGk=', 1024), null);
  assert.equal(parseImageDataUrl(PNG_DATA_URL, len - 1), null);
  assert.ok(parseImageDataUrl(PNG_DATA_URL, len));
  assert.equal(parseImageDataUrl('not-a-data-url', 1024), null);
});

test('dataUrlToBlob round-trips through blobToDataUrl', async () => {
  const blob = dataUrlToBlob(PNG_DATA_URL);
  assert.equal(blob.type, 'image/png');
  assert.equal(blob.size, parseDataUrl(PNG_DATA_URL)!.bytes.length);
  const back = await blobToDataUrl(blob);
  assert.equal(atob(back.slice(back.indexOf(',') + 1)), atob(PNG_B64));
});

test('blobToDataUrl keeps the blob mime type', async () => {
  const url = await blobToDataUrl(new Blob(['hello'], { type: 'text/plain' }));
  assert.ok(url.startsWith('data:text/plain;base64,'));
  assert.equal(atob(url.slice(url.indexOf(',') + 1)), 'hello');
});

test('bytesToBase64 encodes arbitrary bytes', () => {
  assert.equal(bytesToBase64(new Uint8Array([104, 101, 108, 108, 111])), 'aGVsbG8=');
  assert.equal(bytesToBase64(new Uint8Array(0)), '');
});
