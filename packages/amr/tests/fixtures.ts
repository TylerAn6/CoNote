// Test fixtures: MIDI event streams shaped the way REAPER writes them.

import type { MidiChunk } from '../src/midi.ts';
import { buildMidiChunk } from '../src/midi.ts';

export interface FxNote {
  qn: number;
  len: number;
  pitch: number;
  vel?: number;
  ch?: number;
}

export interface FxExtra {
  qn: number;
  bytes: number[];
  /** canonical rank inside a tick: 0 = note-off, 1 = controller, 2 = note-on */
  rank?: number;
}

/**
 * Build a chunk. Events at the same tick are ordered by `rank` (REAPER's
 * canonical order: note-offs, controllers, note-ons) and then given sequential
 * intra-tick ordinals, which is what a real .rpp looks like.
 */
export function buildChunk(
  notes: FxNote[],
  extras: FxExtra[] = [],
  opts: { ppq?: number; endQn?: number } = {},
): MidiChunk {
  const ppq = opts.ppq ?? 960;
  const events: Array<{ tick: number; bytes: number[]; rank: number }> = [];
  for (const n of notes) {
    const ch = n.ch ?? 0;
    events.push({ tick: Math.round(n.qn * ppq), bytes: [0x90 | ch, n.pitch, n.vel ?? 90], rank: 2 });
    events.push({ tick: Math.round((n.qn + n.len) * ppq), bytes: [0x80 | ch, n.pitch, 0], rank: 0 });
  }
  for (const e of extras) {
    events.push({ tick: Math.round(e.qn * ppq), bytes: e.bytes, rank: e.rank ?? 1 });
  }
  events.sort((a, b) => a.tick - b.tick || a.rank - b.rank);
  return buildMidiChunk({
    ppq,
    events: events.map(({ tick, bytes }) => ({ tick, bytes })),
    endTick: opts.endQn !== undefined ? Math.round(opts.endQn * ppq) : undefined,
  });
}

/** Four bars of pop: held pad, eighth-note bass, CC64, and a pitch bend. */
export function popChunk(): MidiChunk {
  const notes: FxNote[] = [];
  const extras: FxExtra[] = [];

  // Pad: two whole-note triads. The second chord starts on the exact tick the
  // first one ends - the case where note-offs share a tick with note-ons.
  for (const p of [60, 64, 67]) notes.push({ qn: 0, len: 8, pitch: p, vel: 70 });
  for (const p of [57, 60, 64]) notes.push({ qn: 8, len: 8, pitch: p, vel: 70 });

  // Bass: eighth notes, one octave jump in bar 2.
  for (let bar = 0; bar < 4; bar++) {
    const root = [36, 33, 41, 43][bar];
    for (let i = 0; i < 8; i++) {
      notes.push({ qn: bar * 4 + i * 0.5, len: 0.45, pitch: root + (i === 6 ? 7 : 0), vel: i % 2 ? 78 : 92 });
    }
  }

  // Lead on channel 2.
  notes.push({ qn: 4, len: 1, pitch: 72, vel: 84, ch: 1 });
  notes.push({ qn: 5, len: 1.5, pitch: 76, vel: 88, ch: 1 });

  // Sustain pedal, including one press on the chord-change tick.
  extras.push({ qn: 0, bytes: [0xb0, 64, 127] });
  extras.push({ qn: 3.75, bytes: [0xb0, 64, 0] });
  extras.push({ qn: 8, bytes: [0xb0, 64, 127] });

  // Pitch bend on the lead channel.
  extras.push({ qn: 5, bytes: [0xe1, 0x00, 0x50] });

  return buildChunk(notes, extras, { endQn: 16 });
}

/**
 * A stream that does not follow canonical ordering: a note-on written before the
 * note-off it overlaps, and a controller written after a note-off on the same
 * tick. Round-tripping this is the real test of the ordinal bookkeeping.
 */
export function scrambledChunk(): MidiChunk {
  return buildMidiChunk({
    events: [
      { tick: 0, bytes: [0x90, 60, 80] },
      { tick: 0, bytes: [0x90, 64, 80] },
      { tick: 480, bytes: [0x90, 67, 80] }, // starts before the others end
      { tick: 960, bytes: [0xb0, 1, 40] },
      { tick: 960, bytes: [0x80, 60, 0] }, // controller before note-off
      { tick: 960, bytes: [0x80, 64, 0] },
      { tick: 1920, bytes: [0x80, 67, 0] },
    ],
  });
}

/** Malformed input: an orphan note-off and a note-on that never ends. */
export function brokenChunk(): MidiChunk {
  return buildMidiChunk({
    events: [
      { tick: 0, bytes: [0x80, 72, 0] }, // orphan off
      { tick: 0, bytes: [0x90, 60, 90] },
      { tick: 240, bytes: [0x90, 62, 90] }, // never released
      { tick: 960, bytes: [0x80, 60, 0] },
    ],
  });
}
