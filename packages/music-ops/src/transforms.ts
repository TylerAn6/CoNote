import type { Item, Note } from '../../amr/src/score.ts';
import { instrumentFilter, type DrumScope } from './view.ts';

function checkGrid(grid: number) {
  if (!Number.isSafeInteger(grid) || grid < 1) throw new RangeError('grid must be a positive tick count');
}

/** Selection is evaluated once, before any edit. A rejected move leaves the input intact. */
function edit(item: Item, scope: DrumScope, change: (note: Note) => void): Item {
  const next = structuredClone(item);
  const notes = new Map(next.notes.map((n) => [n.id, n]));
  if (notes.size !== next.notes.length) throw new Error('duplicate note id in drum item');
  for (const hit of instrumentFilter(item, scope)) {
    const note = notes.get(hit.id)!;
    change(note);
    note.vel = Math.max(1, Math.min(127, Math.round(note.vel)));
    if (note.tick === hit.tick) continue;

    // A zero length denotes an item whose end is unknown in AMR.
    const last = item.lengthTick > 0 ? item.lengthTick - note.dur : Infinity;
    if (!Number.isSafeInteger(note.tick)) throw new RangeError('invalid drum timing');
    const start = item.startTick + note.tick;
    const range = scope.range;
    if (range && (start < range[0] || start >= range[1] || start + note.dur > range[1])) {
      throw new RangeError(`move of ${item.id}/${note.id} leaves the locked range`);
    }
    note.tick = Math.max(0, Math.min(last, note.tick));
  }
  return next;
}

/** Move towards the nearest project grid line by strength percent, preserving length. */
export function quantize(item: Item, scope: DrumScope, { grid, strength = 100 }: { grid: number; strength?: number }): Item {
  checkGrid(grid);
  if (!Number.isFinite(strength) || strength < 0 || strength > 100) throw new RangeError('strength must be 0..100');
  return edit(item, scope, (note) => {
    const tick = item.startTick + note.tick;
    const nearest = Math.round(tick / grid) * grid;
    note.tick += Math.round((nearest - tick) * strength / 100);
  });
}

/** Shift odd subdivisions, keeping their original microtiming. +100 gives a 2:1 shuffle. */
export function swing(item: Item, scope: DrumScope, { grid, amount }: { grid: number; amount: number }): Item {
  checkGrid(grid);
  if (!Number.isFinite(amount) || amount < -100 || amount > 100) throw new RangeError('amount must be -100..100');
  return edit(item, scope, (note) => {
    const step = Math.round((item.startTick + note.tick) / grid);
    if (step % 2 !== 0) note.tick += Math.round(grid * amount / 300);
  });
}

export interface HumanizeOptions {
  seed: number;
  /** Maximum absolute offsets in ticks and MIDI velocity units. */
  timing: number;
  velocity: number;
}

/** Local 32-bit generator. Only selected hits consume values, in performance order. */
export function humanize(item: Item, scope: DrumScope, { seed, timing, velocity }: HumanizeOptions): Item {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('expected a uint32 seed');
  if (!Number.isSafeInteger(timing) || timing < 0 || timing > 0x7fffffff) throw new RangeError('invalid timing');
  if (!Number.isInteger(velocity) || velocity < 0 || velocity > 127) throw new RangeError('invalid velocity');
  const jitter = (radius: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * (2 * radius + 1)) - radius;
  };
  return edit(item, scope, (note) => {
    note.tick += jitter(timing);
    note.vel += jitter(velocity);
  });
}

/** A factor of 1 leaves velocities unchanged. Never emit a velocity-zero note-on. */
export function velocityScale(item: Item, scope: DrumScope, factor: number): Item {
  if (!Number.isFinite(factor) || factor < 0) throw new RangeError('expected a non-negative velocity factor');
  return edit(item, scope, (note) => { note.vel *= factor; });
}
