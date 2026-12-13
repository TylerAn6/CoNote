// AMR - Agent Music Representation.
//
// A compact text score that is (a) readable by a model, (b) editable as a diff,
// and (c) losslessly convertible to and from REAPER's in-project MIDI. Musical
// positions are bar.beat so they survive tempo edits; every note has a stable id
// so a patch can address it.
//
//   amr 1
//   ppq 960
//   tempo 1.1 120 4/4
//   track 3 "Gtr Clean" · inst=Ample Guitar (tab) · range=E2-D6
//   item i7 · start=9.1 · len=32.1 · take=t2 · active=1 · next=44
//   b9 | n41 E3 1 q v92 s6f0 !bend | n42 B3 2 e v80 s5f2
//   b10 | cc 1 64 127 | n43 E3 1 q v78 why="resolves the suspension"
//   chords: 9.1 E | 10.1 C#m7
//
// Positions inside a `b<bar>` line are beat-relative (`2` = beat 2 of that bar,
// `2.160` = beat 2 plus 160 ticks); outside a bar line they are absolute
// (`9.2` = bar 9 beat 2).

import { PPQ } from './midi.ts';
import type { FlatEvent, Item, Note, RawEvent, Score, Track } from './score.ts';
import { emptyItem, flattenItem } from './score.ts';
import type { Pos, TempoPoint } from './timing.ts';
import {
  formatDuration,
  formatPitch,
  formatPos,
  formatTimeSig,
  parseDuration,
  parsePitch,
  parsePos,
  parseTimeSig,
  TempoMap,
} from './timing.ts';

export const AMR_VERSION = 1;

const SEPARATOR = /[·|]/;

// ---------- emitting --------------------------------------------------------

function pitchRange(range?: [number, number]): string | undefined {
  return range ? `${formatPitch(range[0])}-${formatPitch(range[1])}` : undefined;
}

function noteToken(note: Note, pos: string): string {
  const parts = [note.id, formatPitch(note.pitch), pos, formatDuration(note.dur)];
  parts.push(`v${note.vel}`);
  if (note.ch) parts.push(`c${note.ch + 1}`);
  if (note.str !== undefined) parts.push(`s${note.str}f${note.fret ?? 0}`);
  if (note.tech?.length) parts.push(`!${note.tech.join(',')}`);
  if (note.why) parts.push(`why="${note.why}"`);
  return parts.join(' ');
}

function rawToken(raw: RawEvent, pos: string): string {
  const st = raw.bytes[0] & 0xf0;
  const ch = raw.bytes[0] & 0x0f;
  const chSuffix = ch ? ` c${ch + 1}` : '';
  const why = raw.why ? ` why="${raw.why}"` : '';
  if (st === 0xb0 && raw.bytes.length >= 3) {
    return `cc ${pos} ${raw.bytes[1]} ${raw.bytes[2]}${chSuffix}${why}`;
  }
  if (st === 0xe0 && raw.bytes.length >= 3) {
    return `pb ${pos} ${raw.bytes[1] | (raw.bytes[2] << 7)}${chSuffix}${why}`;
  }
  if (st === 0xc0 && raw.bytes.length >= 2) {
    return `pc ${pos} ${raw.bytes[1]}${chSuffix}${why}`;
  }
  return `raw ${pos} ${raw.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')}${chSuffix}${why}`;
}

function emitItem(item: Item, score: Score): string[] {
  const map = new TempoMap(score.tempo, score.ppq);
  const out: string[] = [];
  const head = [`item ${item.id}`, `start=${formatPos(map.ticksToPos(item.startTick))}`];
  if (item.lengthTick) head.push(`len=${formatPos(map.ticksToPos(item.startTick + item.lengthTick))}`);
  if (item.take) {
    if (item.take.name) head.push(`take=${item.take.name}`);
    head.push(`active=${item.take.active ? 1 : 0}`);
    if (item.take.count > 1) head.push(`of=${item.take.count}`);
  }
  head.push(`next=${item.nextId}`);
  out.push(head.join(' · '));

  const render = (ev: FlatEvent, beat: number, tick: number): string | null => {
    const pos = tick ? `${beat}.${tick}` : `${beat}`;
    if (ev.kind === 'on') return noteToken(ev.note, pos);
    if (ev.kind === 'raw') return rawToken(ev.raw, pos);
    return `-${ev.note.id}`;
  };

  // Group by tick: ordering inside a tick is the only thing a note-off needs to
  // state, so decide per tick whether the implied order is already correct.
  const events = flattenItem(item);
  const groups: FlatEvent[][] = [];
  for (const ev of events) {
    const g = groups[groups.length - 1];
    if (g && g[0].tick === ev.tick) g.push(ev);
    else groups.push([ev]);
  }

  const noteIndex = new Map(item.notes.map((n, i) => [n.id, i] as const));
  const explicitOffs = new Set<number>();
  groups.forEach((group, gi) => {
    const offs = group.filter((e): e is Extract<FlatEvent, { kind: 'off' }> => e.kind === 'off');
    if (offs.length === 0) return;
    // The parser rebuilds a tick as: offs (in note order), then everything else.
    const offsArePrefix = group.slice(0, offs.length).every((e, i) => e === offs[i]);
    const offsInNoteOrder = offs.every((e, i) => i === 0 || noteIndex.get(offs[i - 1].note.id)! < noteIndex.get(e.note.id)!);
    const hasZeroLength = offs.some((e) => e.note.dur === 0);
    if (!offsArePrefix || !offsInNoteOrder || hasZeroLength) explicitOffs.add(gi);
  });

  // One line per bar, events in the exact order they will be written.
  const bars: Array<{ bar: number; tokens: string[] }> = [];
  groups.forEach((group, gi) => {
    const pos = map.ticksToPos(item.startTick + group[0].tick);
    let bar = bars[bars.length - 1];
    if (!bar || bar.bar !== pos.bar) {
      bar = { bar: pos.bar, tokens: [] };
      bars.push(bar);
    }
    for (const ev of group) {
      if (ev.kind === 'off' && !explicitOffs.has(gi)) continue;
      const at = map.ticksToPos(item.startTick + ev.tick);
      const token = render(ev, at.beat, at.tick);
      if (token) bar.tokens.push(token);
    }
  });
  for (const g of bars) if (g.tokens.length) out.push(`b${g.bar} | ${g.tokens.join(' | ')}`);

  if (item.chords?.length) {
    const chords = item.chords
      .map((c) => `${formatPos(map.ticksToPos(item.startTick + c.tick))} ${c.label}`)
      .join(' | ');
    out.push(`chords: ${chords}`);
  }

  return out;
}

export function emitScore(score: Score): string {
  const map = new TempoMap(score.tempo, score.ppq);
  const out: string[] = [`amr ${AMR_VERSION}`, `ppq ${score.ppq}`];
  for (const t of score.tempo) {
    const pos = map.ticksToPos(t.qn * score.ppq);
    out.push(`tempo ${formatPos(pos)} ${t.bpm} ${formatTimeSig(t.num, t.den)}`);
  }
  for (const track of score.tracks) {
    out.push('');
    const head = [`track ${track.index} "${track.name}"`];
    if (track.inst) head.push(`inst=${track.inst}`);
    const range = pitchRange(track.range);
    if (range) head.push(`range=${range}`);
    out.push(head.join(' · '));
    for (const item of track.items) out.push(...emitItem(item, score));
  }
  return out.join('\n') + '\n';
}

// ---------- parsing ---------------------------------------------------------

/** Split a line into tokens, keeping quoted strings together. */
function tokenize(line: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      quoted = !quoted;
      cur += c;
      continue;
    }
    if (!quoted && /\s/.test(c)) {
      if (cur) tokens.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function unquote(s: string): string {
  const m = /^"(.*)"$/.exec(s);
  return m ? m[1] : s;
}

interface HeaderPairs {
  head: string[];
  pairs: Record<string, string>;
}

function parseHeader(line: string): HeaderPairs {
  const chunks = line.split(SEPARATOR).map((s) => s.trim()).filter(Boolean);
  const head: string[] = [];
  const pairs: Record<string, string> = {};
  for (const chunk of chunks) {
    const m = /^([a-z]+)\s*[:=]\s*(.+)$/i.exec(chunk);
    if (m) pairs[m[1].toLowerCase()] = m[2].trim();
    else head.push(chunk);
  }
  return { head, pairs };
}

interface ParsedEvent {
  tick: number;
  bytes: number[];
  /** note fields when this event opens a note */
  note?: { id: string; pitch: number; dur: number; vel: number; ch: number; tech?: string[]; str?: number; fret?: number; why?: string };
  why?: string;
}

/** An explicit event, kept so its intra-tick ordinal can be renumbered later. */
interface Pending {
  tick: number;
  ord: number;
  set: (ord: number) => void;
}

function parsePosToken(token: string, bar: number | null): Pos {
  if (bar === null) return parsePos(token);
  // beat-relative inside a `b<bar>` line: `2`, `2.160`
  const parts = token.split('.');
  const beat = Number(parts[0]);
  const tick = parts[1] ? Number(parts[1]) : 0;
  if (!Number.isFinite(beat) || !Number.isFinite(tick)) throw new SyntaxError(`bad position "${token}"`);
  return { bar, beat, tick };
}

export function parseScore(text: string): Score {
  const lines = text.split('\n');
  let ppq = PPQ;
  const tempo: TempoPoint[] = [];
  const tracks: Track[] = [];
  let version = 0;

  // pending item state
  let track: Track | null = null;
  let item: Item | null = null;
  let bar: number | null = null;
  let ordAtTick = new Map<number, number>();
  let pending: Pending[] = [];
  let map: TempoMap = new TempoMap([{ qn: 0, bpm: 120, num: 4, den: 4 }], ppq);

  const finishItem = () => {
    if (!item || !track) return;
    renumberTicks(item, pending);
    item.nextId = Math.max(item.nextId, highestId(item.notes) + 1);
    track.items.push(item);
    item = null;
    bar = null;
    ordAtTick = new Map();
    pending = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('amr ')) {
      version = Number(line.slice(4).trim());
      if (version !== AMR_VERSION) throw new SyntaxError(`unsupported AMR version ${version}`);
      continue;
    }
    if (line.startsWith('ppq ')) {
      ppq = Number(line.slice(4).trim());
      continue;
    }
    if (line.startsWith('tempo ')) {
      const parts = line.split(/\s+/).slice(1);
      const pos = parsePos(parts[0]);
      const bpm = Number(parts[1]);
      const ts = parts[2] ? parseTimeSig(parts[2]) : { num: 4, den: 4 };
      // Bar numbers depend on every earlier segment, so resolve the qn against
      // the map built so far instead of assuming 4/4 all the way down.
      const soFar = new TempoMap(tempo.length ? tempo : [{ qn: 0, bpm, num: ts.num, den: ts.den }], ppq);
      const qn = tempo.length ? soFar.posToQn(pos) : 0;
      tempo.push({ qn, bpm, num: ts.num, den: ts.den });
      map = new TempoMap(tempo, ppq);
      continue;
    }
    if (line.startsWith('track ')) {
      finishItem();
      const { head, pairs } = parseHeader(line);
      const body = head.join(' ');
      const m = /^track\s+(\d+)\s*(?:"([^"]*)")?/.exec(body);
      if (!m) throw new SyntaxError(`bad track line "${line}"`);
      track = {
        index: Number(m[1]),
        name: m[2] ?? '',
        items: [],
        inst: pairs.inst,
      };
      if (pairs.range) {
        const [lo, hi] = pairs.range.split('-');
        track.range = [parsePitch(lo), parsePitch(hi)];
      }
      tracks.push(track);
      continue;
    }
    if (line.startsWith('item ')) {
      finishItem();
      if (!track) throw new SyntaxError(`item before track: "${line}"`);
      const { head, pairs } = parseHeader(line);
      const id = head.join(' ').replace(/^item\s+/, '').trim();
      const startTick = pairs.start ? map.posToTicks(parsePos(pairs.start)) : 0;
      const lengthTick = pairs.len ? map.posToTicks(parsePos(pairs.len)) - startTick : 0;
      item = emptyItem(id, startTick, lengthTick);
      item.nextId = pairs.next ? Number(pairs.next) : 1;
      if (pairs.take || pairs.active || pairs.of) {
        item.take = {
          name: pairs.take,
          active: pairs.active !== '0',
          index: 1,
          count: pairs.of ? Number(pairs.of) : 1,
        };
      }
      bar = null;
      continue;
    }
    if (line.startsWith('chords:')) {
      if (!item) throw new SyntaxError(`chords before item: "${line}"`);
      item.chords = line
        .slice('chords:'.length)
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [posText, ...rest] = s.split(/\s+/);
          return { tick: map.posToTicks(parsePos(posText)) - item!.startTick, label: rest.join(' ') };
        });
      continue;
    }

    // bar line: `b9 | n41 ... | n42 ...`
    const barMatch = /^b(\d+)\s*(?:\|\s*(.*))?$/.exec(line);
    let body = line;
    if (barMatch) {
      bar = Number(barMatch[1]);
      body = barMatch[2] ?? '';
      if (!body) continue;
    }
    if (!item) continue;
    for (const seg of body.split('|').map((s) => s.trim()).filter(Boolean)) {
      // `-n41`: an explicit note-off, present when its tick is shared.
      if (seg.startsWith('-n')) {
        const id = seg.slice(1);
        const note = item.notes.find((n) => n.id === id);
        if (!note) throw new SyntaxError(`note-off for unknown note "${id}"`);
        const offTick = note.tick + note.dur;
        const ord = ordAtTick.get(offTick) ?? 0;
        ordAtTick.set(offTick, ord + 1);
        note.offOrd = ord;
        pending.push({ tick: offTick, ord, set: (o) => (note.offOrd = o) });
        continue;
      }
      const ev = parseEvent(seg, bar, map, item, ppq);
      if (!ev) continue;
      pushEvent(item, ev, ordAtTick, pending);
    }
  }
  finishItem();

  if (tempo.length === 0) tempo.push({ qn: 0, bpm: 120, num: 4, den: 4 });
  tempo.sort((a, b) => a.qn - b.qn);
  const score: Score = { ppq, tempo, tracks };
  // Re-derive the tempo map with the final ppq, then fix up item positions.
  map = new TempoMap(score.tempo, ppq);
  return score;
}

function highestId(notes: Note[]): number {
  let max = 0;
  for (const n of notes) {
    const m = /^n(\d+)$/.exec(n.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * Give every event at a tick its final ordinal.
 *
 * The writer assumes this reconstruction: note-offs first (in note order),
 * then the explicitly written events in text order. Only when the real order
 * deviates does the text carry `-n<id>` tokens, and then those offs are explicit.
 */
function renumberTicks(item: Item, pending: Pending[]): void {
  interface Bucket {
    implicit: Note[];
    explicit: Pending[];
  }
  const buckets = new Map<number, Bucket>();
  const bucket = (tick: number): Bucket => {
    let b = buckets.get(tick);
    if (!b) {
      b = { implicit: [], explicit: [] };
      buckets.set(tick, b);
    }
    return b;
  };

  for (const p of pending) bucket(p.tick).explicit.push(p);
  for (const note of item.notes) {
    if (note.offOrd === undefined) bucket(note.tick + note.dur).implicit.push(note);
  }

  for (const { implicit, explicit } of buckets.values()) {
    let next = 0;
    for (const note of implicit) note.offOrd = next++;
    for (const p of explicit.sort((a, b) => a.ord - b.ord)) p.set(next++);
  }
}

function pushEvent(item: Item, ev: ParsedEvent, ordAtTick: Map<number, number>, pending: Pending[]): void {
  const ord = ordAtTick.get(ev.tick) ?? 0;
  ordAtTick.set(ev.tick, ord + 1);
  if (ev.note) {
    const note: Note = {
      id: ev.note.id,
      pitch: ev.note.pitch,
      tick: ev.tick,
      dur: ev.note.dur,
      vel: ev.note.vel,
      ch: ev.note.ch,
      tech: ev.note.tech,
      str: ev.note.str,
      fret: ev.note.fret,
      why: ev.note.why,
      onOrd: ord,
    };
    item.notes.push(note);
    pending.push({ tick: ev.tick, ord, set: (o) => (note.onOrd = o) });
    return;
  }
  const raw: RawEvent = { tick: ev.tick, bytes: ev.bytes, ord, why: ev.why };
  item.raw.push(raw);
  pending.push({ tick: ev.tick, ord, set: (o) => (raw.ord = o) });
}

function parseEvent(
  seg: string,
  bar: number | null,
  map: TempoMap,
  item: Item,
  ppq: number,
): ParsedEvent | null {
  const tokens = tokenize(seg);
  if (tokens.length === 0) return null;
  const head = tokens[0];

  if (head.startsWith('n')) {
    const id = head;
    const pitch = parsePitch(tokens[1]);
    const pos = parsePosToken(tokens[2], bar);
    const dur = parseDuration(tokens[3], ppq);
    let vel = 90;
    let ch = 0;
    let tech: string[] | undefined;
    let str: number | undefined;
    let fret: number | undefined;
    let why: string | undefined;
    for (const t of tokens.slice(4)) {
      if (t.startsWith('v')) vel = Number(t.slice(1));
      else if (t.startsWith('c')) ch = Number(t.slice(1)) - 1;
      else if (t.startsWith('s') && t.includes('f')) {
        const m = /^s(\d+)f(-?\d+)$/.exec(t);
        if (m) {
          str = Number(m[1]);
          fret = Number(m[2]);
        }
      } else if (t.startsWith('!')) tech = t.slice(1).split(',').filter(Boolean);
      else if (t.startsWith('why=')) why = unquote(t.slice(4));
    }
    const abs = map.posToTicks(pos) - item.startTick;
    return { tick: abs, bytes: [], note: { id, pitch, dur, vel, ch, tech, str, fret, why } };
  }

  const kind = head;
  const pos = parsePosToken(tokens[1], bar);
  const abs = map.posToTicks(pos) - item.startTick;
  let ch = 0;
  let why: string | undefined;
  const rest: string[] = [];
  for (const t of tokens.slice(2)) {
    if (t.startsWith('c') && /^c\d+$/.test(t)) ch = Number(t.slice(1)) - 1;
    else if (t.startsWith('why=')) why = unquote(t.slice(4));
    else rest.push(t);
  }

  if (kind === 'cc') return { tick: abs, bytes: [0xb0 | ch, Number(rest[0]), Number(rest[1])], why };
  if (kind === 'pb') {
    const v = Number(rest[0]);
    return { tick: abs, bytes: [0xe0 | ch, v & 0x7f, (v >> 7) & 0x7f], why };
  }
  if (kind === 'pc') return { tick: abs, bytes: [0xc0 | ch, Number(rest[0])], why };
  if (kind === 'raw') {
    const bytes = rest.map((h) => parseInt(h, 16));
    if (ch) bytes[0] = (bytes[0] & 0xf0) | ch;
    return { tick: abs, bytes, why };
  }
  throw new SyntaxError(`unknown AMR event "${seg}"`);
}
