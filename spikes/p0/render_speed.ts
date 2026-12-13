// P0 spike 3: how fast can the agent turn notes into audio?
//
// The design depends on two numbers: the fixed cost of waking REAPER up, and the
// marginal cost of rendering audio. If the fixed cost dominates, an agent that
// renders after every edit pays it repeatedly, and a long-lived instance (or a
// daemon) is worth the complexity.
//
// Also answers the open question from the architecture doc: does a second,
// "shadow" instance render correctly on macOS while another one is running?
//
//   node spikes/p0/render_speed.ts [--sizes 1,8,32,128] [--repeat 3] [--concurrent]

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { popSong, writeRpp } from './lib/rpp.ts';
import { audioDuration, fmtMs, pcmHash, renderProject, renderProjectAsync } from './lib/reaper.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out', 'speed');
mkdirSync(outDir, { recursive: true });

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const sizes = arg('sizes', '1,8,32,128')
  .split(',')
  .map(Number)
  .filter((n) => n > 0);
const repeat = Number(arg('repeat', '3'));
const doConcurrent = process.argv.includes('--concurrent');
const BPM = 120;

interface Row {
  bars: number;
  audioSec: number;
  runs: number[];
  wav: string;
}

const rows: Row[] = [];

for (const bars of sizes) {
  const dir = join(outDir, `${bars}bar`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rpp = join(dir, 'p.rpp');
  writeFileSync(
    rpp,
    writeRpp({ bpm: BPM, bars, tracks: popSong(bars), render: { dir, pattern: 'mix' } }),
  );

  const runs: number[] = [];
  for (let i = 0; i < repeat; i++) {
    const res = renderProject(rpp);
    if (!res.ok) {
      console.error(`render failed for ${bars} bars (status ${res.status})`);
      console.error(res.stderr);
      process.exit(1);
    }
    runs.push(res.ms);
  }
  const wav = join(dir, 'mix.wav');
  rows.push({ bars, audioSec: audioDuration(wav), runs, wav });
}

// ---- report ----------------------------------------------------------------

const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const best = (xs: number[]) => Math.min(...xs);

console.log(`P0 / render speed  (${sizes.join(', ')} bars @ ${BPM} bpm, 3 tracks, ${repeat} runs each)\n`);
console.log('bars   audio    wall(median)  wall(best)  realtime  per-bar');
for (const r of rows) {
  const m = med(r.runs);
  console.log(
    `${String(r.bars).padStart(4)}  ${r.audioSec.toFixed(1).padStart(5)}s  ${fmtMs(m).padStart(12)}  ${fmtMs(best(r.runs)).padStart(10)}  ${(r.audioSec / (m / 1000)).toFixed(1).padStart(7)}x  ${(m / r.bars).toFixed(0).padStart(6)}ms`,
  );
}

// Fixed cost vs marginal cost, from the two ends of the measurement.
const small = rows[0];
const large = rows[rows.length - 1];
if (rows.length >= 2 && large.bars > small.bars) {
  const perBar = (best(large.runs) - best(small.runs)) / (large.bars - small.bars);
  const fixed = best(small.runs) - perBar * small.bars;
  console.log(`\nfixed cost    ~${fmtMs(Math.max(fixed, 0))} per invocation (app start + project load)`);
  console.log(`marginal      ~${perBar.toFixed(1)}ms per bar of audio`);
}

if (doConcurrent) {
  console.log('\nshadow instance test: two renders at once');
  const bars = sizes[sizes.length - 1];
  const a = join(outDir, `${bars}bar`, 'p.rpp');
  const b = join(outDir, 'concurrent');
  rmSync(b, { recursive: true, force: true });
  mkdirSync(b, { recursive: true });
  writeFileSync(join(b, 'p.rpp'), writeRpp({ bpm: BPM, bars, tracks: popSong(bars), render: { dir: b, pattern: 'mix' } }));

  const [ra, rb] = await Promise.all([renderProjectAsync(a), renderProjectAsync(join(b, 'p.rpp'))]);
  console.log(`  instance A  ${ra.ok ? 'ok' : 'FAILED'}  ${fmtMs(ra.ms)}`);
  console.log(`  instance B  ${rb.ok ? 'ok' : 'FAILED'}  ${fmtMs(rb.ms)}`);

  if (ra.ok && rb.ok) {
    const h1 = pcmHash(join(outDir, `${bars}bar`, 'mix.wav'));
    const h2 = pcmHash(join(b, 'mix.wav'));
    console.log(`  audio       ${h1 === h2 ? 'identical to the sequential render' : 'DIFFERS'}`);
  } else {
    console.log('  -> a second instance is not safe here');
  }
}
