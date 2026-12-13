// P0 spike 2: is AMR lossless against REAPER MIDI?
//
// Three questions, in increasing strength:
//   1. does the MIDI chunk survive MIDI -> AMR -> MIDI byte for byte?
//   2. can the AMR score rebuild a playable project on its own?
//   3. does the rebuilt project render to bit-identical audio?
//
// The third one is the real answer: if a tick, an ordinal or a controller were
// lost, REAPER's render would differ.
//
//   node spikes/p0/amr_roundtrip.ts            # 1 + 2
//   node spikes/p0/amr_roundtrip.ts --render   # 1 + 2 + 3 (needs REAPER)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { MidiChunk, Score } from '../../packages/amr/src/index.ts';
import {
  emitMidiChunk,
  emitScore,
  itemFromMidiChunk,
  itemToMidiChunk,
  parseMidiChunk,
  parseScore,
  scoreStats,
} from '../../packages/amr/src/index.ts';
import { popSong, writeRpp, writeRppFromScore } from './lib/rpp.ts';
import { audioDuration, fmtMs, listFiles, pcmHash, renderProject } from './lib/reaper.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });

const BARS = 16;
const BPM = 120;
const doRender = process.argv.includes('--render');

// ---- 1. build a fixture project and pull the MIDI back out of it ------------

const fixture = { bpm: BPM, bars: BARS, tracks: popSong(BARS), render: { dir: outDir, pattern: 'orig' } };
const rppPath = join(outDir, 'roundtrip_orig.rpp');
writeFileSync(rppPath, writeRpp(fixture));

/** Pull every `<SOURCE MIDI ... >` block out of an .rpp, in track order. */
function extractMidiBlocks(rpp: string): Array<{ track: string; text: string }> {
  const lines = rpp.split('\n');
  const blocks: Array<{ track: string; text: string }> = [];
  let track = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const nameMatch = /^NAME "(.*)"$/.exec(line);
    if (nameMatch && !track) track = nameMatch[1];
    if (line === '<SOURCE MIDI') {
      const start = i;
      while (i < lines.length && lines[i].trim() !== '>') i++;
      blocks.push({ track, text: lines.slice(start, i + 1).join('\n') });
      track = '';
    }
  }
  return blocks;
}

const blocks = extractMidiBlocks(readFileSync(rppPath, 'utf8'));
if (blocks.length !== fixture.tracks.length) {
  throw new Error(`expected ${fixture.tracks.length} MIDI blocks, found ${blocks.length}`);
}

// ---- 2. round-trip every block through AMR ---------------------------------

interface Row {
  track: string;
  bytes: number;
  identical: boolean;
  notes: number;
  raw: number;
}

const rows: Row[] = [];
const items = blocks.map((block, i) => {
  const chunk: MidiChunk = parseMidiChunk(block.text);
  const item = itemFromMidiChunk(chunk, { id: `i${i + 1}`, lengthTick: BARS * 4 * 960 });
  return item;
});

const score: Score = {
  ppq: 960,
  tempo: [{ qn: 0, bpm: BPM, num: 4, den: 4 }],
  tracks: blocks.map((block, i) => ({ index: i + 1, name: block.track, items: [items[i]] })),
};

const amr = emitScore(score);
const amrPath = join(outDir, 'roundtrip.amr');
writeFileSync(amrPath, amr);

const reparsed = parseScore(amr);
for (let i = 0; i < blocks.length; i++) {
  const before = blocks[i].text;
  const after = emitMidiChunk(itemToMidiChunk(reparsed.tracks[i].items[0]));
  rows.push({
    track: blocks[i].track,
    bytes: before.length,
    identical: before === after,
    notes: items[i].notes.length,
    raw: items[i].raw.length,
  });
}

// ---- 3. rebuild the project from AMR alone and render both ------------------

const rebuiltPath = join(outDir, 'roundtrip_from_amr.rpp');
writeFileSync(
  rebuiltPath,
  writeRppFromScore(reparsed, {
    render: { dir: outDir, pattern: 'rebuilt' },
    waveformFor: (index) => fixture.tracks[index - 1]?.waveform ?? 0,
  }),
);

// ---- report ----------------------------------------------------------------

const stats = scoreStats(reparsed);
const midiBytes = rows.reduce((n, r) => n + r.bytes, 0);
const pct = (a: number, b: number) => `${((a / b) * 100).toFixed(0)}%`;

console.log('P0 / AMR losslessness\n');
console.log(`project      ${BARS} bars @ ${BPM} bpm, ${fixture.tracks.length} tracks`);
console.log(`score        ${stats.tracks} tracks, ${stats.items} items, ${stats.notes} notes, ${stats.raw} non-note events`);
console.log('');
console.log('track   notes  raw  midi bytes  round-trip');
for (const r of rows) {
  console.log(
    `${r.track.padEnd(6)}  ${String(r.notes).padStart(5)}  ${String(r.raw).padStart(3)}  ${String(r.bytes).padStart(10)}  ${r.identical ? 'byte identical' : 'DIFFERS'}`,
  );
}
console.log('');
console.log(`AMR text     ${amr.length} bytes vs ${midiBytes} bytes of MIDI (${pct(amr.length, midiBytes)})`);
console.log(`AMR lines    ${amr.split('\n').length}`);

let ok = rows.every((r) => r.identical);

if (doRender) {
  console.log('\nrendering both projects to compare audio...');
  const orig = renderProject(rppPath);
  const rebuilt = renderProject(rebuiltPath);
  if (!orig.ok || !rebuilt.ok) {
    console.error(`render failed (orig=${orig.status}, rebuilt=${rebuilt.status})`);
    console.error(orig.stderr || rebuilt.stderr);
    process.exit(1);
  }
  const wav = (pattern: string) => listFiles(outDir).find((f) => basename(f) === `${pattern}.wav`);
  const origWav = wav('orig');
  const rebuiltWav = wav('rebuilt');
  if (!origWav || !rebuiltWav) throw new Error('render produced no wav');

  const h1 = pcmHash(origWav);
  const h2 = pcmHash(rebuiltWav);
  const same = h1 === h2;
  ok &&= same;

  console.log(`  original   ${fmtMs(orig.ms)}  ${audioDuration(origWav).toFixed(2)}s audio  ${h1.slice(0, 16)}`);
  console.log(`  from AMR   ${fmtMs(rebuilt.ms)}  ${audioDuration(rebuiltWav).toFixed(2)}s audio  ${h2.slice(0, 16)}`);
  console.log(`  audio      ${same ? 'bit identical' : 'DIFFERS'}`);
}

console.log(`\nAMR text     ${amrPath}`);
console.log(`project      ${rebuiltPath}`);
console.log(ok ? '\nPASS: AMR is lossless against REAPER MIDI' : '\nFAIL: round-trip is not lossless');
process.exit(ok ? 0 : 1);
