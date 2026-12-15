import assert from 'node:assert/strict';
import { test } from 'node:test';

import { gmDrumMap, parseMidiNoteNames } from '../src/map.ts';

test('GM covers the kit and leaves unrelated percussion alone', () => {
  const pieces = (...pitches: number[]) => pitches.map((p) => gmDrumMap(p));
  assert.deepEqual(pieces(35, 36, 38, 40, 42, 44, 46), ['kick', 'kick', 'snare', 'snare', 'hh_c', 'hh_p', 'hh_o']);
  assert.deepEqual(pieces(49, 57, 51, 53, 59), ['crash', 'crash', 'ride', 'ride', 'ride']);
  assert.deepEqual(pieces(41, 43, 45, 47, 48, 50), Array(6).fill('tom'));
  assert.deepEqual(pieces(39, 54, 60, 127), Array(4).fill('other'));
});

test('RPP resolves channel before omni before GM, regardless of row order', () => {
  const map = parseMidiNoteNames(`<TRACK
    <MIDINOTENAMES
      9 36 "Open Hi-Hat" 0 36
      0 36 "" 0 36
      -1 36 Snare_Rim 0 36
      15 42 "Tom 4" 0 42
      16 36 Ride 0 36
      -1 140 Kick 0 140
    >
    -1 38 Kick 0 38
  >`);
  assert.equal(map(36, 9), 'hh_o');
  assert.equal(map(36, 0), 'other');
  assert.equal(map(36, 2), 'snare');
  assert.equal(map(36), 'snare');
  assert.equal(map(42, 15), 'tom');
  assert.equal(map(42), 'hh_c');
  assert.equal(map(140), 'other');
  assert.equal(map(38), 'snare');
});

test('text maps accept multi-word labels, ignore comments and CCs, and keep unknowns out of scope', () => {
  const map = parseMidiNoteNames([
    '\uFEFF# MIDI note/CC name map', '36 Custom', '38 Hand Clap', '42 Rack Tom', '49 Hat - Closed',
    '52 Hat - Open1', '60 Hihat_Closed_Pedal', '61 Bass Drum 1', '62 Ride Bell', '63 Crash_L',
    '64\tAcoustic Snare', 'CC7 Kick', '# 51 Kick', '128 Crash',
  ].join('\r\n'));
  assert.deepEqual(
    [36, 38, 42, 49, 52, 60, 61, 62, 63, 64, 7, 51, 128].map((p) => map(p, 9)),
    ['other', 'other', 'tom', 'hh_c', 'hh_o', 'hh_p', 'kick', 'ride', 'crash', 'snare', 'other', 'ride', 'other'],
  );
});

test('a UTF-8 BOM before the first pitch preserves the custom mapping over GM', () => {
  const map = parseMidiNoteNames('\uFEFF36 Snare\r\n38 Kick\r\n');
  assert.equal(map(36, 9), 'snare');
  assert.equal(map(38, 9), 'kick');
});

test('without note names, numeric rows elsewhere in a track never override GM', () => {
  assert.equal(parseMidiNoteNames('<TRACK\n  36 Ride\n>')(36), 'kick');
  assert.equal(parseMidiNoteNames('')(38), 'snare');
  assert.equal(parseMidiNoteNames('36   \n38 Snare')(36), 'other');
});

test('REAPER kit abbreviations and semantic names distinguish all hat articulations', () => {
  const map = parseMidiNoteNames('60 CHH\n61 OHH\n62 PHH\n63 hh_c\n64 hh_o\n65 hh_p');
  assert.deepEqual([60, 61, 62, 63, 64, 65].map((p) => map(p)),
    ['hh_c', 'hh_o', 'hh_p', 'hh_c', 'hh_o', 'hh_p']);
});

test('use compact kit labels without interpreting pitch labels as hat articulations', () => {
  const map = parseMidiNoteNames(`<MIDINOTENAMES
    -1 42 HHClosed 0 42
    -1 46 HHOPEN 0 46
    -1 44 HHPedal 0 44
  >`);
  assert.deepEqual([42, 46, 44].map((p) => map(p)), ['hh_c', 'hh_o', 'hh_p']);
  const text = parseMidiNoteNames('42 C1 - HH\n44 C#1 - HihatPedal\n46 HHOPEN');
  assert.deepEqual([42, 44, 46].map((p) => text(p)), ['other', 'hh_p', 'hh_o']);
});
