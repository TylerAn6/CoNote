// The semantic score: what AMR actually talks about.
//
// A score is tracks -> items -> notes. Notes carry a stable id so that patch
// operations (add / remove / modify) are expressible as diffs against a known
// state, the way a code agent edits a file. Every note also remembers where it
// sat inside the original MIDI event stream (`onOrd` / `offOrd`), which is what
// makes the MIDI -> AMR -> MIDI round-trip byte exact.

import type { MidiChunk, MidiEvent } from './midi.ts';
import { buildMidiChunk, isAllNotesOff, isNoteOff, isNoteOn, sortEvents } from './midi.ts';
import type { TempoPoint } from './timing.ts';
import { DEFAULT_TEMPO, PPQ } from './timing.ts';

export interface Note {
  /** stable id, unique within the item (`n41`) */
  id: string;
  pitch: number;
  /** absolute tick from item start */
  tick: number;
  /** length in ticks */
  dur: number;
  vel: number;
  ch: number;
  /** performance semantics: bend, hammer, pull, slide, palm-mute, ... */
  tech?: string[];
  /** guitar string / fret, when the part is played rather than programmed */
  str?: number;
  fret?: number;
  /** why this note exists - shown in the DAW as an annotation */
  why?: string;
  /** intra-tick ordinal of the note-on / note-off in the source stream */
  onOrd?: number;
  offOrd?: number;
}

/** Events AMR does not interpret musically (CC, pitch bend, sysex, orphan offs). */
export interface RawEvent {
  tick: number;
  bytes: number[];
  ord: number;
  why?: string;
}

export interface Item {
  id: string;
  /** absolute project tick where the item starts */
  startTick: number;
  lengthTick: number;
  notes: Note[];
  raw: RawEvent[];
  /** next note id counter, so new notes never reuse an id */
  nextId: number;
  take?: { name?: string; index: number; count: number; active: boolean };
  chords?: Array<{ tick: number; label: string }>;
  /** preserved `<SOURCE MIDI>` directive lines */
  directives?: string[];
}

export interface Track {
  index: number;
  name: string;
  /** instrument / patch name, used to translate articulations */
  inst?: string;
  /** playable range as MIDI note numbers */
  range?: [number, number];
  items: Item[];
}

export interface Score {
  ppq: number;
  tempo: TempoPoint[];
  tracks: Track[];
}

// ---------- construction ----------------------------------------------------

export function emptyScore(tempo: TempoPoint[] = [DEFAULT_TEMPO], ppq: number = PPQ): Score {
  return { ppq, tempo: [...tempo], tracks: [] };
}

export function emptyItem(id: string, startTick = 0, lengthTick = 0): Item {
  return { id, startTick, lengthTick, notes: [], raw: [], nextId: 1 };
}

/**
 * Pair note-on / note-off events into notes.
 *
 * Unpaired note-ons and orphan note-offs are kept as raw events instead of being
 * dropped - a malformed take must survive a round-trip untouched.
 */
export function pairNotes(events: MidiEvent[]): { notes: Note[]; raw: RawEvent[] } {
  const notes: Note[] = [];
  const raw: RawEvent[] = [];
  const pending = new Map<string, MidiEvent[]>();
  const key = (ch: number, pitch: number) => `${ch}:${pitch}`;

  for (const e of sortEvents(events)) {
    if (isNoteOn(e)) {
      const k = key(e.bytes[0] & 0x0f, e.bytes[1]);
      const q = pending.get(k);
      if (q) q.push(e);
      else pending.set(k, [e]);
      continue;
    }
    if (isNoteOff(e)) {
      const k = key(e.bytes[0] & 0x0f, e.bytes[1]);
      const q = pending.get(k);
      const on = q?.shift();
      if (!on) {
        raw.push({ tick: e.tick, bytes: [...e.bytes], ord: e.ord });
        continue;
      }
      notes.push({
        id: '',
        pitch: on.bytes[1],
        tick: on.tick,
        dur: e.tick - on.tick,
        vel: on.bytes[2],
        ch: on.bytes[0] & 0x0f,
        onOrd: on.ord,
        offOrd: e.ord,
      });
      continue;
    }
    if (isAllNotesOff(e)) {
      raw.push({ tick: e.tick, bytes: [...e.bytes], ord: e.ord });
      continue;
    }
    raw.push({ tick: e.tick, bytes: [...e.bytes], ord: e.ord });
  }

  // Anything still waiting for a note-off never ended: keep it verbatim.
  for (const q of pending.values()) {
    for (const on of q) raw.push({ tick: on.tick, bytes: [...on.bytes], ord: on.ord });
  }
  raw.sort((a, b) => a.tick - b.tick || a.ord - b.ord);
  return { notes, raw };
}

/** Assign `n1..nK` in musical order; returns the next free counter. */
export function assignIds(notes: Note[], start = 1): number {
  const ordered = [...notes].sort(
    (a, b) => a.tick - b.tick || a.pitch - b.pitch || a.ch - b.ch || (a.onOrd ?? 0) - (b.onOrd ?? 0),
  );
  let n = start;
  for (const note of ordered) note.id = `n${n++}`;
  return n;
}

/** Build an item from a REAPER MIDI chunk. */
export function itemFromMidiChunk(
  chunk: MidiChunk,
  opts: { id: string; startTick?: number; lengthTick?: number; take?: Item['take'] },
): Item {
  const { notes, raw } = pairNotes(chunk.events);
  const nextId = assignIds(notes);
  return {
    id: opts.id,
    startTick: opts.startTick ?? 0,
    lengthTick: opts.lengthTick ?? 0,
    notes,
    raw,
    nextId,
    take: opts.take,
    directives: chunk.directives.length ? [...chunk.directives] : undefined,
  };
}

/** Canonical placement for events that were created after parsing. */
const DEFAULT_ORD = { off: 0, raw: 1, on: 2 } as const;

/** One MIDI event derived from the score, before it becomes bytes. */
export type FlatEvent =
  | { kind: 'on'; tick: number; ord: number; note: Note }
  | { kind: 'off'; tick: number; ord: number; note: Note }
  | { kind: 'raw'; tick: number; ord: number; raw: RawEvent };

/**
 * Flatten an item into the exact event order it should be written in.
 *
 * Events that came from a parse keep their original ordinal, so this order is
 * byte identical to the source. Newly created notes get the canonical ordering
 * REAPER uses: note-offs, then controllers, then note-ons.
 */
export function flattenItem(item: Item): FlatEvent[] {
  const out: Array<FlatEvent & { seq: number }> = [];
  let seq = 0;
  const add = (ev: Omit<FlatEvent, 'ord'> & { ord?: number; fallback: number }) => {
    out.push({ ...ev, ord: ev.ord ?? ev.fallback, seq: seq++ } as FlatEvent & { seq: number });
  };

  for (const n of item.notes) {
    add({ kind: 'on', tick: n.tick, ord: n.onOrd, note: n, fallback: DEFAULT_ORD.on });
    add({ kind: 'off', tick: n.tick + n.dur, ord: n.offOrd, note: n, fallback: DEFAULT_ORD.off });
  }
  for (const r of item.raw) {
    add({ kind: 'raw', tick: r.tick, ord: r.ord, raw: r, fallback: DEFAULT_ORD.raw });
  }

  // Stable sort: equal (tick, ord) keeps insertion order (offs, then raws, then ons).
  out.sort((a, b) => a.tick - b.tick || a.ord - b.ord || a.seq - b.seq);
  return out.map(({ seq: _seq, ...ev }) => ev as FlatEvent);
}

/** Serialise an item back to a MIDI chunk. */
export function itemToMidiChunk(item: Item, ppq: number = PPQ): MidiChunk {
  const events = flattenItem(item).map((ev) => {
    if (ev.kind === 'raw') return { tick: ev.tick, bytes: [...ev.raw.bytes], ord: ev.ord };
    if (ev.kind === 'on') {
      return { tick: ev.tick, bytes: [0x90 | ev.note.ch, ev.note.pitch, ev.note.vel], ord: ev.ord };
    }
    return { tick: ev.tick, bytes: [0x80 | ev.note.ch, ev.note.pitch, 0], ord: ev.ord };
  });
  return buildMidiChunk({ ppq, events });
}

// ---------- queries ---------------------------------------------------------

export function itemNoteRange(item: Item): [number, number] | null {
  if (item.notes.length === 0) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const n of item.notes) {
    if (n.pitch < lo) lo = n.pitch;
    if (n.pitch > hi) hi = n.pitch;
  }
  return [lo, hi];
}

export function itemEndTick(item: Item): number {
  let end = 0;
  for (const n of item.notes) end = Math.max(end, n.tick + n.dur);
  for (const r of item.raw) end = Math.max(end, r.tick);
  return end;
}

export function findNote(score: Score, id: string): { track: Track; item: Item; note: Note } | null {
  for (const track of score.tracks) {
    for (const item of track.items) {
      const note = item.notes.find((n) => n.id === id);
      if (note) return { track, item, note };
    }
  }
  return null;
}

export function findItem(score: Score, id: string): { track: Track; item: Item } | null {
  for (const track of score.tracks) {
    for (const item of track.items) if (item.id === id) return { track, item };
  }
  return null;
}

export function scoreStats(score: Score): { tracks: number; items: number; notes: number; raw: number } {
  let items = 0;
  let notes = 0;
  let raw = 0;
  for (const t of score.tracks) {
    items += t.items.length;
    for (const i of t.items) {
      notes += i.notes.length;
      raw += i.raw.length;
    }
  }
  return { tracks: score.tracks.length, items, notes, raw };
}
