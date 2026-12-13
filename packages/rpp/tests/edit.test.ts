import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildMidiChunk } from '../../amr/src/midi.ts';
import { addMidiItem, addTrack, renameTrack, setItemBounds, setProjectTempo, writeItemMidi } from '../src/edit.ts';
import { blocksWith, parseRpp, serializeRpp } from '../src/parse.ts';
import { readProject } from '../src/project.ts';
import { fixtureRpp } from './fixtures.ts';

const chunkOf = (pitch: number) =>
  buildMidiChunk({
    events: [
      { tick: 0, bytes: [0x90, pitch, 90] },
      { tick: 960, bytes: [0x80, pitch, 0] },
    ],
    endTick: 1920,
  });

test('a proposal take is appended, and the old take is untouched', () => {
  const text = fixtureRpp();
  const view = readProject(text);
  const pad = view.tracks[0].items[0];

  writeItemMidi(pad, chunkOf(72));
  const out = serializeRpp(view.root);

  // the original take is still there, byte for byte
  assert.ok(out.includes('        E 0 90 3c 46'));
  assert.ok(out.includes('        E 0 90 43 46'));
  // and the new one was added after it
  assert.ok(out.includes('E 0 90 48 5a'));
  assert.match(out, /TAKE SEL/);

  const reread = readProject(out);
  assert.equal(reread.tracks[0].items[0].midiTakes.length, 2);
  assert.equal(reread.tracks[0].items[0].activeTake, 1);
  // the rest of the project did not move
  assert.equal(reread.tracks[1].items[0].midiTakes[0].events.length, 3);
});

test('an in-place write replaces only that take', () => {
  const text = fixtureRpp();
  const view = readProject(text);
  writeItemMidi(view.tracks[0].items[0], chunkOf(72), { newTake: false });
  const out = serializeRpp(view.root);

  assert.doesNotMatch(out, /E 0 90 3c 46/, 'old notes gone');
  assert.match(out, /E 0 90 48 5a/);
  assert.equal(readProject(out).tracks[0].items[0].midiTakes.length, 1);
});

test('editing one item leaves the other items byte identical', () => {
  const text = fixtureRpp();
  const view = readProject(text);
  const bassBlock = serializeRpp({ ...view.tracks[1].items[0].block, after: [] });

  writeItemMidi(view.tracks[0].items[0], chunkOf(72));
  const out = serializeRpp(view.root);
  assert.ok(out.includes(bassBlock.split('\n').slice(1, -1).join('\n')), 'bass item unchanged');
});

test('adding a track with a draft instrument', () => {
  const view = readProject(fixtureRpp());
  addTrack(view.root, { name: 'Bass (AI)', jsfx: 'CoNote/conote_draft_synth.jsfx', params: [0.3, 0.004, 0.12, 1] });
  const out = serializeRpp(view.root);

  const reread = readProject(out);
  assert.deepEqual(
    reread.tracks.map((t) => t.name),
    ['Pad', 'Bass', 'Bass (AI)'],
  );
  assert.match(out, /<JS "CoNote\/conote_draft_synth\.jsfx" ""/);
  // 4 values padded to 64 the way REAPER writes them
  assert.match(out, /0\.3 0\.004 0\.12 1( -){60}$/m);
});

test('adding a MIDI item to a new track round-trips', () => {
  const view = readProject(fixtureRpp());
  const track = addTrack(view.root, { name: 'AI Bass', jsfx: 'CoNote/conote_draft_synth.jsfx' });
  addMidiItem(track, { positionSec: 16, lengthSec: 16, name: 'chorus', chunk: chunkOf(36) });

  const out = serializeRpp(view.root);
  assert.equal(serializeRpp(parseRpp(out)), out, 'still byte stable');

  const reread = readProject(out);
  assert.equal(reread.tracks.length, 3);
  const item = reread.tracks[2].items[0];
  assert.equal(item.position, 16);
  assert.equal(item.length, 16);
  assert.equal(item.name, 'chorus');
  assert.equal(item.midiTakes[0].events.length, 3);
});

test('tempo, bounds and names can be changed in place', () => {
  const view = readProject(fixtureRpp());
  setProjectTempo(view.root, 90, 6, 8);
  setItemBounds(view.tracks[0].items[0], 8, 8);
  renameTrack(view.tracks[1].block, 'Sub Bass');

  const out = serializeRpp(view.root);
  assert.match(out, /^  TEMPO 90 6 8$/m);
  assert.match(out, /POSITION 8\.00000000000000/);
  assert.match(out, /NAME Sub Bass/);

  const reread = readProject(out);
  assert.equal(reread.tempo.bpm, 90);
  assert.equal(reread.tempo.num, 6);
  assert.equal(reread.tracks[0].items[0].position, 8);
});

test('blocks are found by tag without disturbing order', () => {
  const view = readProject(fixtureRpp());
  assert.equal(blocksWith(view.root, 'TRACK').length, 2);
  const out = serializeRpp(view.root);
  assert.equal(serializeRpp(parseRpp(out)), out);
});
