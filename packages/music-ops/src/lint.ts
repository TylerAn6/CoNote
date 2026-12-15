import type { Item } from '../../amr/src/score.ts';
import type { DrumMap } from './map.ts';
import { drumView } from './view.ts';

export interface DrumLintOptions {
  map?: DrumMap;
  /** Flag velocities at or below this value. Default 5, 0 disables the check. */
  lowVelocityThreshold?: number;
}

export interface DrumDiagnostic {
  code: 'too_many_hands' | 'too_many_feet' | 'hihat_conflict' | 'low_velocity';
  /** Onset relative to the start of the item. */
  tick: number;
  noteIds: string[];
  message: string;
}

/**
 * Check one drummer's simultaneous attacks. Drum note lengths often describe
 * sample tails, so a later closed or pedal hit may choke a ringing open hat.
 */
export function lintDrums(item: Item, options: DrumLintOptions = {}): DrumDiagnostic[] {
  const threshold = options.lowVelocityThreshold ?? 5;
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 127) {
    throw new RangeError('lowVelocityThreshold must be an integer from 0 to 127');
  }

  const diagnostics: DrumDiagnostic[] = [];
  const end = item.lengthTick > 0 ? item.lengthTick : Infinity;
  const drums = drumView(item, options.map).filter((hit) =>
    hit.piece !== 'other' && hit.tick >= 0 && hit.tick < end);
  for (const [tick, hits] of Map.groupBy(drums, (hit) => hit.tick)) {
    const report = (code: DrumDiagnostic['code'], noteIds: string[], message: string) => {
      diagnostics.push({ code, tick, noteIds, message });
    };
    const hands: string[] = [];
    const feet: string[] = [];
    const hats: string[] = [];
    let open = false;
    let closed = false;
    for (const { piece, id, vel } of hits) {
      if (piece === 'kick' || piece === 'hh_p') feet.push(id);
      else hands.push(id);

      if (piece === 'hh_o' || piece === 'hh_c' || piece === 'hh_p') {
        hats.push(id);
        if (piece === 'hh_o') open = true;
        else closed = true;
      }
      if (threshold > 0 && vel <= threshold) {
        report('low_velocity', [id], `${piece} velocity ${vel} is unusually low. Check for an intentional ghost note.`);
      }
    }
    if (hands.length > 2) report('too_many_hands', hands, `${hands.length} simultaneous hand strikes.`);
    if (feet.length > 2) report('too_many_feet', feet, `${feet.length} simultaneous pedal strikes.`);
    if (open && closed) report('hihat_conflict', hats, 'Open and closed hi-hat attacks coincide.');
  }
  return diagnostics;
}
