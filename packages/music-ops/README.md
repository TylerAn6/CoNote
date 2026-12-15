# @conote/music-ops

The drum pack operates on a single AMR `Item`. All operations run locally on Node 24+
and leave their input intact. The host chooses the drum track and active take.

Run from the repository root to tighten and soften one snare while keeping the hat.

```sh
node --input-type=module <<'JS'
import { parseMidiChunk, emitMidiChunk } from './packages/amr/src/midi.ts';
import { itemFromMidiChunk } from './packages/amr/src/score.ts';
import { drumView, editDrumMidi, parseMidiNoteNames, quantize, velocityScale } from './packages/music-ops/src/index.ts';

const source = parseMidiChunk('E 0 99 2a 40\nE 30 99 2a 00\nE 200 99 3c 64\nE 30 89 3c 2a');
const map = parseMidiNoteNames('60 Acoustic Snare');
const scope = { pieces: ['snare'], channels: [9], map };
const result = editDrumMidi(source, (item) => {
  const tighter = quantize(item, scope, { grid: source.ppq / 4, strength: 100 });
  return velocityScale(tighter, scope, 0.8);
});
console.table(drumView(itemFromMidiChunk(result, { id: 'kit' }), map));
console.log(emitMidiChunk(result));
JS
```

The snare moves from tick 230 to 240 and velocity 100 to 80. Its release velocity
remains 42. The closed hat at tick 0 still ends with a zero-velocity note-on.

## Selection

- `drumView(item, map?)` returns detached hits in performance order with their original
  AMR fields and a `piece` alias. Ticks in the view and diagnostics are item-relative.
- `parseMidiNoteNames(text)` accepts one track, its `<MIDINOTENAMES` block or a note-name
  text file. For an RPP project use `parseMidiNoteNames(blockText(track.block))`.
  A zero-based channel entry overrides omni (-1), then GM fills gaps. Common English kit
  labels resolve to `kick`, `snare`, `hh_c`, `hh_o`, `hh_p`, `crash`, `ride` or `tom`.
  Explicit blanks and unfamiliar labels map to `other`. Custom kits can pass a `DrumMap` function.
- `instrumentFilter(item, scope)` selects hits without removing anything. Each transform
  uses the same allow-list. Specify `pieces` and optionally `map`, `channels`, `pitches`,
  `noteIds` and `range`. All filters intersect. An empty list matches nothing.
  IDs belong to one item and should come from the same snapshot.
- A locked `range` is a half-open interval in **project ticks**. Only complete notes
  inside it are selected. An attempted move across a lock throws before returning any edit.
  Notes hidden or cut short by a trim stay untouched. Timing is bounded by the earlier
  of the item end and a trailing all-notes-off marker. Length 0 means unknown.

## Operations

Grids use whole ticks from the project origin. For sixteenths use `ppq / 4`.

| Operation | Parameters after item and scope | Behavior |
| --- | --- | --- |
| `quantize` | `{ grid, strength: 75 }` | Move 75% towards the nearest line. Default 100%. |
| `swing` | `{ grid, amount: 15 }` | Offset odd subdivisions by amount/300 of the grid. Range −100 to 100. At 100 a straight pair becomes a 2:1 shuffle. |
| `humanize` | `{ seed: 42, timing: 6, velocity: 4 }` | Unsigned 32-bit seed. Jitter by up to 6 ticks and 4 velocity units. Locked hits consume no random draws. |
| `velocityScale` | `0.8` | Multiply by a nonnegative factor, round and clamp to 1–127. |

Use `editDrumMidi(source, transform, { startTick, lengthTick, projectPpq })` for lossless
edits to an existing AMR `MidiChunk`. The item offset, length, grid, range and callback
all use project ticks. The adapter reads the source PPQ from the chunk and writes the
result at that same resolution. Omitting `projectPpq` assumes both scales are equal.
The adapter updates the original note-on/off events, retaining release bytes, directives,
controllers and untouched event order. It rejects changes to note pairing. RPP delta
times depend on adjacent events, so tests compare the locked stream from a common origin
and the entire serialized source for identity edits.

Use `editDrumMidiLines(midiLines, transform, options)` directly on the bridge's raw
event array to preserve selected and muted flags (`e`, `Em`, `em`). The scope still
determines which notes to edit. Pass the original lines before AMR parsing. The chunk
adapter rejects unparsed event rows in directives because their positions are lost.

Bridge lines have no PPQ header. Pass both resolutions from the snapshot. For example,
with the item bounds already converted from seconds to project ticks:

```ts
const result = editDrumMidiLines(liveItem.midiLines,
  (item) => quantize(item, { pieces: ['snare'] }, { grid: snapshot.ppq / 4 }),
  { startTick, lengthTick, sourcePpq: liveItem.ppq, projectPpq: snapshot.ppq });
```

The bridge defaults to 960 source ticks per quarter note. Both adapters reject events
that go backwards in time and conversions that would require fractional ticks in either
direction. This prevents silent reordering or rounding of locked hits.

`lintDrums(item, { map, lowVelocityThreshold: 5 })` returns diagnostics with `code`, `tick`,
`noteIds` and `message`. It assumes one drummer, two hands and two feet. Only simultaneous
attacks count. A later closed or pedal hit can choke an open hat. Unknown pieces are
ignored. Low velocities are advisory and setting the threshold to 0 disables that check.

Run `node --test "packages/music-ops/tests/*.test.ts"` for the standalone suite.
