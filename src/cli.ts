#!/usr/bin/env node
// conote - the command line surface of the DAW semantic layer.
//
// This is the whole loop without the REAPER extension: read a project as AMR,
// patch it, write it back, render it. The extension will later replace the file
// reads with live state, but the operations stay the same.
//
//   conote snapshot <project.rpp>              print the score as AMR
//   conote edit <project.rpp> --patch p.json   apply patch ops, write a new project
//   conote render <project.rpp>                render via REAPER
//
// Flags:
//   --out <path>        where to write (default: <project>.conote.rpp)
//   --in-place          overwrite the project instead of writing next to it
//   --no-new-take       replace the active take instead of adding a proposal take
//   --json              machine-readable summary on stderr

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

import type { PatchOp, Score } from '../packages/amr/src/index.ts';
import {
  applyPatch,
  buildMidiChunk,
  describeChange,
  emitMidiChunk,
  emitScore,
  itemFromMidiChunk,
  itemToMidiChunk,
  parsePos,
  TempoMap,
} from '../packages/amr/src/index.ts';
import {
  addMidiItem,
  addTrack,
  itemBlockIndex,
  itemIds,
  projectScore,
  readProject,
  serializeRpp,
  setLine,
  unsupportedReason,
  writeItemMidi,
} from '../packages/rpp/src/index.ts';
import { listFiles, renderProject } from '../spikes/p0/lib/reaper.ts';

const argv = process.argv.slice(2);
const command = argv[0];
const positional = argv.slice(1).filter((a) => !a.startsWith('--'));
const has = (flag: string) => argv.includes(`--${flag}`);
const flagValue = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

function fail(message: string): never {
  console.error(`conote: ${message}`);
  process.exit(1);
}

function loadProject(path: string) {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`cannot read ${path}`);
  }
  const view = readProject(text);
  const reason = unsupportedReason(view);
  if (reason) fail(reason);
  return { text, view };
}

// ---------- snapshot --------------------------------------------------------

function snapshot(path: string): void {
  const { view } = loadProject(path);
  const score = projectScore(view);
  process.stdout.write(emitScore(score));
  if (has('json')) {
    const items = itemIds(view).filter(({ item }) => item.midiTakes.length > 0);
    console.error(
      JSON.stringify({
        tracks: view.tracks.length,
        items: items.length,
        tempo: view.tempo,
        ids: items.map((i) => i.id),
      }),
    );
  }
}

// ---------- edit ------------------------------------------------------------

/** Patch JSON may write positions as `{bar,beat,tick}` or as "9.1". */
function normalizeOps(raw: unknown, defaultItem?: string): PatchOp[] {
  if (!Array.isArray(raw)) fail('patch file must contain an array of operations');
  return raw.map((op, i) => {
    if (typeof op !== 'object' || op === null) fail(`op ${i + 1} is not an object`);
    const copy = { ...(op as Record<string, unknown>) };
    if (typeof copy.at === 'string') copy.at = parsePos(copy.at);
    if (!copy.op) fail(`op ${i + 1} has no "op" field`);
    if (copy.op === 'add' && !copy.item && defaultItem) copy.item = defaultItem;
    return copy as PatchOp;
  });
}

function edit(path: string, patchPath: string): void {
  const { view } = loadProject(path);
  const blocks = itemBlockIndex(view);
  let score = projectScore(view);
  const before = score;
  const map = new TempoMap(score.tempo, score.ppq);

  // Optionally give the agent its own track and item to write into, so a new
  // part never lands on top of the user's existing performance.
  let newItemId: string | undefined;
  if (has('new-track')) {
    const name = flagValue('new-track') ?? 'CoNote';
    const range = flagValue('range');
    if (!range) fail('--new-track needs --range <start>-<end>, e.g. --range 9.1-17.1');
    const [startText, endText] = range.split('-');
    const startTick = map.posToTicks(parsePos(startText));
    const endTick = map.posToTicks(parsePos(endText));
    if (endTick <= startTick) fail(`empty range ${range}`);

    const startSec = map.ticksToSeconds(startTick);
    const endSec = map.ticksToSeconds(endTick);
    const empty = buildMidiChunk({ events: [], endTick: endTick - startTick });

    const trackBlock = addTrack(view.root, { name, jsfx: 'CoNote/conote_draft_synth.jsfx' });
    const itemBlock = addMidiItem(trackBlock, {
      positionSec: startSec,
      lengthSec: endSec - startSec,
      name,
      chunk: empty,
    });

    newItemId = `i-${view.tracks.length + 1}`;
    const item = itemFromMidiChunk(empty, { id: newItemId, startTick, lengthTick: endTick - startTick });
    score = {
      ...score,
      tracks: [...score.tracks, { index: score.tracks.length + 1, name, items: [item] }],
    };
    blocks.set(newItemId, {
      block: itemBlock,
      position: startSec,
      length: endSec - startSec,
      name,
      midiTakes: [empty],
      activeTake: 0,
    });
  }

  let patchText: string;
  try {
    patchText = readFileSync(patchPath, 'utf8');
  } catch {
    fail(`cannot read patch ${patchPath}`);
  }

  let ops: PatchOp[];
  try {
    ops = normalizeOps(JSON.parse(patchText), newItemId);
  } catch (err) {
    fail(`bad patch JSON: ${(err as Error).message}`);
  }

  const result = applyPatch(score, ops);
  const changes = result.changes;
  score = result.score;

  // Only rewrite items whose notes actually changed, so untouched tracks keep
  // their exact bytes.
  let written = 0;
  for (const track of score.tracks) {
    for (const item of track.items) {
      const block = blocks.get(item.id);
      if (!block) continue;
      const was = before.tracks.find((t) => t.index === track.index)?.items.find((i) => i.id === item.id);
      const changed = !was || emitMidiChunk(itemToMidiChunk(was)) !== emitMidiChunk(itemToMidiChunk(item));
      if (!changed) continue;
      // A freshly created item already holds the right take.
      writeItemMidi(block, itemToMidiChunk(item), { newTake: !has('no-new-take') && item.id !== newItemId });
      written++;
    }
  }

  const outPath = has('in-place')
    ? path
    : (flagValue('out') ?? join(dirname(path), `${basename(path, extname(path))}.conote.rpp`));
  writeFileSync(outPath, serializeRpp(view.root));

  for (const change of changes) console.log(describeChange(change, score.ppq));
  console.log(`\n${changes.length} change(s) in ${written} item(s)`);
  console.log(`wrote ${outPath}`);

  if (has('json')) console.error(JSON.stringify({ changes, out: outPath, item: newItemId }));
}

// ---------- render ----------------------------------------------------------

function render(path: string): void {
  const { view } = loadProject(path);
  // REAPER resolves RENDER_FILE against the project's folder, so make it absolute.
  const outDir = resolve(flagValue('out') ?? join(dirname(path), 'render'));
  const pattern = flagValue('pattern') ?? 'mix';
  mkdirSync(outDir, { recursive: true });

  // Render settings live in the project; inject them into a copy so the user's
  // file is never modified by a render.
  setLine(view.root, 'RENDER_FILE', outDir);
  setLine(view.root, 'RENDER_PATTERN', pattern);
  if (!view.root.children.some((c) => c.tag === 'RENDER_FMT')) {
    setLine(view.root, 'RENDER_FMT', '0 2 48000', { quote: false });
  }
  if (!view.root.children.some((c) => c.tag === 'RENDER_RANGE')) {
    setLine(view.root, 'RENDER_RANGE', '1 0 0 18 1000', { quote: false });
  }
  if (!view.root.children.some((c) => c.tag === 'RENDER_ADDTOPROJ')) {
    setLine(view.root, 'RENDER_ADDTOPROJ', '0', { quote: false });
  }

  const tmp = join(outDir, `${basename(path, extname(path))}.render.rpp`);
  writeFileSync(tmp, serializeRpp(view.root));

  const res = renderProject(tmp);
  if (!res.ok) fail(`REAPER exited ${res.status}\n${res.stderr}`);

  const wav = listFiles(outDir).find((f) => basename(f) === `${pattern}.wav`);
  console.log(`rendered in ${Math.round(res.ms)}ms`);
  console.log(wav ? `wrote ${wav}` : `output in ${outDir}`);
}

// ---------- dispatch --------------------------------------------------------

const [target] = positional;

switch (command) {
  case 'snapshot':
    if (!target) fail('usage: conote snapshot <project.rpp>');
    snapshot(target);
    break;
  case 'edit': {
    const patch = flagValue('patch');
    if (!target || !patch) fail('usage: conote edit <project.rpp> --patch <patch.json>');
    edit(target, patch);
    break;
  }
  case 'render':
    if (!target) fail('usage: conote render <project.rpp>');
    render(target);
    break;
  default:
    console.error(`conote - DAW semantic layer

  snapshot <project.rpp>              print the score as AMR
  edit <project.rpp> --patch p.json   apply patch operations
  render <project.rpp>                render through REAPER

options: --out <path>  --in-place  --no-new-take  --json`);
    process.exit(command ? 1 : 0);
}
