// Semantic view over an .rpp: what the agent is allowed to reason about.
//
// The tree stays the source of truth (so unknown blocks survive untouched); this
// layer only reads it into the vocabulary AMR uses - tempo, tracks, items, MIDI.

import type { Item, MidiChunk, Score, TempoPoint } from '../../amr/src/index.ts';
import { itemFromMidiChunk, parseMidiChunk, TempoMap } from '../../amr/src/index.ts';
import type { RppBlock } from './parse.ts';
import {
  blocksWith,
  firstBlock,
  numberOf,
  parseRpp,
  valueOf,
} from './parse.ts';

export interface RppItemView {
  block: RppBlock;
  /** seconds, as stored in the project */
  position: number;
  length: number;
  name?: string;
  /** every MIDI take on the item, in order */
  midiTakes: MidiChunk[];
  /** index of the active take, when the project says so */
  activeTake: number;
}

export interface RppTrackView {
  block: RppBlock;
  name: string;
  items: RppItemView[];
}

export interface ProjectView {
  root: RppBlock;
  tempo: TempoPoint;
  /** true when the project has a tempo map we cannot represent yet */
  hasTempoMap: boolean;
  tracks: RppTrackView[];
}

export function readProject(source: string | RppBlock): ProjectView {
  const root = typeof source === 'string' ? parseRpp(source) : source;

  const tempoLine = root.children.find((c) => c.type === 'line' && c.tag === 'TEMPO');
  if (!tempoLine || tempoLine.type !== 'line') throw new SyntaxError('project has no TEMPO line');
  const [bpm, num, den] = tempoLine.value.trim().split(/\s+/).map(Number);
  const tempo: TempoPoint = { qn: 0, bpm, num, den };

  const hasTempoMap = detectTempoMap(root, bpm);

  const tracks: RppTrackView[] = blocksWith(root, 'TRACK').map((track) => ({
    block: track,
    name: valueOf(track, 'NAME') ?? '',
    items: blocksWith(track, 'ITEM').map(readItem),
  }));

  return { root, tempo, hasTempoMap, tracks };
}

/**
 * A tempo map we cannot read yet must be loud, not silent: if the agent thinks a
 * project is 120 bpm throughout while it actually changes, every bar number it
 * produces is wrong.
 */
function detectTempoMap(root: RppBlock, projectBpm: number): boolean {
  const env = firstBlock(root, 'TEMPOENVEX');
  if (!env) return false;
  const points = env.children.filter((c) => c.type === 'line' && c.tag === 'PT');
  if (points.length === 0) return false;
  if (points.length === 1 && points[0].type === 'line') {
    const bpm = Number(points[0].value.trim().split(/\s+/)[1]);
    return Number.isFinite(bpm) && Math.abs(bpm - projectBpm) > 1e-6;
  }
  return true;
}

function readItem(block: RppBlock): RppItemView {
  const takes = blocksWith(block, 'SOURCE').filter((s) => s.tag === 'SOURCE' && isMidi(s));
  const midiTakes = takes.map((s) => parseMidiChunk(blockText(s)));
  const sel = block.children.find((c) => c.type === 'line' && c.tag === 'TAKE' && c.value.trim() === 'SEL');
  return {
    block,
    position: numberOf(block, 'POSITION') ?? 0,
    length: numberOf(block, 'LENGTH') ?? 0,
    name: valueOf(block, 'NAME'),
    midiTakes,
    // REAPER marks the selected take with a trailing `TAKE SEL`; it is the last
    // take when the item carries several sources.
    activeTake: sel ? midiTakes.length - 1 : 0,
  };
}

const isMidi = (source: RppBlock): boolean => source.header.includes('MIDI');

/** A block rendered back to text, as the MIDI codec expects it. */
export function blockText(block: RppBlock): string {
  const out: string[] = [];
  const walk = (node: RppBlock) => {
    out.push(node.header);
    for (const child of node.children) {
      if (child.type === 'block') walk(child);
      else out.push(child.raw);
    }
    out.push(node.close);
  };
  walk(block);
  return out.join('\n');
}

/** True when the project uses features the AMR layer cannot represent yet. */
export function unsupportedReason(view: ProjectView): string | null {
  if (view.hasTempoMap) return 'project has a tempo map (multiple tempo points); only a single project tempo is supported';
  return null;
}

// ---------- project <-> score ----------------------------------------------

/**
 * Item ids, unique across the whole project.
 *
 * REAPER's IID is stable across sessions, so it is preferred: a conversation can
 * come back tomorrow and still name the same item. Items without one get a
 * counter, and both paths check for collisions.
 */
export function itemIds(view: ProjectView): Array<{ track: RppTrackView; item: RppItemView; id: string }> {
  const used = new Set<string>();
  let counter = 0;
  const out: Array<{ track: RppTrackView; item: RppItemView; id: string }> = [];
  for (const track of view.tracks) {
    for (const item of track.items) {
      const iid = numberOf(item.block, 'IID');
      let id = iid !== undefined ? `i${iid}` : '';
      if (id === '' || used.has(id)) {
        do {
          id = `i${++counter}`;
        } while (used.has(id));
      }
      used.add(id);
      out.push({ track, item, id });
    }
  }
  return out;
}

/** Convert every MIDI item in the project into an AMR score. */
export function projectScore(view: ProjectView, opts: { ppq?: number } = {}): Score {
  const reason = unsupportedReason(view);
  if (reason) throw new Error(reason);

  const ppq = opts.ppq ?? 960;
  const map = new TempoMap([view.tempo], ppq);
  const ids = itemIds(view);

  const tracks = view.tracks.map((track, ti) => ({
    index: ti + 1,
    name: track.name,
    items: ids
      .filter((entry) => entry.track === track && entry.item.midiTakes.length > 0)
      .map(({ item, id }) => {
        const startTick = map.secondsToTicks(item.position);
        const endTick = map.secondsToTicks(item.position + item.length);
        const chunk = item.midiTakes[item.activeTake] ?? item.midiTakes[0];
        const amr = itemFromMidiChunk(chunk, {
          id,
          startTick,
          lengthTick: endTick - startTick,
        });
        if (item.midiTakes.length > 1) {
          amr.take = { index: item.activeTake + 1, count: item.midiTakes.length, active: true };
        }
        return amr;
      }),
  }));

  return { ppq, tempo: [view.tempo], tracks };
}

/** Every AMR item id mapped to the .rpp block it came from. */
export function itemBlockIndex(view: ProjectView): Map<string, RppItemView> {
  return new Map(itemIds(view).map(({ id, item }) => [id, item]));
}
