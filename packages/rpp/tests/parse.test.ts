import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parseRpp, serializeRpp } from '../src/parse.ts';

/**
 * Real projects written by REAPER, when they happen to exist on this machine.
 * Point CONOTE_RPP_CORPUS at a colon-separated list of .rpp files to opt in.
 */
const REAL = (process.env.CONOTE_RPP_CORPUS ?? '').split(':').filter(Boolean);

test('a real REAPER project round-trips byte for byte', (t) => {
  let checked = 0;
  for (const path of REAL) {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue; // corpus is optional
    }
    assert.equal(serializeRpp(parseRpp(text)), text, `round-trip changed ${path}`);
    checked++;
  }
  if (checked === 0) t.diagnostic('no real projects found, skipped');
});

test('synthetic project round-trips byte for byte', () => {
  const text = [
    '<REAPER_PROJECT 0.1 "7.86/macOS-arm64" 0',
    '  TEMPO 120 4 4',
    '  SAMPLERATE 48000 1 0',
    '  <TRACK {guid}',
    '    NAME "Gtr Clean"',
    '    <FXCHAIN',
    '      SHOW 0',
    '      <JS "CoNote/conote_draft_synth.jsfx" ""',
    '        0.25 0.004 0.12 0 - - - -',
    '      >',
    '    >',
    '    <ITEM',
    '      POSITION 0',
    '      LENGTH 8',
    '      <SOURCE MIDI',
    '        HASDATA 1 960 QN',
    '        E 0 90 3c 46',
    '        E 960 80 3c 00',
    '      >',
    '    >',
    '  >',
    '>',
    '',
  ].join('\n');
  assert.equal(serializeRpp(parseRpp(text)), text);
});

test('unusual lines survive: unquoted names with spaces, empty blocks, precision', () => {
  const text = [
    '<REAPER_PROJECT 0.1 "5.0" 1551567848',
    '  RECORD_PATH "" ""',
    '  <TRACK',
    '    NAME niina cheng 59 79',
    '    <ITEM ',
    '      POSITION 0.00000000000000',
    '      LENGTH 99.49333333333334',
    '      <SOURCE WAVE',
    '        FILE "/tmp/x.wav"',
    '      >',
    '    >',
    '  >',
    '>',
  ].join('\n');
  const root = parseRpp(text);
  assert.equal(serializeRpp(root), text);

  const track = root.children.find((c) => c.type === 'block' && c.tag === 'TRACK');
  assert.ok(track && track.type === 'block');
  assert.equal(track.children[0].type === 'line' ? track.children[0].value : '', 'niina cheng 59 79');
});

test('a malformed file fails loudly', () => {
  assert.throws(() => parseRpp(''), SyntaxError);
  assert.throws(() => parseRpp('not a project'), SyntaxError);
});
