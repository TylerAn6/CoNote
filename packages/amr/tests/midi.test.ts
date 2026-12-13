import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emitMidiChunk, parseMidiChunk, sortEvents } from '../src/midi.ts';
import { itemFromMidiChunk, itemToMidiChunk } from '../src/score.ts';
import { brokenChunk, popChunk, scrambledChunk } from './fixtures.ts';

const text = (chunk: ReturnType<typeof popChunk>) => emitMidiChunk(chunk);

test('MIDI chunk text round-trips byte for byte', () => {
  for (const make of [popChunk, scrambledChunk, brokenChunk]) {
    const chunk = make();
    const once = text(chunk);
    assert.equal(text(parseMidiChunk(once)), once);
  }
});

test('intra-tick ordinals are preserved', () => {
  const chunk = scrambledChunk();
  const parsed = parseMidiChunk(text(chunk));
  const at960 = sortEvents(parsed.events).filter((e) => e.tick === 960);
  assert.deepEqual(
    at960.map((e) => [e.ord, e.bytes[0], e.bytes[1]]),
    [
      [0, 0xb0, 1],
      [1, 0x80, 60],
      [2, 0x80, 64],
    ],
  );
});

test('notes pair from note-on / note-off', () => {
  const item = itemFromMidiChunk(popChunk(), { id: 'i1' });
  // 6 pad notes + 32 bass notes + 2 lead notes
  assert.equal(item.notes.length, 40);
  const c4 = item.notes.find((n) => n.pitch === 60 && n.tick === 0);
  assert.ok(c4);
  assert.equal(c4.dur, 8 * 960);
  assert.equal(c4.vel, 70);
  assert.equal(item.notes.filter((n) => n.ch === 1).length, 2);
});

test('item -> chunk is byte identical to the source', () => {
  for (const make of [popChunk, scrambledChunk, brokenChunk]) {
    const chunk = make();
    const original = text(chunk);
    const item = itemFromMidiChunk(parseMidiChunk(original), { id: 'i1' });
    assert.equal(text(itemToMidiChunk(item)), original);
  }
});

test('unpaired events survive instead of being dropped', () => {
  const item = itemFromMidiChunk(brokenChunk(), { id: 'i1' });
  assert.equal(item.notes.length, 1); // only the 60 that has an off
  // orphan note-off at 0, and the 62 note-on that never ends
  assert.equal(item.raw.length, 2);
  assert.deepEqual(
    item.raw.map((r) => r.bytes),
    [
      [0x80, 72, 0],
      [0x90, 62, 90],
    ],
  );
});

test('note ids are assigned in musical order and stay unique', () => {
  const item = itemFromMidiChunk(popChunk(), { id: 'i1' });
  const ids = item.notes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(item.nextId, ids.length + 1);
  const first = [...item.notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)[0];
  assert.equal(first.id, 'n1');
});

test('an empty source round-trips', () => {
  const empty = { ppq: 960, hasData: false, directives: [], events: [] };
  const once = text(empty);
  assert.equal(text(parseMidiChunk(once)), once);
});
