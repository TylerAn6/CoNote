import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyPatch, describeChange } from '../src/patch.ts';
import type { Item, Score } from '../src/score.ts';
import { emptyItem } from '../src/score.ts';
import { emitScore, parseScore } from '../src/text.ts';

function scoreWith(...notes: Array<{ id: string; pitch: number; tick: number; dur: number }>): Score {
  const item: Item = emptyItem('i1', 0, 16 * 960);
  for (const n of notes) item.notes.push({ ...n, vel: 90, ch: 0 });
  item.nextId = notes.length + 1;
  return {
    ppq: 960,
    tempo: [{ qn: 0, bpm: 120, num: 4, den: 4 }],
    tracks: [{ index: 1, name: 'Bass', items: [item] }],
  };
}

test('add writes a note at a bar/beat position and logs the change', () => {
  const score = scoreWith({ id: 'n1', pitch: 36, tick: 0, dur: 960 });
  const { score: next, changes } = applyPatch(score, [
    { op: 'add', item: 'i1', at: { bar: 2, beat: 1, tick: 0 }, pitch: 'A2', dur: 'q', vel: 88, why: 'roots the chorus' },
  ]);

  const added = next.tracks[0].items[0].notes.find((n) => n.id === 'n2');
  assert.ok(added);
  assert.equal(added.pitch, 45);
  assert.equal(added.tick, 4 * 960);
  assert.equal(added.why, 'roots the chorus');
  assert.equal(next.tracks[0].items[0].nextId, 3);

  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'add');
  assert.equal(changes[0].noteId, 'n2');
  assert.equal(changes[0].why, 'roots the chorus');
});

test('the input score is never mutated', () => {
  const score = scoreWith({ id: 'n1', pitch: 36, tick: 0, dur: 960 });
  const before = emitScore(score);
  applyPatch(score, [{ op: 'del', notes: ['n1'] }]);
  assert.equal(emitScore(score), before);
});

test('del and set produce before/after snapshots', () => {
  const score = scoreWith(
    { id: 'n1', pitch: 36, tick: 0, dur: 960 },
    { id: 'n2', pitch: 43, tick: 960, dur: 960 },
  );

  const del = applyPatch(score, [{ op: 'del', notes: ['n1'], why: 'muddies the low end' }]);
  assert.equal(del.score.tracks[0].items[0].notes.length, 1);
  assert.equal(del.changes[0].before?.pitch, 36);
  assert.equal(del.changes[0].after, undefined);

  const set = applyPatch(score, [
    { op: 'set', notes: ['n2'], pitch: 'G2', vel: 60, tech: ['palm-mute'], why: 'softer on the turn' },
  ]);
  const n2 = set.score.tracks[0].items[0].notes.find((n) => n.id === 'n2')!;
  assert.equal(n2.pitch, 43);
  assert.equal(n2.vel, 60);
  assert.deepEqual(n2.tech, ['palm-mute']);
  assert.equal(set.changes[0].before?.vel, 90);
  assert.equal(set.changes[0].after?.vel, 60);
  assert.match(describeChange(set.changes[0]), /~ n2 vel 90→60/);
});

test('ids stay stable when a patch adds notes ahead of existing ones', () => {
  const score = scoreWith({ id: 'n1', pitch: 36, tick: 4 * 960, dur: 960 });
  const { score: next } = applyPatch(score, [
    { op: 'add', item: 'i1', at: { bar: 1, beat: 1, tick: 0 }, pitch: 'C2', dur: 'q' },
  ]);
  // A note inserted earlier in the bar must not renumber the existing one.
  const ids = next.tracks[0].items[0].notes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['n1', 'n2']);
  const original = next.tracks[0].items[0].notes.find((n) => n.id === 'n1')!;
  assert.equal(original.tick, 4 * 960);

  // ... and the numbering survives a trip through AMR text.
  const back = parseScore(emitScore(next));
  assert.deepEqual(back.tracks[0].items[0].notes.map((n) => n.id).sort(), ['n1', 'n2']);
  assert.equal(back.tracks[0].items[0].nextId, 3);
});

test('patches apply as a sequence of reviewable steps', () => {
  const score = scoreWith({ id: 'n1', pitch: 36, tick: 0, dur: 960 });
  const { changes } = applyPatch(score, [
    { op: 'add', item: 'i1', at: { bar: 1, beat: 2, tick: 0 }, pitch: 'C3', dur: 'e', why: 'walks up' },
    { op: 'add', item: 'i1', at: { bar: 1, beat: 2, tick: 480 }, pitch: 'E3', dur: 'e', why: 'lands on the third' },
    { op: 'set', notes: ['n1'], vel: 70, why: 'pull back under the melody' },
  ]);
  assert.equal(changes.length, 3);
  assert.deepEqual(
    changes.map((c) => c.kind),
    ['add', 'add', 'set'],
  );
  assert.deepEqual(
    changes.map((c) => c.why),
    ['walks up', 'lands on the third', 'pull back under the melody'],
  );
});

test('bad patches fail loudly instead of corrupting the score', () => {
  const score = scoreWith({ id: 'n1', pitch: 36, tick: 0, dur: 960 });
  assert.throws(() => applyPatch(score, [{ op: 'del', notes: ['n99'] }]), /unknown note "n99"/);
  assert.throws(() => applyPatch(score, [{ op: 'add', item: 'i9', at: { bar: 1, beat: 1, tick: 0 }, pitch: 40, dur: 'q' }]), /unknown item/);
  assert.throws(() => applyPatch(score, [{ op: 'add', item: 'i1', at: { bar: 1, beat: 1, tick: 0 }, pitch: 200, dur: 'q' }]), RangeError);
});
