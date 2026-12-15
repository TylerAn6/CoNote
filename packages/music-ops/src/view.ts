import type { Item, Note } from '../../amr/src/score.ts';
import { gmDrumMap, type DrumMap, type DrumPiece } from './map.ts';

export type DrumHit = Readonly<Note & { piece: DrumPiece }>;

/** A projection in performance order. Keep source pitches, ids and articulations. */
export function drumView(item: Item, map: DrumMap = gmDrumMap): DrumHit[] {
  return structuredClone(item.notes)
    .map((note) => ({ ...note, piece: map(note.pitch, note.ch) }))
    .sort((a, b) => a.tick - b.tick || (a.onOrd ?? 0) - (b.onOrd ?? 0));
}

/** An allow-list for one AMR item. All supplied restrictions must match. */
export interface DrumScope {
  pieces: readonly DrumPiece[];
  map?: DrumMap;
  noteIds?: readonly string[];
  pitches?: readonly number[];
  channels?: readonly number[];
  /** Half-open project tick interval. Protect notes straddling either edge. */
  range?: readonly [number, number];
}

/** Select hits without deleting the other voices from the take. */
export function instrumentFilter(item: Item, scope: DrumScope): DrumHit[] {
  const { pieces, map, noteIds, pitches, channels, range } = scope;
  if (range && (!Number.isSafeInteger(range[0]) || !Number.isSafeInteger(range[1]) || range[0] >= range[1])) {
    throw new RangeError('expected an increasing project tick range');
  }
  const ids = noteIds && new Set(noteIds);
  // A trimmed item may still contain the original, longer MIDI source.
  const end = item.lengthTick > 0 ? item.lengthTick : Infinity;
  return drumView(item, map).filter((hit) => {
    if (hit.tick < 0 || hit.tick >= end || hit.tick + hit.dur > end) return false;
    const start = item.startTick + hit.tick;
    return pieces.includes(hit.piece)
      && (!ids || ids.has(hit.id))
      && (!pitches || pitches.includes(hit.pitch))
      && (!channels || channels.includes(hit.ch))
      && (!range || (start >= range[0] && start < range[1] && start + hit.dur <= range[1]));
  });
}
