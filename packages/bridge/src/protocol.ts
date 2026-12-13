// JSON-RPC contract between Node (CoNote / iKi) and the live REAPER bridge.
//
// Transport is intentionally separate (file mailbox in P1; C++ WebSocket in P2).
// Everything here is plain JSON so both Node and Lua can encode/decode it
// without binary framing.

import type { MidiChunk, Score, TempoPoint, Track } from '../../amr/src/index.ts';
import { itemFromMidiChunk, parseMidiChunk, TempoMap } from '../../amr/src/index.ts';

export type BridgeMethod =
  | 'ping'
  | 'project.snapshot'
  | 'project.apply_midi'
  | 'project.arrange'
  | 'project.fx'
  | 'project.extstate'
  | 'project.save_copy';

export interface BridgeRequest {
  id: string;
  method: BridgeMethod;
  params?: Record<string, unknown>;
  sentAt: number;
}

export interface BridgeErrorPayload {
  code: string;
  message: string;
}

export type BridgeResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: BridgeErrorPayload };

export interface BridgeStatus {
  reaperVersion: string;
  projectPath: string;
  projectName: string;
  dirty: boolean;
  bpm: number;
  timeSigNum: number;
  timeSigDen: number;
  trackCount: number;
  playState: number;
  threadId?: string;
  updatedAt: number;
}

// ---------- live snapshot payload -------------------------------------------

export interface LiveFxInfo {
  index: number;
  name: string;
  enabled: boolean;
}

export interface LiveMidiItem {
  id: string;
  guid: string;
  name: string;
  positionSec: number;
  lengthSec: number;
  selected: boolean;
  takeCount: number;
  activeTake: number;
  ppq: number;
  /** `<SOURCE MIDI>` body lines ("E <delta> <hex> ...") */
  midiLines: string[];
}

export interface LiveTrack {
  index: number;
  guid: string;
  name: string;
  selected: boolean;
  muted: boolean;
  solo: boolean;
  fx: LiveFxInfo[];
  items: LiveMidiItem[];
}

export interface LiveMarker {
  index: number;
  isRegion: boolean;
  posSec: number;
  endSec: number;
  name: string;
}

export interface LiveSnapshot {
  reaperVersion: string;
  projectPath: string;
  projectName: string;
  threadId?: string;
  bpm: number;
  timeSigNum: number;
  timeSigDen: number;
  ppq: number;
  cursorSec: number;
  timeSelection?: { startSec: number; endSec: number };
  markers: LiveMarker[];
  tracks: LiveTrack[];
}

/** Convert a live REAPER snapshot into an AMR Score. */
export function liveSnapshotToScore(snap: LiveSnapshot): Score {
  const ppq = snap.ppq || 960;
  const tempo: TempoPoint[] = [
    { qn: 0, bpm: snap.bpm || 120, num: snap.timeSigNum || 4, den: snap.timeSigDen || 4 },
  ];
  const map = new TempoMap(tempo, ppq);
  const tracks: Track[] = snap.tracks.map((t) => {
    const items = t.items.map((it) => {
      const startTick = map.secondsToTicks(it.positionSec);
      const endTick = map.secondsToTicks(it.positionSec + it.lengthSec);
      const lengthTick = Math.max(1, endTick - startTick);
      const chunkText = ['<SOURCE MIDI', `HASDATA 1 ${it.ppq || ppq} QN`, ...it.midiLines, '>'].join('\n');
      const chunk: MidiChunk = parseMidiChunk(chunkText);
      return itemFromMidiChunk(chunk, {
        id: it.id,
        name: it.name,
        startTick,
        lengthTick,
      });
    });
    const inst = t.fx.find((f) => f.enabled)?.name;
    return {
      index: t.index,
      name: t.name,
      ...(inst ? { instrument: inst } : {}),
      items,
    };
  });
  return { ppq, tempo, tracks };
}
