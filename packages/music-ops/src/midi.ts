// AMR notes do not store release velocity or the alternative 9n pp 00 encoding
// of note-off. Apply edits to the original events instead of synthesising them.
import { isDeepStrictEqual } from 'node:util';
import {
  emitMidiChunk, isAllNotesOff, parseMidiChunk, sortEvents, type MidiChunk, type MidiEvent,
} from '../../amr/src/midi.ts';
import { itemFromMidiChunk, pairNotes, type Item, type Note } from '../../amr/src/score.ts';

/** Renumber in stable stream order so pairing and serialization agree on unisons. */
function reindexEvents(events: MidiEvent[]) {
  const byTick = Map.groupBy(events, (event) => event.tick);
  for (const group of byTick.values()) group.forEach((event, i) => { event.ord = i; });
  return (note: Note) => ({
    on: byTick.get(note.tick)![note.onOrd!],
    off: byTick.get(note.tick + note.dur)![note.offOrd!],
  });
}

type DrumTransform = (item: Item) => Item;
type ItemBounds = {
  id?: string;
  /** Tick scale for the item bounds, transform, grid and range. Defaults to the source PPQ. */
  projectPpq?: number;
  startTick?: number;
  lengthTick?: number;
};

/** Rounding even a locked event can move it across a range boundary or merge two hits. */
function rescaleTicks(events: MidiEvent[], from: number, to: number) {
  if (!Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(to) || to < 1) {
    throw new RangeError('source and project PPQ must be positive integers');
  }
  if (from === to) return;
  for (const event of events) {
    const numerator = event.tick * to;
    if (!Number.isSafeInteger(numerator) || numerator % from !== 0) {
      throw new RangeError(`cannot convert tick ${event.tick} exactly from ${from} to ${to} PPQ`);
    }
    event.tick = numerator / from;
  }
}

/**
 * Run one or several pure drum transforms on a REAPER MIDI source. The callback
 * may change only tick and vel. Retain the source PPQ, directives and raw bytes.
 */
export function editDrumMidi(
  source: MidiChunk,
  transform: DrumTransform,
  options: ItemBounds = {},
): MidiChunk {
  // AMR can move unrecognised event rows into directives, losing their original deltas.
  if (source.directives.some((line) => /^\s*(?:em?|<xm?)\s/i.test(line))) {
    throw new Error('unparsed MIDI event in directives');
  }
  const chunk = structuredClone(source);
  editEvents(chunk, transform, options);
  return chunk;
}

/**
 * The bridge tags selected and muted events e, Em or em. Keep each tag on
 * its event even when a timing edit changes the order of the event stream.
 * Supply the take's sourcePpq because bridge event lines omit HASDATA.
 */
export function editDrumMidiLines(
  midiLines: readonly string[],
  transform: DrumTransform,
  options: ItemBounds & { sourcePpq?: number } = {},
): string[] {
  const tags: string[] = [];
  const lines = midiLines.map((line) => {
    const row = /^([Ee][Mm]?)\s+(-?\d+\s+[\da-fA-F]{2}(?:\s+[\da-fA-F]{2})*)$/.exec(line.trim());
    if (!row) throw new SyntaxError('invalid bridge MIDI event');
    tags.push(row[1]);
    return 'E ' + row[2];
  });
  const chunk = parseMidiChunk(lines.join('\n'));
  chunk.ppq = options.sourcePpq ?? chunk.ppq;
  const tagFor = new Map(chunk.events.map((event, i) => [event, tags[i]]));
  if (!editEvents(chunk, transform, options)) return [...midiLines];
  return emitMidiChunk(chunk).split('\n').slice(2, -1)
    .map((line, i) => tagFor.get(chunk.events[i])! + line.slice(1));
}

/** The caller owns the working copy. Keep event identity stable for flags and pairing. */
function editEvents(chunk: MidiChunk, transform: DrumTransform, options: ItemBounds): boolean {
  if (chunk.events.some((e, i, events) => i > 0 && e.tick < events[i - 1].tick)) {
    throw new RangeError('unsorted MIDI events would be reordered on serialization');
  }
  chunk.events = sortEvents(chunk.events);
  const { events } = chunk;
  const projectPpq = options.projectPpq ?? chunk.ppq;
  rescaleTicks(events, chunk.ppq, projectPpq);
  const original = reindexEvents(events);
  const tail = events.at(-1);
  let lengthTick = options.lengthTick ?? 0;
  if (tail && isAllNotesOff(tail) && tail.tick > 0) {
    lengthTick = lengthTick > 0 ? Math.min(lengthTick, tail.tick) : tail.tick;
  }
  const item = itemFromMidiChunk(chunk, {
    id: options.id ?? 'drums',
    startTick: options.startTick,
    lengthTick,
  });
  const edited = transform(structuredClone(item));
  if (edited.notes.length !== item.notes.length) throw new Error('drum edits must preserve the note count');
  let changed = false;
  const pairs = new Map<MidiEvent, MidiEvent>();
  const notes = item.notes.map((note, i) => {
    const { tick, vel } = edited.notes[i];
    if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isInteger(vel) || vel < 1 || vel > 127) {
      throw new RangeError('invalid drum edit');
    }
    const { on, off } = original(note);
    pairs.set(on, off);
    changed ||= tick !== note.tick || vel !== note.vel;
    on.tick = tick;
    on.bytes[2] = vel;
    off.tick = tick + note.dur;
    return { ...note, tick, vel };
  });
  if (!isDeepStrictEqual(edited, { ...item, notes })) {
    throw new Error('drum edits may only change timing and velocity');
  }

  // Stable ordering retains untouched events at each tick. Refuse an edit if a
  // moved hit would steal a locked note-off on the same pitch and channel.
  events.sort((a, b) => a.tick - b.tick);
  rescaleTicks(events, projectPpq, chunk.ppq);
  const current = reindexEvents(events);
  const reparsed = pairNotes(events).notes;
  const samePairs = reparsed.length === pairs.size && reparsed.every((note) => {
    const { on, off } = current(note);
    return pairs.get(on) === off;
  });
  if (!samePairs) throw new Error('drum edit would change MIDI note pairing');
  return changed;
}
