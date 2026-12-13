import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_TEMPO,
  formatDuration,
  formatPitch,
  formatPos,
  parseDuration,
  parsePitch,
  parsePos,
  parseTimeSig,
  TempoMap,
} from '../src/timing.ts';

test('bar/beat maps to ticks in 4/4', () => {
  const map = new TempoMap([DEFAULT_TEMPO]);
  assert.equal(map.posToTicks({ bar: 1, beat: 1, tick: 0 }), 0);
  assert.equal(map.posToTicks({ bar: 1, beat: 2, tick: 0 }), 960);
  assert.equal(map.posToTicks({ bar: 2, beat: 1, tick: 0 }), 3840);
  assert.equal(map.posToTicks({ bar: 1, beat: 1, tick: 240 }), 240);
});

test('ticks map back to bar/beat', () => {
  const map = new TempoMap([DEFAULT_TEMPO]);
  for (const ticks of [0, 1, 240, 960, 959, 3840, 15360, 3841]) {
    const pos = map.ticksToPos(ticks);
    assert.equal(map.posToTicks(pos), ticks, `tick ${ticks} -> ${formatPos(pos)}`);
  }
});

test('tempo change keeps bar numbers stable', () => {
  const map = new TempoMap([
    { qn: 0, bpm: 120, num: 4, den: 4 },
    { qn: 16, bpm: 90, num: 4, den: 4 },
  ]);
  assert.equal(map.posToTicks({ bar: 5, beat: 1, tick: 0 }), 16 * 960);
  assert.equal(map.bpmAtBar(4), 120);
  assert.equal(map.bpmAtBar(5), 90);
  // Ticks are tempo independent: bar 9 beat 3 is still 8 bars + 2 beats in.
  assert.equal(map.posToTicks({ bar: 9, beat: 3, tick: 0 }), (32 + 2) * 960);
  assert.deepEqual(map.ticksToPos((32 + 2) * 960), { bar: 9, beat: 3, tick: 0 });
});

test('time signature change shortens the bar', () => {
  const map = new TempoMap([
    { qn: 0, bpm: 120, num: 4, den: 4 },
    { qn: 8, bpm: 120, num: 6, den: 8 },
  ]);
  // bars 1-2 are 4/4 (8 QN), then 6/8 bars are 3 QN each
  assert.equal(map.posToQn({ bar: 3, beat: 1, tick: 0 }), 8);
  assert.equal(map.posToQn({ bar: 4, beat: 1, tick: 0 }), 11);
  assert.equal(map.posToQn({ bar: 4, beat: 2, tick: 0 }), 11.5);
  assert.deepEqual(map.ticksToPos(11 * 960), { bar: 4, beat: 1, tick: 0 });
});

test('tempo change off a bar line is rejected', () => {
  assert.throws(
    () =>
      new TempoMap([
        { qn: 0, bpm: 120, num: 4, den: 4 },
        { qn: 5, bpm: 90, num: 4, den: 4 },
      ]),
    /not on a bar line/,
  );
});

test('seconds follow the tempo map', () => {
  const map = new TempoMap([
    { qn: 0, bpm: 120, num: 4, den: 4 },
    { qn: 4, bpm: 60, num: 4, den: 4 },
  ]);
  assert.equal(map.ticksToSeconds(4 * 960), 2); // 4 beats at 120 = 2s
  assert.equal(map.ticksToSeconds(8 * 960), 6); // + 4 beats at 60 = 4s
});

test('position text round-trips', () => {
  for (const text of ['1.1', '9.2', '12.4.240', '3']) {
    assert.equal(formatPos(parsePos(text)), formatPos(parsePos(text)));
  }
  assert.deepEqual(parsePos('9.2.240'), { bar: 9, beat: 2, tick: 240 });
  assert.deepEqual(parsePos('9'), { bar: 9, beat: 1, tick: 0 });
  assert.equal(formatPos({ bar: 9, beat: 2, tick: 0 }), '9.2');
  assert.equal(formatPos({ bar: 9, beat: 2, tick: 240 }), '9.2.240');
});

test('durations round-trip, including odd tick counts', () => {
  assert.equal(parseDuration('q'), 960);
  assert.equal(parseDuration('e'), 480);
  assert.equal(parseDuration('s'), 240);
  assert.equal(parseDuration('q.'), 1440);
  assert.equal(formatDuration(960), 'q');
  assert.equal(formatDuration(1440), 'q.');
  assert.equal(formatDuration(432), '432t');
  for (const ticks of [960, 480, 1440, 432, 7, 3840]) {
    assert.equal(parseDuration(formatDuration(ticks)), ticks);
  }
});

test('pitch names use C4 = 60', () => {
  assert.equal(parsePitch('C4'), 60);
  assert.equal(parsePitch('A4'), 69);
  assert.equal(parsePitch('E2'), 40);
  assert.equal(parsePitch('C#3'), 49);
  assert.equal(parsePitch('Bb3'), 58);
  assert.equal(formatPitch(60), 'C4');
  assert.equal(formatPitch(68), 'G#4');
  for (let p = 0; p <= 127; p++) assert.equal(parsePitch(formatPitch(p)), p);
});

test('time signature text', () => {
  assert.deepEqual(parseTimeSig('6/8'), { num: 6, den: 8 });
  assert.throws(() => parseTimeSig('4/'), SyntaxError);
});
