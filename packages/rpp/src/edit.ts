// Edits to an .rpp tree.
//
// All mutations are surgical: they touch the nodes they must and leave every
// other byte alone, so an edit to one item cannot corrupt an envelope somewhere
// else in the project.

import type { MidiChunk } from '../../amr/src/index.ts';
import { emitMidiChunk } from '../../amr/src/index.ts';
import type { RppBlock } from './parse.ts';
import { appendBlock, indentForChildren, replaceBody, setLine } from './parse.ts';
import type { RppItemView } from './project.ts';

const chunkLines = (chunk: MidiChunk): string[] => emitMidiChunk(chunk).split('\n');

/**
 * Write a MIDI chunk into an item.
 *
 * `newTake` is the default because the architecture treats takes as versions:
 * the agent's version sits next to yours, and switching between them is the
 * comparison. It also means a bad proposal never destroys existing work.
 */
export function writeItemMidi(item: RppItemView, chunk: MidiChunk, opts: { newTake?: boolean } = {}): void {
  const newTake = opts.newTake ?? true;
  const sources = item.block.children.filter(
    (c): c is RppBlock => c.type === 'block' && c.tag === 'SOURCE' && c.header.includes('MIDI'),
  );

  if (!newTake && sources.length > 0) {
    const target = sources[Math.min(item.activeTake, sources.length - 1)];
    replaceBody(target, chunkLines(chunk).slice(1, -1));
    return;
  }

  const added = appendBlock(item.block, 'SOURCE', 'MIDI', chunkLines(chunk).slice(1, -1));
  // REAPER records which take is active; the new one is the last.
  if (!item.block.children.some((c) => c.type === 'line' && c.tag === 'TAKE')) {
    const indent = indentForChildren(item.block);
    item.block.children.push({
      type: 'line',
      raw: `${indent}TAKE SEL`,
      tag: 'TAKE',
      value: 'SEL',
    });
  }
  void added;
}

/** Move or resize an item. Positions in .rpp are seconds. */
export function setItemBounds(item: RppItemView, positionSec: number, lengthSec?: number): void {
  setLine(item.block, 'POSITION', positionSec.toFixed(14), { quote: false });
  if (lengthSec !== undefined) setLine(item.block, 'LENGTH', lengthSec.toFixed(14), { quote: false });
  item.position = positionSec;
  if (lengthSec !== undefined) item.length = lengthSec;
}

export function setProjectTempo(root: RppBlock, bpm: number, num = 4, den = 4): void {
  setLine(root, 'TEMPO', `${bpm} ${num} ${den}`, { quote: false });
}

export interface NewTrackOptions {
  name: string;
  /** JSFX to load, relative to the REAPER Effects folder */
  jsfx?: string;
  /** JSFX slider values, padded to 64 the way REAPER writes them */
  params?: number[];
}

/** Append a track, optionally with a draft instrument already on it. */
export function addTrack(root: RppBlock, opts: NewTrackOptions): RppBlock {
  const track = appendBlock(root, 'TRACK', '', [`NAME ${opts.name}`]);
  if (opts.jsfx) {
    const chain = appendBlock(track, 'FXCHAIN', '', ['SHOW 0', 'LASTSEL 0', 'DOCKED 0']);
    const params = [...(opts.params ?? [])].map(String);
    while (params.length < 64) params.push('-');
    appendBlock(chain, 'JS', `"${opts.jsfx}" ""`, [params.join(' ')]);
  }
  return track;
}

export interface NewMidiItemOptions {
  positionSec: number;
  lengthSec: number;
  name?: string;
  chunk: MidiChunk;
}

/** Append a MIDI item to a track. */
export function addMidiItem(track: RppBlock, opts: NewMidiItemOptions): RppBlock {
  const lines = [
    `POSITION ${opts.positionSec.toFixed(14)}`,
    `LENGTH ${opts.lengthSec.toFixed(14)}`,
    ...(opts.name ? [`NAME ${opts.name}`] : []),
  ];
  const item = appendBlock(track, 'ITEM', '', lines);
  appendBlock(item, 'SOURCE', 'MIDI', chunkLines(opts.chunk).slice(1, -1));
  return item;
}

/** Rename a track (used when the agent adds a part to an existing track). */
export function renameTrack(track: RppBlock, name: string): void {
  setLine(track, 'NAME', name);
}
