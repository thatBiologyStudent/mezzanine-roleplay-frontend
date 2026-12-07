import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLocationByName, locationReminder } from './logic';

const loc = (name: string) => ({ location: { id: name, name, description: '', created_at: 0 } });
const places = [loc('The Pier & Breakwater'), loc("Anchor's Rest"), loc('Library & Archives'), loc('Library Garden')];

test('location names match loosely but not ambiguously', () => {
  assert.equal(findLocationByName('the pier and breakwater', places)?.location.name, 'The Pier & Breakwater');
  assert.equal(findLocationByName('The Pier', places)?.location.name, 'The Pier & Breakwater');
  assert.equal(findLocationByName('Anchors Rest', places)?.location.name, "Anchor's Rest");
  assert.equal(findLocationByName('Library', places), null, 'two libraries: ambiguous');
  assert.equal(findLocationByName('The Lighthouse', places), null);
});

test('location reminder names the current place or asks for one', () => {
  assert.match(locationReminder('The Pier & Breakwater', true), /currently at: The Pier & Breakwater/);
  assert.match(locationReminder(null, true), /No current location is set yet/);
  assert.match(locationReminder(null, true), /<move_to/);
  assert.doesNotMatch(locationReminder(null, false), /<move_to/);
  assert.match(locationReminder(null, false), /<new_location/);
});
