// Minimal RPP (REAPER project) writer for P0 fixtures.
// Produces text projects with MIDI items driven by the CoNote Draft Synth JSFX,
// plus render settings so `REAPER -renderproject` can render them headlessly.

import type { Score } from '../../../packages/amr/src/index.ts';
import { emitMidiChunk, itemToMidiChunk, TempoMap } from '../../../packages/amr/src/index.ts';

export const PPQ = 960;

export interface FixtureNote {
  /** start in quarter notes from item start */
  qn: number;
  /** length in quarter notes */
  len: number;
  pitch: number;
  vel: number;
  ch?: number;
}

export interface FixtureEvent {
  /** absolute tick from item start */
  tick: number;
  bytes: number[];
  /** tie-break order within the same tick (lower first) */
  order: number;
}

export interface FixtureTrack {
  name: string;
  notes: FixtureNote[];
  /** extra raw short events (CC / pitch bend / program change) */
  extra?: Array<{ qn: number; bytes: number[] }>;
  waveform?: 0 | 1 | 2;
}

export interface FixtureProject {
  bpm: number;
  bars: number;
  beatsPerBar?: number;
  tracks: FixtureTrack[];
  render?: { dir: string; pattern: string; sampleRate?: number };
}

const hex = (b: number) => b.toString(16).padStart(2, '0');

export function trackEvents(track: FixtureTrack): FixtureEvent[] {
  const evts: FixtureEvent[] = [];
  for (const n of track.notes) {
    const ch = n.ch ?? 0;
    const on = Math.round(n.qn * PPQ);
    const off = Math.round((n.qn + n.len) * PPQ);
    evts.push({ tick: on, bytes: [0x90 | ch, n.pitch, n.vel], order: 2 });
    evts.push({ tick: off, bytes: [0x80 | ch, n.pitch, 0], order: 0 });
  }
  for (const e of track.extra ?? []) {
    evts.push({ tick: Math.round(e.qn * PPQ), bytes: e.bytes, order: 1 });
  }
  evts.sort((a, b) => a.tick - b.tick || a.order - b.order);
  return evts;
}

function midiSource(track: FixtureTrack, lengthQN: number): string {
  const lines = ['<SOURCE MIDI', 'HASDATA 1 960 QN'];
  let last = 0;
  for (const e of trackEvents(track)) {
    lines.push(`E ${e.tick - last} ${e.bytes.map(hex).join(' ')}`);
    last = e.tick;
  }
  // REAPER marks the end of the MIDI source with an all-notes-off event.
  lines.push(`E ${Math.round(lengthQN * PPQ) - last} b0 7b 00`);
  lines.push('>');
  return lines.join('\n');
}

function jsSynth(waveform: number): string {
  const params = ['0.25', '0.004', '0.12', String(waveform)];
  while (params.length < 64) params.push('-');
  return ['<JS "CoNote/conote_draft_synth.jsfx" ""', params.join(' '), '>'].join('\n');
}

function renderLines(dir: string, pattern: string, sampleRate: number): string[] {
  return [
    `RENDER_FILE "${dir}"`,
    `RENDER_PATTERN "${pattern}"`,
    `RENDER_FMT 0 2 ${sampleRate}`,
    'RENDER_1X 0',
    'RENDER_RANGE 1 0 0 18 1000',
    'RENDER_RESAMPLE 3 0 1',
    'RENDER_ADDTOPROJ 0',
    'RENDER_STEMS 0',
    'RENDER_DITHER 0',
    // "evaw" + 24-bit: WAV 24-bit PCM
    '<RENDER_CFG',
    'ZXZhdxgAAQ==',
    '>',
  ];
}

export function writeRpp(p: FixtureProject): string {
  const bpb = p.beatsPerBar ?? 4;
  const lengthQN = p.bars * bpb;
  const lengthSec = (lengthQN * 60) / p.bpm;
  const out: string[] = [];
  out.push('<REAPER_PROJECT 0.1 "7.86/macOS-arm64" 0');
  out.push(`TEMPO ${p.bpm} ${bpb} 4`);
  const sr = p.render?.sampleRate ?? 48000;
  out.push(`SAMPLERATE ${sr} 1 0`);
  if (p.render) {
    out.push(...renderLines(p.render.dir, p.render.pattern, sr));
  }
  for (const t of p.tracks) {
    out.push('<TRACK');
    out.push(`NAME "${t.name}"`);
    out.push('<FXCHAIN', 'SHOW 0', 'LASTSEL 0', 'DOCKED 0');
    out.push(jsSynth(t.waveform ?? 0));
    out.push('>');
    out.push('<ITEM', 'POSITION 0', `LENGTH ${lengthSec}`, `NAME "${t.name}"`);
    out.push(midiSource(t, lengthQN));
    out.push('>');
    out.push('>');
  }
  out.push('>');
  return out.join('\n') + '\n';
}

// ---------- writing a project straight from an AMR score ---------------------

/**
 * Build a .rpp from a semantic score. Item positions come from AMR's bar.beat
 * data via the tempo map, so this is the "agent writes the project" path rather
 * than a copy of an existing file.
 */
export function writeRppFromScore(
  score: Score,
  opts: { render?: { dir: string; pattern: string; sampleRate?: number }; waveformFor?: (trackIndex: number) => number } = {},
): string {
  const map = new TempoMap(score.tempo, score.ppq);
  const sr = opts.render?.sampleRate ?? 48000;
  const first = score.tempo[0];
  const out: string[] = [];
  out.push('<REAPER_PROJECT 0.1 "7.86/macOS-arm64" 0');
  out.push(`TEMPO ${first.bpm} ${first.num} ${first.den}`);
  out.push(`SAMPLERATE ${sr} 1 0`);
  if (opts.render) out.push(...renderLines(opts.render.dir, opts.render.pattern, sr));

  for (const track of score.tracks) {
    out.push('<TRACK');
    out.push(`NAME "${track.name}"`);
    out.push('<FXCHAIN', 'SHOW 0', 'LASTSEL 0', 'DOCKED 0');
    out.push(jsSynth(opts.waveformFor?.(track.index) ?? 0));
    out.push('>');
    for (const item of track.items) {
      const pos = map.ticksToSeconds(item.startTick);
      const len = map.ticksToSeconds(item.startTick + item.lengthTick) - pos;
      out.push('<ITEM', `POSITION ${pos}`, `LENGTH ${len}`, `NAME "${item.id}"`);
      const chunk = emitMidiChunk(itemToMidiChunk(item, score.ppq)).split('\n');
      out.push(...chunk);
      out.push('>');
    }
    out.push('>');
  }
  out.push('>');
  return out.join('\n') + '\n';
}

// ---------- musical fixture -------------------------------------------------

/** Deterministic PRNG so fixtures are reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A small pop progression (C – Am – F – G) with pad, bass and melody. */
export function popSong(bars: number, seed = 7): FixtureTrack[] {
  const prog = [
    [60, 64, 67],
    [57, 60, 64],
    [53, 57, 60],
    [55, 59, 62],
  ];
  const roots = [36, 33, 41, 43];
  const scale = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
  const rnd = mulberry32(seed);
  const pad: FixtureNote[] = [];
  const bass: FixtureNote[] = [];
  const mel: FixtureNote[] = [];
  const padExtra: Array<{ qn: number; bytes: number[] }> = [];
  const melExtra: Array<{ qn: number; bytes: number[] }> = [];
  for (let bar = 0; bar < bars; bar++) {
    const c = bar % 4;
    const q0 = bar * 4;
    for (const p of prog[c]) pad.push({ qn: q0, len: 4, pitch: p, vel: 70 });
    padExtra.push({ qn: q0, bytes: [0xb0, 64, 127] }, { qn: q0 + 3.75, bytes: [0xb0, 64, 0] });
    for (let i = 0; i < 8; i++) {
      bass.push({ qn: q0 + i * 0.5, len: 0.45, pitch: roots[c] + (i === 6 ? 7 : 0), vel: 90 + (i % 2 ? -12 : 0) });
    }
    let q = 0;
    while (q < 4) {
      const len = rnd() < 0.5 ? 0.5 : 1;
      if (rnd() > 0.15) {
        const chordTone = prog[c][Math.floor(rnd() * 3)] + 12;
        const pitch = rnd() < 0.6 ? chordTone : scale[Math.floor(rnd() * scale.length)] + 12;
        mel.push({ qn: q0 + q, len: len * 0.9, pitch, vel: 80 + Math.floor(rnd() * 30), ch: 1 });
      }
      q += len;
    }
    if (bar % 4 === 3) {
      melExtra.push({ qn: q0 + 3, bytes: [0xe1, 0x00, 0x50] }, { qn: q0 + 3.9, bytes: [0xe1, 0x00, 0x40] });
    }
  }
  return [
    { name: 'Pad', notes: pad, extra: padExtra, waveform: 2 },
    { name: 'Bass', notes: bass, waveform: 1 },
    { name: 'Lead', notes: mel, extra: melExtra, waveform: 0 },
  ];
}
