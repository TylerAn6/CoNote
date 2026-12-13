// Does REAPER play the take we think it plays?
//
// The design leans on takes as versions: the agent writes its version as a new
// take next to yours, and switching between them is the comparison. That only
// works if a project with two MIDI takes renders the take we selected - so this
// measures it instead of assuming it.
//
// Method: render three projects that differ only in their takes, then compare
// decoded PCM. If "two takes" matches "take 2 alone", selection works.
//
//   node spikes/p1/takes.ts

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildMidiChunk } from '../../packages/amr/src/midi.ts';
import { emitMidiChunk } from '../../packages/amr/src/midi.ts';
import { listFiles, pcmHash, renderProject } from '../p0/lib/reaper.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });

/** A one-bar MIDI source: eight notes on `pitch`. */
function source(pitch: number): string[] {
  const events: Array<{ tick: number; bytes: number[] }> = [];
  for (let i = 0; i < 8; i++) {
    events.push({ tick: i * 480, bytes: [0x90, pitch, 90] });
    events.push({ tick: i * 480 + 400, bytes: [0x80, pitch, 0] });
  }
  return emitMidiChunk(buildMidiChunk({ events, endTick: 3840 }))
    .split('\n')
    .slice(1, -1);
}

function project(takes: string[], opts: { takeSel?: boolean } = {}): string {
  const lines = [
    '<REAPER_PROJECT 0.1 "7.86/macOS-arm64" 0',
    '  TEMPO 120 4 4',
    '  SAMPLERATE 48000 1 0',
    '  <TRACK',
    '    NAME "Lead"',
    '    <FXCHAIN',
    '      SHOW 0',
    '      <JS "CoNote/conote_draft_synth.jsfx" ""',
    '        0.25 0.004 0.12 0 - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -',
    '      >',
    '    >',
    '    <ITEM',
    '      POSITION 0',
    '      LENGTH 2',
    '      NAME "Lead"',
    ...(opts.takeSel ? ['      TAKE SEL'] : []),
    ...takes.flatMap((t) => ['      <SOURCE MIDI', ...t.map((l) => `        ${l.trim()}`), '      >']),
    '    >',
    '  >',
    '>',
    '',
  ];
  return lines.join('\n');
}

const LOW = 36; // C2
const HIGH = 72; // C5

const variants: Array<{ name: string; text: string }> = [
  { name: 'one-low', text: project([source(LOW)]) },
  { name: 'one-high', text: project([source(HIGH)]) },
  { name: 'two-sel', text: project([source(LOW), source(HIGH)], { takeSel: true }) },
  { name: 'two-nosel', text: project([source(LOW), source(HIGH)]) },
];

const hashes = new Map<string, string>();

for (const v of variants) {
  const dir = join(outDir, v.name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rpp = join(dir, 'p.rpp');
  writeFileSync(rpp, v.text.replace('SAMPLERATE 48000 1 0', `SAMPLERATE 48000 1 0\n  RENDER_FILE "${dir}"\n  RENDER_PATTERN "mix"`));

  const res = renderProject(rpp);
  if (!res.ok) {
    console.error(`${v.name}: render failed (${res.status})`);
    console.error(res.stderr);
    process.exit(1);
  }
  const wav = listFiles(dir).find((f) => basename(f) === 'mix.wav');
  if (!wav) {
    console.error(`${v.name}: no output`);
    process.exit(1);
  }
  hashes.set(v.name, pcmHash(wav));
}

const h = (name: string) => hashes.get(name)!.slice(0, 12);

console.log('P1 / take selection\n');
for (const v of variants) console.log(`${v.name.padEnd(11)} ${h(v.name)}`);

const low = hashes.get('one-low');
const high = hashes.get('one-high');

const verdict = (name: string): string => {
  const hh = hashes.get(name);
  if (hh === high) return 'plays the LAST take';
  if (hh === low) return 'plays the FIRST take';
  return 'plays something else (both takes mixed?)';
};

console.log('');
console.log(`two takes + TAKE SEL   ${verdict('two-sel')}`);
console.log(`two takes, no marker   ${verdict('two-nosel')}`);
