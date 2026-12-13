// Codec for REAPER's in-project MIDI source (`<SOURCE MIDI ... >`).
//
// REAPER stores take MIDI as delta-tick hex events inside the .rpp. This is the
// one format AMR has to be lossless against, so the codec is deliberately dumb:
// it keeps every event, in order, with its intra-tick ordinal, and never
// normalises anything it does not understand. Interpretation (note pairing,
// CCs, pitch bend) happens one layer up.

export const PPQ = 960;

export interface MidiEvent {
  /** absolute tick from source start */
  tick: number;
  bytes: number[];
  /** order of this event among events sharing the same tick (0-based) */
  ord: number;
}

export interface MidiChunk {
  ppq: number;
  hasData: boolean;
  /** directive lines other than HASDATA, preserved verbatim (IGNTEMPO, ...) */
  directives: string[];
  events: MidiEvent[];
}

const hex2 = (b: number) => (b & 0xff).toString(16).padStart(2, '0');

export const statusOf = (e: MidiEvent): number => e.bytes[0] & 0xf0;
export const channelOf = (e: MidiEvent): number => e.bytes[0] & 0x0f;
export const isNoteOn = (e: MidiEvent): boolean =>
  e.bytes.length >= 3 && statusOf(e) === 0x90 && e.bytes[2] > 0;
export const isNoteOff = (e: MidiEvent): boolean =>
  e.bytes.length >= 3 && (statusOf(e) === 0x80 || (statusOf(e) === 0x90 && e.bytes[2] === 0));
export const isAllNotesOff = (e: MidiEvent): boolean =>
  e.bytes.length >= 2 && statusOf(e) === 0xb0 && (e.bytes[1] === 123 || e.bytes[1] === 120);

/** Parse a `<SOURCE MIDI ... >` block (with or without the wrapper lines). */
export function parseMidiChunk(input: string): MidiChunk {
  const lines = input
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l !== '<SOURCE MIDI' && l !== '>');

  let ppq = PPQ;
  let hasData = true;
  const directives: string[] = [];
  const events: MidiEvent[] = [];
  let tick = 0;
  let lastTick = -1;
  let ord = 0;

  for (const line of lines) {
    if (line.startsWith('HASDATA')) {
      const parts = line.split(/\s+/);
      hasData = parts[1] !== '0';
      if (parts[2] && /^\d+$/.test(parts[2])) ppq = Number(parts[2]);
      continue;
    }
    if (line.startsWith('E ')) {
      const parts = line.split(/\s+/).slice(1);
      const delta = Number(parts[0]);
      if (!Number.isFinite(delta)) throw new SyntaxError(`bad event delta in "${line}"`);
      tick += delta;
      const bytes = parts.slice(1).map((h) => {
        const v = parseInt(h, 16);
        if (Number.isNaN(v)) throw new SyntaxError(`bad hex byte "${h}" in "${line}"`);
        return v;
      });
      if (bytes.length === 0) throw new SyntaxError(`event without data in "${line}"`);
      ord = tick === lastTick ? ord + 1 : 0;
      lastTick = tick;
      events.push({ tick, bytes, ord });
      continue;
    }
    directives.push(line);
  }

  return { ppq, hasData, directives, events };
}

/** Serialise back to the exact RPP text form. */
export function emitMidiChunk(chunk: MidiChunk): string {
  const out = ['<SOURCE MIDI', `HASDATA ${chunk.hasData ? 1 : 0} ${chunk.ppq} QN`];
  for (const d of chunk.directives) out.push(d);
  let last = 0;
  for (const e of sortEvents(chunk.events)) {
    out.push(`E ${e.tick - last} ${e.bytes.map(hex2).join(' ')}`);
    last = e.tick;
  }
  out.push('>');
  return out.join('\n');
}

/** Stable ordering: by tick, then by original intra-tick ordinal. */
export function sortEvents(events: MidiEvent[]): MidiEvent[] {
  return [...events].sort((a, b) => a.tick - b.tick || a.ord - b.ord);
}

/**
 * Build a chunk from absolute-tick events, assigning intra-tick ordinals so
 * that later round-trips reproduce this exact ordering. A trailing all-notes-off
 * sentinel is appended the way REAPER does when `endTick` is past the last event.
 */
export function buildMidiChunk(opts: {
  ppq?: number;
  events: Array<{ tick: number; bytes: number[]; ord?: number }>;
  endTick?: number;
}): MidiChunk {
  const ppq = opts.ppq ?? PPQ;
  const seen = new Map<number, number>();
  const events: MidiEvent[] = opts.events.map((e) => {
    const n = seen.get(e.tick) ?? 0;
    seen.set(e.tick, n + 1);
    return { tick: e.tick, bytes: [...e.bytes], ord: e.ord ?? n };
  });
  const sorted = sortEvents(events);
  if (opts.endTick !== undefined) {
    const last = sorted.length ? sorted[sorted.length - 1].tick : 0;
    if (opts.endTick > last) {
      sorted.push({ tick: opts.endTick, bytes: [0xb0, 0x7b, 0x00], ord: 0 });
    }
  }
  return { ppq, hasData: true, directives: [], events: sorted };
}
