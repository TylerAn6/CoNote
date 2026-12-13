import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emitMidiChunk, emitScore, parseScore } from '../../amr/src/index.ts';
import { itemBlockIndex, projectScore, readProject, unsupportedReason } from '../src/project.ts';
import { parseRpp, serializeRpp } from '../src/parse.ts';
import { fixtureRpp } from './fixtures.ts';

test('reads tempo and tracks', () => {
  const view = readProject(fixtureRpp());
  assert.equal(view.tempo.bpm, 120);
  assert.equal(view.tempo.num, 4);
  assert.equal(view.tracks.length, 2);
  assert.deepEqual(
    view.tracks.map((t) => t.name),
    ['Pad', 'Bass'],
  );
  assert.equal(view.tracks[0].items.length, 1);
  assert.equal(view.tracks[0].items[0].position, 0);
  assert.equal(view.tracks[0].items[0].length, 16);
});

test('MIDI items become AMR items with tick positions', () => {
  const score = projectScore(readProject(fixtureRpp()));
  assert.equal(score.tracks.length, 2);
  const pad = score.tracks[0].items[0];
  assert.equal(pad.notes.length, 3);
  assert.equal(pad.startTick, 0);
  // 16 seconds at 120 bpm is 32 quarter notes (8 bars)
  assert.equal(pad.lengthTick, 32 * 960);
  // 16 seconds at 120 bpm is 8 bars
  assert.deepEqual(
    pad.notes.map((n) => n.pitch).sort((a, b) => a - b),
    [60, 64, 67],
  );
  assert.equal(pad.notes[0].dur, 7680);
});

test('seconds and ticks convert both ways at 120 bpm', () => {
  const view = readProject(fixtureRpp());
  const score = projectScore(view);
  // 8 seconds at 120 bpm is 16 quarter notes
  assert.equal(score.tracks[0].items[0].lengthTick, 32 * 960);
  assert.equal(score.tracks[0].items[0].startTick, 0);
});

test('a tempo map is refused rather than silently misread', () => {
  const text = fixtureRpp().replace(
    '  SAMPLERATE 48000 1 0',
    ['  SAMPLERATE 48000 1 0', '  <TEMPOENVEX', '    PT 0 120 1', '    PT 16 90 0', '  >'].join('\n'),
  );
  const view = readProject(text);
  assert.equal(view.hasTempoMap, true);
  assert.match(unsupportedReason(view) ?? '', /tempo map/);
  assert.throws(() => projectScore(view), /tempo map/);
});

test('a single redundant tempo point is not treated as a map', () => {
  const text = fixtureRpp().replace(
    '  SAMPLERATE 48000 1 0',
    ['  SAMPLERATE 48000 1 0', '  <TEMPOENVEX', '    PT 0 120 1', '  >'].join('\n'),
  );
  assert.equal(readProject(text).hasTempoMap, false);
});

test('score survives a trip through AMR text', () => {
  const score = projectScore(readProject(fixtureRpp()));
  const back = parseScore(emitScore(score));
  assert.equal(back.tracks.length, 2);
  assert.equal(back.tracks[0].items[0].notes.length, 3);
  assert.equal(emitScore(back), emitScore(score));
});

test('items are addressable by id for patching', () => {
  const view = readProject(fixtureRpp());
  const index = itemBlockIndex(view);
  assert.deepEqual([...index.keys()], ['i1', 'i2']);
});

test('reading does not disturb the file', () => {
  const text = fixtureRpp();
  const view = readProject(text);
  assert.equal(serializeRpp(view.root), text);
});

test('MIDI chunk is recoverable from an item', () => {
  const view = readProject(fixtureRpp());
  const chunk = view.tracks[1].items[0].midiTakes[0];
  assert.equal(chunk.events.length, 3);
  assert.equal(emitMidiChunk(chunk).split('\n')[1].trim(), 'HASDATA 1 960 QN');
});

test('parseRpp keeps the root header', () => {
  const root = parseRpp(fixtureRpp());
  assert.match(root.header, /^<REAPER_PROJECT/);
});
