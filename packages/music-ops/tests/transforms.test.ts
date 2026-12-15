import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emptyItem, type Item } from '../../amr/src/score.ts';
import {
  drumView, humanize, instrumentFilter, parseMidiNoteNames, quantize, swing, velocityScale,
} from '../src/index.ts';

const snare = { pieces: ['snare'] } as const;

function pattern(...ticks: number[]): Item {
  const item = emptyItem('i1', 0, 1920);
  for (const tick of ticks) {
    item.notes.push({ id: `n${item.nextId++}`, pitch: 38, tick, dur: 30, vel: 85, ch: 9 });
  }
  return item;
}

const starts = (item: Item) => item.notes.map((n) => n.tick);
const velocities = (item: Item) => item.notes.map((n) => n.vel);

test('view is chronological, keeps AMR data detached and follows the track map', () => {
  const item = pattern(240, 120, 360);
  item.notes[0].tech = ['rim'];
  item.notes[1].ch = 0;
  item.notes[2].pitch = 60;
  const map = parseMidiNoteNames('<MIDINOTENAMES\n 9 38 Kick 0 38\n>');
  const hits = drumView(item, map);
  assert.deepEqual(hits.map((h) => [h.piece, h.pitch, h.id]), [
    ['snare', 38, 'n2'], ['kick', 38, 'n1'], ['other', 60, 'n3'],
  ]);
  hits[1].tech!.push('test');
  assert.deepEqual(item.notes[0].tech, ['rim']);
  assert.deepEqual(velocities(velocityScale(item, { map, pieces: ['kick'] }, 2)), [127, 85, 85]);
  assert.deepEqual(starts(item), [240, 120, 360]);
});

test('all scope restrictions intersect and an empty selection stays empty', () => {
  const item = pattern(0, 100, 100, 100, 130, 131, 160);
  item.startTick = 3840;
  item.notes[1].pitch = 40;
  item.notes[2].ch = 1;
  const scope = { ...snare, pitches: [38], channels: [9], range: [3940, 4000] } as const;
  assert.deepEqual(instrumentFilter(item, scope).map((n) => n.id), ['n4', 'n5']);
  assert.deepEqual(instrumentFilter(item, { ...scope, noteIds: ['n5'] }).map((n) => n.id), ['n5']);
  assert.deepEqual(velocityScale(item, { ...scope, noteIds: [] }, 0.5), item);
  assert.deepEqual(velocityScale(item, { pieces: [] }, 2), item);
  assert.deepEqual(velocities(velocityScale(item, scope, 0.5)), [85, 85, 85, 43, 43, 85, 85]);
});

test('quantize uses project grid, partial strength and whole ticks', () => {
  const item = pattern(90, 201, 320);
  item.startTick = 60;
  assert.deepEqual(starts(quantize(item, snare, { grid: 240 })), [180, 180, 420]);
  assert.deepEqual(starts(quantize(item, snare, { grid: 240, strength: 50 })), [135, 191, 370]);
  assert.deepEqual(quantize(item, snare, { grid: 240, strength: 0 }), item);
});

test('respect item bounds, keep duration, reject moves through explicit locks atomically', () => {
  const item = pattern(5, 250, 1880);
  item.startTick = 25;
  const before = structuredClone(item);
  const result = quantize(item, snare, { grid: 240 });
  assert.deepEqual(starts(result), [0, 215, 1890]);
  assert.deepEqual(result.notes.map((n) => n.dur), [30, 30, 30]);
  assert.throws(() => quantize(item, { ...snare, range: [25, 1945] }, { grid: 240 }), /locked range/);
  assert.throws(() => quantize(item, { ...snare, range: [230, 1945] }, { grid: 240 }), /locked range/);
  assert.deepEqual(item, before);
  item.lengthTick = 0;
  assert.equal(starts(quantize(item, snare, { grid: 240 }))[2], 1895);
});

test('swing shifts only offbeats at the project grid, keeping the existing deviations', () => {
  const item = pattern(2, 239, 480, 723);
  item.startTick = 240;
  assert.deepEqual(starts(swing(item, snare, { grid: 240, amount: 100 })), [82, 239, 560, 723]);
  assert.deepEqual(starts(swing(item, snare, { grid: 240, amount: -15 })), [0, 239, 468, 723]);
  assert.deepEqual(swing(item, snare, { grid: 240, amount: 0 }), item);
});

test('seeded humanize varies ticks and velocities reproducibly, ignoring locked hits', () => {
  const item = pattern(180, 540, 980);
  const opts = { seed: 42, timing: 10, velocity: 8 };
  const changed = humanize(item, snare, opts);
  assert.deepEqual(starts(changed), [175, 542, 977]);
  assert.deepEqual(velocities(changed), [78, 80, 77]);
  assert.deepEqual(humanize(item, snare, opts), changed);
  assert.notDeepEqual(humanize(item, snare, { ...opts, seed: 43 }), changed);
  item.notes.unshift({ ...item.notes[0], id: 'hat', pitch: 42, tick: 0 });
  assert.deepEqual(humanize(item, snare, opts).notes.slice(1), changed.notes);
  assert.deepEqual(humanize(item, snare, { seed: 0, timing: 0, velocity: 0 }), item);
});

test('scaling rounds to MIDI velocity 1..127, preserves the original and never deletes notes', () => {
  const item = pattern(100, 200);
  item.notes[0].vel = 1;
  assert.deepEqual(velocities(velocityScale(item, snare, 0.5)), [1, 43]);
  assert.deepEqual(velocities(velocityScale(item, snare, 2)), [2, 127]);
  assert.deepEqual(velocities(velocityScale(item, snare, 0)), [1, 1]);
  assert.deepEqual(velocities(item), [1, 85]);
});

test('fail closed on ambiguous ids and invalid ranges or parameters', () => {
  const item = pattern(120, 240);
  for (const grid of [0, 0.5, -1, Infinity, NaN]) {
    assert.throws(() => quantize(item, snare, { grid }), RangeError);
    assert.throws(() => swing(item, snare, { grid, amount: 50 }), RangeError);
  }
  assert.throws(() => quantize(item, snare, { grid: 240, strength: 101 }), RangeError);
  assert.throws(() => swing(item, snare, { grid: 240, amount: -101 }), RangeError);
  assert.throws(() => instrumentFilter(item, { ...snare, range: [120, 120] }), RangeError);
  assert.throws(() => velocityScale(item, snare, -1), RangeError);
  for (const bad of [{ seed: -1 }, { timing: 0.1 }, { velocity: 128 }]) {
    assert.throws(() => humanize(item, snare, { seed: 0, timing: 2, velocity: 3, ...bad }), RangeError);
  }
  assert.throws(() => quantize({ ...item, startTick: NaN }, snare, { grid: 240 }), /timing/);
  item.notes[1].id = item.notes[0].id;
  item.notes[1].pitch = 42;
  assert.throws(() => velocityScale(item, snare, 0.5), /duplicate note id/);
});

test('trimming the item never pulls hidden hits into playback or across a lock', () => {
  const item = pattern(930, 950, 960, 1500);
  item.lengthTick = 960;
  assert.deepEqual(instrumentFilter(item, snare).map((hit) => hit.id), ['n1']);
  assert.deepEqual(velocities(velocityScale(item, snare, 0.5)), [43, 85, 85, 85]);
  const clipped = { ...snare, range: [940, 1100] } as const;
  assert.deepEqual(quantize(item, clipped, { grid: 240 }), item);
  assert.deepEqual(quantize(item, snare, { grid: 240 }), item);
});
