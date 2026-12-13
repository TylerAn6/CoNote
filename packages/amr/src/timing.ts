// Bar/beat timing on top of a REAPER tempo map.
//
// AMR positions are musical (`bar.beat.tick`), but REAPER MIDI is stored in
// project ticks. Everything here converts between the two *exactly*: no
// floating point positions ever reach a note. Tempo changes and time signature
// changes are both honoured, so a note written at bar 9 beat 2 stays at bar 9
// beat 2 even if the user later moves a tempo marker.

export const PPQ = 960;

/** A tempo / time-signature segment. Segments always start on a bar line. */
export interface TempoPoint {
  /** start of the segment, in quarter notes from project start */
  qn: number;
  bpm: number;
  /** beats per bar */
  num: number;
  /** note value that gets one beat: 4 = quarter */
  den: number;
}

/** 1-based bar, 1-based beat, tick offset inside the beat. */
export interface Pos {
  bar: number;
  beat: number;
  tick: number;
}

export const DEFAULT_TEMPO: TempoPoint = { qn: 0, bpm: 120, num: 4, den: 4 };

interface Segment extends TempoPoint {
  /** 1-based bar number this segment starts on */
  barStart: number;
  /** length of one bar in quarter notes */
  barQn: number;
  /** length of one beat in quarter notes */
  beatQn: number;
}

function segment(p: TempoPoint, barStart: number): Segment {
  if (!(p.num > 0) || !(p.den > 0)) throw new RangeError(`bad time signature ${p.num}/${p.den}`);
  if (!(p.bpm > 0)) throw new RangeError(`bad tempo ${p.bpm}`);
  const beatQn = 4 / p.den;
  return { ...p, barStart, beatQn, barQn: beatQn * p.num };
}

export class TempoMap {
  readonly ppq: number;
  readonly segments: Segment[];

  constructor(points: TempoPoint[] = [DEFAULT_TEMPO], ppq: number = PPQ) {
    this.ppq = ppq;
    const sorted = [...points].sort((a, b) => a.qn - b.qn);
    if (sorted.length === 0) sorted.push(DEFAULT_TEMPO);
    if (sorted[0].qn !== 0) throw new RangeError('tempo map must start at qn 0');
    const segs: Segment[] = [segment(sorted[0], 1)];
    for (let i = 1; i < sorted.length; i++) {
      const prev = segs[i - 1];
      const bars = (sorted[i].qn - prev.qn) / prev.barQn;
      // A tempo change that is not on a bar line would make bar numbers
      // ambiguous. Reject it loudly rather than silently rounding.
      if (Math.abs(bars - Math.round(bars)) > 1e-9) {
        throw new RangeError(
          `tempo change at qn ${sorted[i].qn} is not on a bar line of the previous ${prev.num}/${prev.den} segment`,
        );
      }
      segs.push(segment(sorted[i], prev.barStart + Math.round(bars)));
    }
    this.segments = segs;
  }

  get length(): number {
    return this.segments.length;
  }

  /** Beats per bar at a given bar number. */
  numAt(bar: number): number {
    return this.segmentForBar(bar).num;
  }

  denAt(bar: number): number {
    return this.segmentForBar(bar).den;
  }

  bpmAtBar(bar: number): number {
    return this.segmentForBar(bar).bpm;
  }

  private segmentForBar(bar: number): Segment {
    let found = this.segments[0];
    for (const s of this.segments) if (s.barStart <= bar) found = s;
    return found;
  }

  private segmentForQn(qn: number): Segment {
    let found = this.segments[0];
    for (const s of this.segments) if (s.qn <= qn + 1e-9) found = s;
    return found;
  }

  /** Quarter-note position of a bar/beat/tick position. */
  posToQn(pos: Pos): number {
    const { bar, beat, tick } = pos;
    if (!Number.isInteger(bar) || bar < 1) throw new RangeError(`bar must be >= 1, got ${bar}`);
    if (!Number.isInteger(beat) || beat < 1) throw new RangeError(`beat must be >= 1, got ${beat}`);
    const s = this.segmentForBar(bar);
    const qn = s.qn + (bar - s.barStart) * s.barQn + (beat - 1) * s.beatQn + tick / this.ppq;
    return qn;
  }

  /** Project ticks (qn * ppq) of a bar/beat/tick position. */
  posToTicks(pos: Pos): number {
    const qn = this.posToQn(pos);
    const ticks = qn * this.ppq;
    const rounded = Math.round(ticks);
    if (Math.abs(ticks - rounded) > 1e-6) {
      throw new RangeError(`position ${formatPos(pos)} is not representable in whole ticks`);
    }
    return rounded;
  }

  /** Inverse of posToTicks. */
  ticksToPos(ticks: number): Pos {
    const qn = ticks / this.ppq;
    const s = this.segmentForQn(qn);
    const barOffset = Math.floor((qn - s.qn) / s.barQn + 1e-9);
    const bar = s.barStart + barOffset;
    const inBar = qn - (s.qn + barOffset * s.barQn);
    const beatOffset = Math.floor(inBar / s.beatQn + 1e-9);
    const inBeat = inBar - beatOffset * s.beatQn;
    return { bar, beat: beatOffset + 1, tick: Math.round(inBeat * this.ppq) };
  }

  /** Seconds at a tick, integrating the tempo map (used for item positions). */
  ticksToSeconds(ticks: number): number {
    const qn = ticks / this.ppq;
    let sec = 0;
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      const next = this.segments[i + 1];
      if (next && next.qn < qn) {
        sec += ((next.qn - s.qn) * 60) / s.bpm;
      } else {
        sec += ((qn - s.qn) * 60) / s.bpm;
        break;
      }
    }
    return sec;
  }

  /** Inverse of ticksToSeconds - .rpp stores item positions in seconds. */
  secondsToTicks(seconds: number): number {
    if (seconds < 0) throw new RangeError(`negative position ${seconds}s`);
    let startSec = 0;
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      const next = this.segments[i + 1];
      const segSec = next ? ((next.qn - s.qn) * 60) / s.bpm : Infinity;
      if (seconds < startSec + segSec || !next) {
        const qn = s.qn + ((seconds - startSec) * s.bpm) / 60;
        return Math.round(qn * this.ppq);
      }
      startSec += segSec;
    }
    throw new Error('unreachable');
  }
}

// ---------- text forms ------------------------------------------------------

/** `9.1.0`, `9.1`, `9` -> Pos (bar / beat / tick). */
export function parsePos(text: string): Pos {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new SyntaxError(`bad position "${text}" (expected bar.beat.tick)`);
  return { bar: Number(m[1]), beat: m[2] ? Number(m[2]) : 1, tick: m[3] ? Number(m[3]) : 0 };
}

export function formatPos(pos: Pos): string {
  const head = `${pos.bar}.${pos.beat}`;
  return pos.tick ? `${head}.${pos.tick}` : head;
}

/** `4/4`, `7/8`, `6/8` */
export function parseTimeSig(text: string): { num: number; den: number } {
  const m = /^(\d+)\/(\d+)$/.exec(text.trim());
  if (!m) throw new SyntaxError(`bad time signature "${text}" (expected n/d)`);
  return { num: Number(m[1]), den: Number(m[2]) };
}

export function formatTimeSig(num: number, den: number): string {
  return `${num}/${den}`;
}

// ---------- durations -------------------------------------------------------

const DUR_SYMBOL: Record<string, number> = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125 };

/** `q`, `e`, `q.` (dotted), `432t` (exact ticks). */
export function parseDuration(text: string, ppq: number = PPQ): number {
  const s = text.trim();
  const tickForm = /^(\d+)t$/.exec(s);
  if (tickForm) return Number(tickForm[1]);
  const dotted = s.endsWith('.');
  const body = dotted ? s.slice(0, -1) : s;
  const base = DUR_SYMBOL[body];
  if (base === undefined) throw new SyntaxError(`bad duration "${text}" (expected w/h/q/e/s/t, optional ".")`);
  const qn = base * (dotted ? 1.5 : 1);
  return Math.round(qn * ppq);
}

export function formatDuration(ticks: number, ppq: number = PPQ): string {
  for (const [sym, qn] of Object.entries(DUR_SYMBOL)) {
    for (const mult of [1, 1.5]) {
      const exact = qn * mult * ppq;
      if (Math.abs(exact - ticks) < 1e-9) return mult === 1.5 ? `${sym}.` : sym;
    }
  }
  return `${ticks}t`;
}

// ---------- pitch -----------------------------------------------------------

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** MIDI note number -> `C4` (C4 = 60, scientific pitch). */
export function formatPitch(pitch: number): string {
  if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) throw new RangeError(`bad pitch ${pitch}`);
  return `${SHARP[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

export function parsePitch(text: string): number {
  const s = text.trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n > 127) throw new RangeError(`bad pitch ${text}`);
    return n;
  }
  const m = /^([A-Ga-g])([#b]{0,2})(-?\d+)$/.exec(s);
  if (!m) throw new SyntaxError(`bad pitch "${text}"`);
  const base = SHARP.indexOf(m[1].toUpperCase());
  if (base < 0) throw new SyntaxError(`bad pitch "${text}"`);
  let semis = base;
  for (const acc of m[2]) semis += acc === '#' ? 1 : -1;
  const pitch = (Number(m[3]) + 1) * 12 + semis;
  if (pitch < 0 || pitch > 127) throw new RangeError(`pitch "${text}" out of MIDI range`);
  return pitch;
}
