// Patch operations: how the agent edits music.
//
// Mirrors `apply_patch` for code. Operations address notes by id, so a change is
// minimal and reviewable, and every applied op produces a structured change
// record (before / after / why). Those records are what the DAW panel uses to
// step through an edit one move at a time, and what the diff view highlights.

import type { Item, Note, Score } from './score.ts';
import { findItem, findNote } from './score.ts';
import type { Pos } from './timing.ts';
import { formatDuration, formatPitch, formatPos, parseDuration, parsePitch, TempoMap } from './timing.ts';

export type PitchInput = number | string;
export type DurInput = number | string;

export type PatchOp =
  | {
      op: 'add';
      item: string;
      at: Pos;
      pitch: PitchInput;
      dur: DurInput;
      vel?: number;
      ch?: number;
      tech?: string[];
      str?: number;
      fret?: number;
      why?: string;
    }
  | { op: 'del'; notes: string[]; why?: string }
  | {
      op: 'set';
      notes: string[];
      at?: Pos;
      pitch?: PitchInput;
      dur?: DurInput;
      vel?: number;
      tech?: string[];
      str?: number;
      fret?: number;
      why?: string;
    };

export interface NoteSnapshot {
  id: string;
  pitch: number;
  /** absolute tick in the item */
  tick: number;
  dur: number;
  vel: number;
  ch: number;
  tech?: string[];
  str?: number;
  fret?: number;
}

export interface NoteChange {
  kind: 'add' | 'del' | 'set';
  item: string;
  noteId: string;
  before?: NoteSnapshot;
  after?: NoteSnapshot;
  why?: string;
}

export interface PatchResult {
  score: Score;
  changes: NoteChange[];
}

const snapshot = (n: Note): NoteSnapshot => ({
  id: n.id,
  pitch: n.pitch,
  tick: n.tick,
  dur: n.dur,
  vel: n.vel,
  ch: n.ch,
  tech: n.tech ? [...n.tech] : undefined,
  str: n.str,
  fret: n.fret,
});

function resolvePitch(p: PitchInput): number {
  const v = typeof p === 'number' ? p : parsePitch(p);
  if (!Number.isInteger(v) || v < 0 || v > 127) throw new RangeError(`pitch out of range: ${p}`);
  return v;
}

function resolveDur(d: DurInput, ppq: number): number {
  const v = typeof d === 'number' ? d : parseDuration(d, ppq);
  if (!Number.isInteger(v) || v <= 0) throw new RangeError(`duration must be a positive tick count: ${d}`);
  return v;
}

/**
 * Apply patch operations to a copy of the score.
 *
 * The input score is never mutated: the caller keeps "your version" and gets
 * back "the agent's version", which is what makes side-by-side takes cheap.
 */
export function applyPatch(score: Score, ops: PatchOp[]): PatchResult {
  const next: Score = structuredClone(score);
  const changes: NoteChange[] = [];
  const map = new TempoMap(next.tempo, next.ppq);

  const itemFor = (id: string): Item => {
    const found = findItem(next, id);
    if (!found) throw new Error(`unknown item "${id}"`);
    return found.item;
  };

  for (const [step, op] of ops.entries()) {
    switch (op.op) {
      case 'add': {
        const item = itemFor(op.item);
        const tick = map.posToTicks(op.at) - item.startTick;
        if (tick < 0) throw new RangeError(`step ${step + 1}: position ${formatPos(op.at)} is before item ${item.id}`);
        const note: Note = {
          id: `n${item.nextId++}`,
          pitch: resolvePitch(op.pitch),
          tick,
          dur: resolveDur(op.dur, next.ppq),
          vel: op.vel ?? 90,
          ch: op.ch ?? 0,
          tech: op.tech,
          str: op.str,
          fret: op.fret,
          why: op.why,
        };
        item.notes.push(note);
        changes.push({ kind: 'add', item: item.id, noteId: note.id, after: snapshot(note), why: op.why });
        break;
      }
      case 'del': {
        for (const id of op.notes) {
          const found = findNote(next, id);
          if (!found) throw new Error(`step ${step + 1}: unknown note "${id}"`);
          const before = snapshot(found.note);
          found.item.notes = found.item.notes.filter((n) => n.id !== id);
          changes.push({ kind: 'del', item: found.item.id, noteId: id, before, why: op.why });
        }
        break;
      }
      case 'set': {
        for (const id of op.notes) {
          const found = findNote(next, id);
          if (!found) throw new Error(`step ${step + 1}: unknown note "${id}"`);
          const before = snapshot(found.note);
          const n = found.note;
          if (op.at) n.tick = map.posToTicks(op.at) - found.item.startTick;
          if (op.pitch !== undefined) n.pitch = resolvePitch(op.pitch);
          if (op.dur !== undefined) n.dur = resolveDur(op.dur, next.ppq);
          if (op.vel !== undefined) n.vel = op.vel;
          if (op.tech !== undefined) n.tech = op.tech;
          if (op.str !== undefined) n.str = op.str;
          if (op.fret !== undefined) n.fret = op.fret;
          if (op.why !== undefined) n.why = op.why;
          changes.push({ kind: 'set', item: found.item.id, noteId: id, before, after: snapshot(n), why: op.why });
        }
        break;
      }
      default:
        throw new Error(`unknown patch op at step ${step + 1}: ${JSON.stringify(op)}`);
    }
  }

  return { score: next, changes };
}

/** One-line human summary of a change, for the DAW step list. */
export function describeChange(change: NoteChange, ppq = 960): string {
  const pitch = (n?: NoteSnapshot) => (n ? formatPitch(n.pitch) : '—');
  const dur = (n?: NoteSnapshot) => (n ? formatDuration(n.dur, ppq) : '—');
  switch (change.kind) {
    case 'add':
      return `+ ${change.noteId} ${pitch(change.after)} ${dur(change.after)} @tick ${change.after?.tick}`;
    case 'del':
      return `- ${change.noteId} ${pitch(change.before)}`;
    case 'set': {
      const diffs: string[] = [];
      if (change.before?.pitch !== change.after?.pitch) diffs.push(`${pitch(change.before)}→${pitch(change.after)}`);
      if (change.before?.dur !== change.after?.dur) diffs.push(`dur ${dur(change.before)}→${dur(change.after)}`);
      if (change.before?.vel !== change.after?.vel) diffs.push(`vel ${change.before?.vel}→${change.after?.vel}`);
      if (change.before?.tick !== change.after?.tick) diffs.push(`tick ${change.before?.tick}→${change.after?.tick}`);
      return `~ ${change.noteId} ${diffs.join(', ') || 'no-op'}`;
    }
  }
}
