import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalog } from './catalog';

const validEntry = {
  id: 'com.example.dramatis',
  name: 'Dramatis',
  description: 'World cards for Mezzanine.',
  repo: 'thatBio/dramatis',
  author: 'thatBio',
  icon: 'https://example.com/icon.png',
  verified: true,
  tags: ['worlds', 'cards'],
};

test('parseCatalog keeps valid entries with all fields', () => {
  const addons = parseCatalog({ version: 1, addons: [validEntry] });
  assert.equal(addons.length, 1);
  assert.deepEqual(addons[0], validEntry);
});

test('parseCatalog drops invalid entries and keeps the valid ones', () => {
  const addons = parseCatalog({
    version: 1,
    addons: [
      validEntry,
      { ...validEntry, id: 'Not Lowercase' }, // bad id
      { ...validEntry, id: 'no-dots' }, // bad id: no reverse-domain dot
      { ...validEntry, id: 'com.example.b', repo: 'not-a-repo' }, // repo not owner/repo
      { ...validEntry, id: 'com.example.c', repo: 'owner/..' }, // dotdot segment
      { ...validEntry, id: 'com.example.d', icon: 'http://insecure.example.com/i.png' }, // icon not https
      { ...validEntry, id: 'com.example.e', name: 'x'.repeat(101) }, // over-long string
      { ...validEntry, id: 'com.example.f', author: '' }, // missing author
      { ...validEntry, id: 'com.example.g', description: 42 }, // wrong type
      null,
      'not an object',
    ],
  });
  assert.deepEqual(
    addons.map((a) => a.id),
    ['com.example.dramatis']
  );
});

test('parseCatalog dedupes by id, first wins', () => {
  const addons = parseCatalog({
    version: 1,
    addons: [validEntry, { ...validEntry, name: 'Duplicate' }],
  });
  assert.equal(addons.length, 1);
  assert.equal(addons[0].name, 'Dramatis');
});

test('parseCatalog refuses unknown versions', () => {
  assert.throws(() => parseCatalog({ version: 2, addons: [] }), /newer Mezzanine/);
  assert.throws(() => parseCatalog({ addons: [] }), /newer Mezzanine/);
});

test('parseCatalog refuses unexpected shapes', () => {
  assert.throws(() => parseCatalog(null), /unexpected shape/);
  assert.throws(() => parseCatalog({ version: 1 }), /unexpected shape/);
  assert.throws(() => parseCatalog({ version: 1, addons: {} }), /unexpected shape/);
});

test('parseCatalog handles optional fields and tag filtering', () => {
  const addons = parseCatalog({
    version: 1,
    addons: [
      {
        id: 'com.example.min',
        name: 'Min',
        description: '',
        repo: 'o/r',
        author: 'a',
        tags: ['ok', 42, '', 'x'.repeat(41)],
        verified: false,
      },
    ],
  });
  assert.equal(addons.length, 1);
  assert.equal(addons[0].icon, undefined);
  assert.equal(addons[0].verified, undefined);
  assert.deepEqual(addons[0].tags, ['ok']);
  assert.equal(addons[0].description, '');
});

test('parseCatalog accepts an empty catalog', () => {
  assert.deepEqual(parseCatalog({ version: 1, addons: [] }), []);
});
