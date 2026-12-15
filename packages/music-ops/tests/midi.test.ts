import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emitMidiChunk, parseMidiChunk, type MidiChunk, type MidiEvent } from '../../amr/src/midi.ts';
import { itemFromMidiChunk, itemToMidiChunk, type Item } from '../../amr/src/score.ts';
import { editDrumMidi, editDrumMidiLines, humanize, instrumentFilter, quantize, swing, velocityScale } from '../src/index.ts';

// Two snare channels, another locked hit later on channel 9, a kick, a hat,
// release velocities, zero-velocity note-ons, an orphan off and controllers.
const source = `<SOURCE MIDI
HASDATA 1 480 QN
IGNTEMPO 0 120 4 4
E 0 99 24 64
E 0 b9 01 22
E 0 99 2a 50
E 15 89 24 2f
E 0 99 2a 00
E 100 90 26 37
E 0 99 26 5a
E 0 b9 26 7f
E 5 99 2a 40
E 5 90 26 00
E 0 89 2a 23
E 10 89 26 31
E 4 89 31 12
E 101 99 26 44
E 20 99 26 00
E 220 b9 7b 00
>`;

const scope = { pieces: ['snare'], channels: [9], range: [80, 230] } as const;
const target = (e: MidiEvent) => e.tick >= 80 && e.tick < 230
  && (e.bytes[0] === 0x99 || e.bytes[0] === 0x89) && e.bytes[1] === 38;

// RPP deltas are relative to the preceding event, which may have moved. Emit
// the locked stream from the same origin to compare ticks, order and all bytes.
const locked = (chunk: MidiChunk) => emitMidiChunk({ ...chunk, events: chunk.events.filter((e) => !target(e)) });
const readBack = (chunk: MidiChunk) => parseMidiChunk(emitMidiChunk(chunk));

const edits: [string, (item: Item) => Item, number, number][] = [
  ['quantize', (item) => quantize(item, scope, { grid: 120 }), 120, 90],
  ['swing', (item) => swing(item, scope, { grid: 120, amount: 50 }), 135, 90],
  ['humanize', (item) => humanize(item, scope, { seed: 42, timing: 10, velocity: 8 }), 110, 83],
  ['velocityScale', (item) => velocityScale(item, scope, 0.5), 115, 45],
];

for (const [name, transform, tick, velocity] of edits) {
  test(`${name} changes the intended hit and preserves every locked MIDI message on round-trip`, () => {
    const input = parseMidiChunk(source);
    const result = readBack(editDrumMidi(input, transform));
    assert.equal(emitMidiChunk(input), source);
    assert.equal(locked(result), locked(input));
    assert.deepEqual(result.events.filter(target).map((e) => [e.tick, e.bytes]), [
      [tick, [0x99, 38, velocity]], [tick + 20, [0x89, 38, 0x31]],
    ]);

    // The same invariant holds for the ordinary AMR writer on its own canonical stream.
    const item = itemFromMidiChunk(input, { id: 'kit' });
    const canonical = (value: Item) => readBack(itemToMidiChunk(value, input.ppq));
    assert.equal(locked(canonical(transform(item))), locked(canonical(item)));
  });
}

test('filter and identity edits retain the entire source byte for byte', () => {
  const input = parseMidiChunk(source);
  assert.equal(emitMidiChunk(editDrumMidi(input, (item) => {
    assert.equal(instrumentFilter(item, scope).length, 1);
    return quantize(item, scope, { grid: 120, strength: 0 });
  })), source);
  assert.equal(emitMidiChunk(editDrumMidi(input, (it) => velocityScale(it, { pieces: [] }, 2))), source);
});

test('repeated edits on newly coincident events keep unique ordinals and the original release', () => {
  const input = parseMidiChunk(source);
  const first = editDrumMidi(input, (it) => quantize(it, scope, { grid: 120 }));
  const second = editDrumMidi(first, (it) => velocityScale(it, scope, 0.5));
  assert.deepEqual(second, readBack(second));
  assert.equal(locked(second), locked(input));
  assert.deepEqual(second.events.filter(target).map((e) => e.bytes), [[0x99, 38, 45], [0x89, 38, 49]]);
});

test('same-pitch unisons are addressed by ordinal, including zero-velocity releases', () => {
  const input = parseMidiChunk('E 0 99 26 3c\nE 0 99 26 42\nE 30 89 26 57\nE 0 99 26 00');
  const result = editDrumMidi(input, (it) => velocityScale(it, { pieces: ['snare'], noteIds: ['n2'] }, 0.5));
  assert.equal(emitMidiChunk(result), emitMidiChunk(input).replace('99 26 42', '99 26 21'));
});

test('reject FIFO re-pairing of locked notes and changes outside the drum edit contract', () => {
  const chunk = parseMidiChunk('E 100 99 26 37\nE 20 89 26 03\nE 30 99 26 5f\nE 240 89 26 17');
  const before = structuredClone(chunk);
  const onlySecond = { pieces: ['snare'], noteIds: ['n2'] } as const;
  assert.throws(() => editDrumMidi(chunk, (it) => quantize(it, onlySecond, { grid: 480 })), /pairing/);
  assert.throws(() => editDrumMidi(chunk, (it) => {
    it.notes[0].pitch = 42;
    return it;
  }), /timing and velocity/);
  assert.throws(() => editDrumMidi(chunk, (it) => ({ ...it, notes: [] })), /note count/);
  assert.throws(() => editDrumMidi(chunk, (it) => {
    it.notes[0].vel = 0;
    return it;
  }), /invalid drum edit/);
  assert.deepEqual(chunk, before);
});

test('compose edits in project time and respect the trailing all-notes-off marker', () => {
  const input = parseMidiChunk('E 105 99 26 64\nE 30 89 26 30\nE 315 99 26 60\nE 20 89 26 20\nE 10 b9 7b 00');
  const snares = { pieces: ['snare'] } as const;
  const edited = editDrumMidi(input, (item) => {
    const aligned = quantize(item, snares, { grid: 240 });
    return velocityScale(aligned, { ...snares, range: [240, 270] }, 0.8);
  }, { startTick: 120 });
  assert.deepEqual(edited.events.map((e) => [e.tick, e.bytes[2]]), [
    [120, 80], [150, 48], [360, 96], [380, 32], [480, 0],
  ]);
  const bounded = editDrumMidi(input, (it) => quantize(it, snares, { grid: 240 }));
  assert.deepEqual(bounded.events.map((e) => e.tick), [0, 30, 460, 480, 480]);
});

test('respect the earlier of the source end marker and the visible item end', () => {
  const source = parseMidiChunk('E 450 99 26 5a\nE 20 89 26 00\nE 10 b9 7b 00');
  const align = (item: Item) => quantize(item, { pieces: ['snare'] }, { grid: 240 });
  for (const lengthTick of [0, 960]) {
    const result = editDrumMidi(source, align, { lengthTick });
    assert.deepEqual(result.events.map((e) => e.tick), [460, 480, 480]);
  }
  assert.deepEqual(editDrumMidi(source, align, { lengthTick: 420 }), source);
});

test('align source ticks to the project before applying range, grid and item bounds', () => {
  const input = parseMidiChunk('HASDATA 1 480 QN\nE 65 99 26 64\nE 10 89 26 30\nE 405 b9 7b 00');
  const options = { startTick: 120, projectPpq: 960 };
  const align = (item: Item) => {
    assert.equal(item.lengthTick, 960);
    assert.equal(item.raw[0].tick, 960);
    return quantize(item, { pieces: ['snare'], range: [240, 270] }, { grid: 240 });
  };
  const result = editDrumMidi(input, align, options);
  assert.equal(result.ppq, 480);
  assert.deepEqual(readBack(result).events.map((e) => e.tick), [60, 70, 480]);
  assert.deepEqual(input.events.map((e) => e.tick), [65, 75, 480]);
  const soften = (item: Item) => velocityScale(item, { pieces: ['snare'] }, 0.5);
  assert.deepEqual(editDrumMidi(input, soften, { ...options, lengthTick: 149 }), input);
  assert.equal(editDrumMidi(input, soften, { ...options, lengthTick: 150 }).events[0].bytes[2], 50);
});

test('bridge PPQ selects the right project range and retains flags and source deltas', () => {
  const lines = ['e 65 99 26 64', 'Em 10 89 26 30', 'E 405 b9 7b 00'];
  const options = { sourcePpq: 480, projectPpq: 960, startTick: 120 };
  const align = (item: Item) => quantize(item, { pieces: ['snare'], range: [240, 270] }, { grid: 240 });
  const result = editDrumMidiLines(lines, align, options);
  assert.deepEqual(result, ['e 60 99 26 64', 'Em 10 89 26 30', 'E 410 b9 7b 00']);
  const locked = (item: Item) => velocityScale(item, { pieces: ['snare'], range: [180, 205] }, 0.5);
  assert.deepEqual(editDrumMidiLines(lines, locked, options), lines);
  assert.deepEqual(editDrumMidiLines(result, align, options), result);
});

test('scale finer source ticks exactly and refuse lossy conversions in either direction', () => {
  const lines = ['E 130 99 26 64', 'E 20 89 26 30'];
  const options = { sourcePpq: 960, projectPpq: 480 };
  const align = (item: Item) => quantize(item, { pieces: ['snare'] }, { grid: 60 });
  assert.deepEqual(editDrumMidiLines(lines, align, options), ['E 120 99 26 64', 'E 20 89 26 30']);
  assert.throws(() => editDrumMidiLines(['E 1 b9 01 40'], align, options), /exact/);
  assert.throws(() => editDrumMidiLines(lines, align, {
    sourcePpq: 480, projectPpq: 960, startTick: 1,
  }), /exact/);
  for (const invalid of [0, -1, 1.5, Infinity]) {
    assert.throws(() => editDrumMidiLines(lines, align, { sourcePpq: invalid }), /PPQ/);
    assert.throws(() => editDrumMidiLines(lines, align, { projectPpq: invalid }), /PPQ/);
  }
});

test('refuse a backwards delta before an identity edit can silently reorder the stream', () => {
  const lines = ['E 100 99 26 64', 'E -10 b9 01 22', 'E 20 89 26 00'];
  const input = parseMidiChunk(lines.join('\n'));
  assert.throws(() => editDrumMidi(input, (it) => it), /unsorted MIDI/);
  assert.throws(() => editDrumMidiLines(lines, (it) => it), /unsorted MIDI/);
  assert.deepEqual(input.events.map((e) => e.tick), [100, 90, 110]);
});

test('no-op bridge edits retain original spacing and hex case across PPQ conversion', () => {
  const lines = ['e  100 99 2A 6F', 'Em 12 89 2A 00'];
  const result = editDrumMidiLines(lines, (it) => velocityScale(it, { pieces: ['snare'] }, 0.5),
    { sourcePpq: 480, projectPpq: 960 });
  assert.deepEqual(result, lines);
});

test('merged unisons retain FIFO pairing and bridge flags after ordinals change', () => {
  const lines = ['E 110 b9 01 30', 'e 0 99 26 51', 'Em 10 99 26 72', 'e 10 89 26 20', 'em 30 99 26 00'];
  const align = (it: Item) => quantize(it, { pieces: ['snare'], noteIds: ['n1'] }, { grid: 120 });
  const result = editDrumMidiLines(lines, align);
  assert.deepEqual(result, ['E 110 b9 01 30', 'e 10 99 26 51', 'Em 0 99 26 72', 'e 20 89 26 20', 'em 20 99 26 00']);
  const chunk = parseMidiChunk(lines.map((line) => line.replace(/^\w+/, 'E')).join('\n'));
  const edited = editDrumMidi(chunk, align);
  assert.deepEqual(readBack(edited), edited);
  const { notes } = itemFromMidiChunk(readBack(edited), { id: 'kit' });
  assert.deepEqual(notes.map((n) => [n.vel, n.dur]), [[81, 20], [114, 40]]);
});

test('refuse to re-time an event already separated from its position by the AMR parser', () => {
  for (const tag of ['e', 'Em', 'em', '<X']) {
    const chunk = parseMidiChunk(`E 0 99 26 5a\nE 20 89 26 00\n${tag} 100 99 2a 45`);
    assert.throws(() => editDrumMidi(chunk, (it) => it), /unparsed MIDI event/);
  }
});

test('bridge flags follow selected and muted events through timing and velocity edits', () => {
  const lines = [
    'e 100 99 26 60', 'Em 10 99 2a 44', 'em 5 b9 01 35', 'E 0 99 24 70',
    'e 5 89 26 20', 'Em 10 99 2a 00', 'E 5 89 24 21',
  ];
  const selected = { pieces: ['snare'], noteIds: ['n1'] } as const;
  const result = editDrumMidiLines(lines, (it) =>
    velocityScale(quantize(it, selected, { grid: 120 }), selected, 0.5));
  assert.deepEqual(result, [
    'Em 110 99 2a 44', 'em 5 b9 01 35', 'E 0 99 24 70', 'e 5 99 26 30',
    'Em 10 99 2a 00', 'E 5 89 24 21', 'e 5 89 26 20',
  ]);
  assert.deepEqual(editDrumMidiLines(lines, (it) => it), lines);
  assert.deepEqual(editDrumMidiLines([], (it) => it), []);
  assert.throws(() => editDrumMidiLines(['Em 12 99 2a zz'], (it) => it), SyntaxError);
});
