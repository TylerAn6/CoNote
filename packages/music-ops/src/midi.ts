// AMR notes do not store release velocity or the alternative 9n pp 00 encoding
// of note-off. Apply edits to the original events instead of synthesising them.
import { isDeepStrictEqual } from 'node:util';
import {
  emitMidiChunk, isAllNotesOff, parseMidiChunk, sortEvents, type MidiChunk, type MidiEvent,
} from '../../amr/src/midi.ts';
import { itemFromMidiChunk, pairNotes, type Item, type Note } from '../../amr/src/score.ts';

/** Resolve an AMR note to its two source events, including unisons at the same tick. */
function indexEvents(events: MidiEvent[]) {
  const byTick = Map.groupBy(events, (event) => event.tick);
  for (const group of byTick.values()) group.forEach((event, i) => { event.ord = i; });
  return (note: Note) => ({
    on: byTick.get(note.tick)![note.onOrd!],
    off: byTick.get(note.tick + note.dur)![note.offOrd!],
  });
}

type DrumTransform = (item: Item) => Item;
type ItemBounds = { id?: string; startTick?: number; lengthTick?: number };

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
 */
export function editDrumMidiLines(
  midiLines: readonly string[],
  transform: DrumTransform,
  options: ItemBounds = {},
): string[] {
  const tags: string[] = [];
  const lines = midiLines.map((line) => {
    const row = /^([Ee][Mm]?)\s+(-?\d+\s+[\da-fA-F]{2}(?:\s+[\da-fA-F]{2})*)$/.exec(line.trim());
    if (!row) throw new SyntaxError('invalid bridge MIDI event');
    tags.push(row[1]);
    return 'E ' + row[2];
  });
  const chunk = parseMidiChunk(lines.join('\n'));
  const tagFor = new Map(chunk.events.map((event, i) => [event, tags[i]]));
  editEvents(chunk, transform, options);
  return emitMidiChunk(chunk).split('\n').slice(2, -1)
    .map((line, i) => tagFor.get(chunk.events[i])! + line.slice(1));
}

/** The caller owns the working copy. Keep event identity stable for flags and pairing. */
function editEvents(chunk: MidiChunk, transform: DrumTransform, options: ItemBounds): void {
  chunk.events = sortEvents(chunk.events);
  const { events } = chunk;
  const original = indexEvents(events);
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
  const pairs = new Map<MidiEvent, MidiEvent>();
  const notes = item.notes.map((note, i) => {
    const { tick, vel } = edited.notes[i];
    if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isInteger(vel) || vel < 1 || vel > 127) {
      throw new RangeError('invalid drum edit');
    }
    const { on, off } = original(note);
    pairs.set(on, off);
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
  const current = indexEvents(events);
  const reparsed = pairNotes(events).notes;
  const samePairs = reparsed.length === pairs.size && reparsed.every((note) => {
    const { on, off } = current(note);
    return pairs.get(on) === off;
  });
  if (!samePairs) throw new Error('drum edit would change MIDI note pairing');
}
