import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwnSender, parseTextThread, statusLine } from './textThread';
import { detectMessageStyle } from './pngCard';

const sample = `**Rowan 3 Days ago**
> Hey, are you up?
*✓✓ Read 14:21*

*[typing...]*

**Brian Arceneaux 14:50**
> Sorry. I've been staring at the phone.

> Look, people started eating each other.

**Brian Arceneaux 14:52**
> No power.
> No help.

***HE DIED***`;

test('parseTextThread splits headers, quoted messages and status lines', () => {
  const items = parseTextThread(sample);
  assert.deepEqual(
    items.map((i) => (i.kind === 'bubble' ? `${i.sender}@${i.time}: ${i.text}` : `meta: ${i.text}`)),
    [
      'Rowan@3 Days ago: Hey, are you up?',
      'meta: ✓✓ Read 14:21',
      'meta: [typing...]',
      "Brian Arceneaux@14:50: Sorry. I've been staring at the phone.",
      'Brian Arceneaux@14:50: Look, people started eating each other.',
      'Brian Arceneaux@14:52: No power.\nNo help.',
      'meta: HE DIED',
    ]
  );
  const died = parseTextThread(sample).at(-1);
  assert.ok(died?.kind === 'meta' && died.strong);
});

test('isOwnSender matches the persona by full or first name', () => {
  assert.ok(isOwnSender('Rowan Mercer', 'Rowan Mercer'));
  assert.ok(isOwnSender('rowan', 'Rowan Mercer'));
  assert.ok(!isOwnSender('Brian Arceneaux', 'Rowan Mercer'));
});

test('detectMessageStyle spots text-thread greetings', () => {
  assert.equal(detectMessageStyle('**Brian 14:24**\n> Hi\n\n**Brian 14:25**\n> There?'), 'texting');
  assert.equal(detectMessageStyle('She looks up from the fire.'), 'prose');
});

test('status lines without asterisks stay status lines, in or out of quotes', () => {
  const thread = [
    '**Amelia Porter 09:44**',
    '> Call me back when you get this, okay?',
    '',
    '> —— you waited 1 hour ——',
    '',
    '> [typing…]',
    '(Missed call)',
    '> Real message with a - dash - inside.',
  ].join('\n');
  const items = parseTextThread(thread);
  assert.deepEqual(
    items.map((i) => [i.kind, i.text]),
    [
      ['bubble', 'Call me back when you get this, okay?'],
      ['meta', '—— you waited 1 hour ——'],
      ['meta', 'typing…'],
      ['meta', 'Missed call'],
      ['bubble', 'Real message with a - dash - inside.'],
    ]
  );
  assert.equal(statusLine('[Laughs]'), null, 'a bracketed action is not a phone status');
  assert.equal(statusLine('- not a status'), null);
});
