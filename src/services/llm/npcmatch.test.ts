import test from 'node:test';
import assert from 'node:assert/strict';
import { findKnownNpc } from './logic';
import { sogniPauseMessage } from '../image/index';

const roster = ['Kaelen Orlov', 'Mira Vos', 'Brann', 'Captain Ysolde Hart', 'Old Tom'].map((name) => ({
  npc: { name },
}));
const find = (name: string) => findKnownNpc(name, roster)?.npc.name;

test('known NPCs are found under shortened, titled or re-cased names', () => {
  assert.equal(find('Kaelen Orlov'), 'Kaelen Orlov');
  assert.equal(find('kaelen orlov'), 'Kaelen Orlov');
  assert.equal(find('Kaelen'), 'Kaelen Orlov');
  assert.equal(find('Kael'), 'Kaelen Orlov');
  assert.equal(find('Captain Brann'), 'Brann');
  assert.equal(find('Ysolde Hart'), 'Captain Ysolde Hart');
  assert.equal(find('Hart'), 'Captain Ysolde Hart');
  assert.equal(find('Tom'), 'Old Tom');
});

test('genuinely new or ambiguous names are not matched', () => {
  assert.equal(find('Selene Ashgrove'), undefined);
  assert.equal(find('The Ferryman'), undefined);
  const twins = [{ npc: { name: 'Mara Quill' } }, { npc: { name: 'Mara Stone' } }];
  assert.equal(findKnownNpc('Mara', twins), undefined, 'two Maras: ambiguous');
});

test('Sogni pause reasons become actionable messages', () => {
  assert.match(sogniPauseMessage('safety_review_required', false), /Allow mature content/);
  assert.match(sogniPauseMessage('safety_review_required', true), /eligible Sogni account/);
  assert.match(sogniPauseMessage('insufficient_credit', true), /credit/);
  assert.match(sogniPauseMessage('something_else', true), /something_else/);
});
