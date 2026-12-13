import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { MidiChunk } from '../src/midi.ts';
import { emitMidiChunk, parseMidiChunk } from '../src/midi.ts';
import type { Item, Score } from '../src/score.ts';
import { itemFromMidiChunk, itemToMidiChunk } from '../src/score.ts';
import { emitScore, parseScore } from '../src/text.ts';
import { emptyItem } from '../src/score.ts';
import { brokenChunk, popChunk, scrambledChunk } from './fixtures.ts';

function scoreOf(chunk: MidiChunk, opts: { lengthQN?: number; tempo?: Score['tempo'] } = {}): Score {
  const item = itemFromMidiChunk(chunk, { id: 'i1', lengthTick: (opts.lengthQN ?? 16) * 960 });
  return {
    ppq: 960,
    tempo: opts.tempo ?? [{ qn: 0, bpm: 120, num: 4, den: 4 }],
    tracks: [{ index: 1, name: 'Pad', items: [item] }],
  };
}

/** The P0 claim: MIDI -> AMR -> MIDI is lossless. */
test('REAPER MIDI survives a full AMR round-trip', () => {
  for (const make of [popChunk, scrambledChunk, brokenChunk]) {
    const chunk = make();
    const original = emitMidiChunk(chunk);

    const score = scoreOf(parseMidiChunk(original));
    const amr = emitScore(score);
    const reparsed = parseScore(amr);
    const back = itemToMidiChunk(reparsed.tracks[0].items[0]);

    assert.equal(emitMidiChunk(back), original);
  }
});

test('AMR text is stable under emit -> parse -> emit', () => {
  const amr = emitScore(scoreOf(popChunk()));
  assert.equal(emitScore(parseScore(amr)), amr);
});

test('AMR text reads as music, not as hex', () => {
  const amr = emitScore(scoreOf(popChunk()));
  assert.match(amr, /^amr 1$/m);
  assert.match(amr, /^ppq 960$/m);
  assert.match(amr, /^tempo 1\.1 120 4\/4$/m);
  assert.match(amr, /^track 1 "Pad"$/m);
  // ids are assigned in musical order, so the low bass note comes first
  assert.match(amr, /^b1 \| cc 1 64 127 \| n2 C4 1 7680t v70 \| n3 E4 1 7680t v70 \| n4 G4 1 7680t v70 \| n1 C2 1 432t v92 \|/m);
  assert.doesNotMatch(amr, /\bE \d+ /, 'no raw hex events in the score');
});

test('note-offs are written only when the implied order is wrong', () => {
  // Canonical stream: offs land before the controllers and the new chord, which
  // is exactly what the parser assumes, so no tokens are needed.
  const amr = emitScore(scoreOf(popChunk()));
  const bar3 = amr.split('\n').find((l) => l.startsWith('b3 '))!;
  assert.doesNotMatch(bar3, /-n\d+/);
  assert.match(bar3, /^b3 \| cc /);

  // Non-canonical stream: a controller is written before the note-offs it shares
  // a tick with, so the order has to be spelled out or bytes would be reordered.
  const scrambled = emitScore(scoreOf(scrambledChunk()));
  const shared = scrambled.split('\n').find((l) => l.includes('cc 2 1 40'))!;
  assert.match(shared, /cc 2 1 40 \| (-n\d+ \| )+/);
});

test('annotations, chords and guitar fingering survive the text round-trip', () => {
  const item: Item = emptyItem('i7', 0, 16 * 960);
  item.notes.push(
    {
      id: 'n1',
      pitch: 52,
      tick: 0,
      dur: 960,
      vel: 92,
      ch: 0,
      str: 6,
      fret: 0,
      tech: ['bend', 'vibrato'],
      why: 'opens on the root, bends into the third',
    },
    { id: 'n2', pitch: 55, tick: 960, dur: 480, vel: 80, ch: 0, str: 5, fret: 2 },
  );
  item.nextId = 3;
  item.chords = [{ tick: 0, label: 'E' }];
  const score: Score = {
    ppq: 960,
    tempo: [{ qn: 0, bpm: 120, num: 4, den: 4 }],
    tracks: [{ index: 3, name: 'Gtr Clean', inst: 'Ample Guitar (tab)', range: [40, 86], items: [item] }],
  };

  const amr = emitScore(score);
  assert.match(amr, /^track 3 "Gtr Clean" · inst=Ample Guitar \(tab\) · range=E2-D6$/m);
  assert.match(amr, /s6f0 !bend,vibrato why="opens on the root, bends into the third"/);
  assert.match(amr, /^chords: 1\.1 E$/m);

  const back = parseScore(amr);
  const note = back.tracks[0].items[0].notes[0];
  assert.deepEqual(note.tech, ['bend', 'vibrato']);
  assert.equal(note.str, 6);
  assert.equal(note.fret, 0);
  assert.equal(note.why, 'opens on the root, bends into the third');
  assert.deepEqual(back.tracks[0].items[0].chords, [{ tick: 0, label: 'E' }]);
  assert.deepEqual(back.tracks[0].range, [40, 86]);
  assert.equal(emitScore(back), amr);
});

test('a tempo change mid-project keeps notes on their bars', () => {
  const item = emptyItem('i1', 0, 32 * 960);
  // bar 5 beat 1 = 16 QN
  item.notes.push(
    { id: 'n1', pitch: 60, tick: 0, dur: 960, vel: 90, ch: 0 },
    { id: 'n2', pitch: 62, tick: 16 * 960, dur: 960, vel: 90, ch: 0 },
  );
  item.nextId = 3;
  const score: Score = {
    ppq: 960,
    tempo: [
      { qn: 0, bpm: 120, num: 4, den: 4 },
      { qn: 16, bpm: 90, num: 4, den: 4 },
    ],
    tracks: [{ index: 1, name: 'Bass', items: [item] }],
  };

  const amr = emitScore(score);
  assert.match(amr, /^tempo 1\.1 120 4\/4$/m);
  assert.match(amr, /^tempo 5\.1 90 4\/4$/m);
  assert.match(amr, /^b5 \| n2 D4 1 q v90$/m);

  const back = parseScore(amr);
  assert.equal(back.tracks[0].items[0].notes[1].tick, 16 * 960);
  assert.equal(emitScore(back), amr);
});

test('multiple tracks and items stay separate', () => {
  const a = itemFromMidiChunk(popChunk(), { id: 'i1', lengthTick: 16 * 960 });
  const b = itemFromMidiChunk(brokenChunk(), { id: 'i2', lengthTick: 4 * 960 });
  const score: Score = {
    ppq: 960,
    tempo: [{ qn: 0, bpm: 120, num: 4, den: 4 }],
    tracks: [
      { index: 1, name: 'Pad', items: [a] },
      { index: 2, name: 'Bass', items: [b] },
    ],
  };
  const back = parseScore(emitScore(score));
  assert.equal(back.tracks.length, 2);
  assert.equal(back.tracks[0].items[0].notes.length, a.notes.length);
  assert.equal(back.tracks[1].items[0].notes.length, b.notes.length);
  assert.equal(emitScore(back), emitScore(score));
});
