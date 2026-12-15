import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emptyItem } from '../../amr/src/score.ts';
import { lintDrums } from '../src/lint.ts';

function kit(...hits: [pitch: number, tick?: number, vel?: number][]) {
  const item = emptyItem('i1', 3840, 1920);
  for (const [pitch, tick = 0, vel = 90] of hits) {
    item.notes.push({ id: `n${item.nextId++}`, pitch, tick, vel, ch: 9, dur: 240 });
  }
  return item;
}

test('two hands and two feet are playable, and unmapped notes do not claim limbs', () => {
  assert.deepEqual(lintDrums(kit()), []);
  assert.deepEqual(lintDrums(kit([36], [44], [38], [49], [100, 0, 1])), []);
});

test('report only the notes involved in each limb conflict, in item-relative tick order', () => {
  const item = kit([38, 120], [49, 120], [51, 120], [36, 120], [35], [36], [44], [38]);
  const before = structuredClone(item);
  const issues = lintDrums(item);
  assert.deepEqual(issues.map(({ code, tick, noteIds }) => [code, tick, noteIds]), [
    ['too_many_feet', 0, ['n5', 'n6', 'n7']],
    ['too_many_hands', 120, ['n1', 'n2', 'n3']],
  ]);
  for (const issue of issues) assert.ok(issue.message.length > 0);
  assert.deepEqual(item, before);
});

test('an open hat conflicts with a simultaneous closure but can be choked later', () => {
  for (const closure of [42, 44]) {
    const issues = lintDrums(kit([36], [closure], [46]));
    assert.equal(issues.length, 1);
    assert.equal(issues[0].code, 'hihat_conflict');
    assert.deepEqual(issues[0].noteIds, ['n2', 'n3']);
    assert.deepEqual(lintDrums(kit([46], [closure, 120])), []);
  }
  assert.deepEqual(lintDrums(kit([42], [44])), []);
});

test('very soft hits are advisory, with a configurable inclusive cutoff', () => {
  const item = kit([38, 0, 5], [38, 240, 6]);
  assert.deepEqual(lintDrums(item).map((d) => [d.code, d.noteIds]), [['low_velocity', ['n1']]]);
  assert.equal(lintDrums(item, { lowVelocityThreshold: 6 }).length, 2);
  assert.deepEqual(lintDrums(item, { lowVelocityThreshold: 0 }), []);
  for (const lowVelocityThreshold of [-1, 1.5, 128]) {
    assert.throws(() => lintDrums(item, { lowVelocityThreshold }), RangeError);
  }
});

test('custom drum assignments determine which attacks use the pedals', () => {
  const issues = lintDrums(kit([81], [82], [83]), {
    map: (pitch, ch) => ch === 9 && pitch >= 81 ? 'kick' : 'other',
  });
  assert.deepEqual(issues.map((d) => d.code), ['too_many_feet']);
});

test('a trimmed tail is audible, but attacks at or beyond the item end are hidden', () => {
  const item = kit([38, 1910, 2], [38, 1920, 2], [49, 1920], [51, 1920], [42, 2000, 1]);
  assert.deepEqual(lintDrums(item).map((d) => d.noteIds), [['n1']]);
  item.lengthTick = 0;
  assert.ok(lintDrums(item).some((d) => d.code === 'too_many_hands'));
});
