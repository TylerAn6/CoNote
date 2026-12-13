// Coarse-grained DAW tools exposed to iKi via MCP (and reusable in CLI / ptc).
//
// Dual-mode:
// - Live mode: talks to CoNote_Bridge.lua inside a running REAPER session
//   (native Undo blocks, live selection, FX, markers, proposal takes).
// - File mode: operates directly on a `.rpp` file when `projectPath` is given
//   or when the live bridge is not active.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

import type { PatchOp, Score } from '../../amr/src/index.ts';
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
} from '../../amr/src/index.ts';
import type { LiveSnapshot } from '../../bridge/src/index.ts';
import {
  BridgeClient,
  encodeForListen,
  liveSnapshotToScore,
  measureAudio,
} from '../../bridge/src/index.ts';
import {
  addMidiItem,
  addTrack,
  itemBlockIndex,
  projectScore,
  readProject,
  serializeRpp,
  setLine,
  unsupportedReason,
  writeItemMidi,
} from '../../rpp/src/index.ts';
import { listFiles, renderProject } from '../../../spikes/p0/lib/reaper.ts';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const DAW_TOOLS: ToolDefinition[] = [
  {
    name: 'daw_status',
    description: 'Check live REAPER bridge connection status, active project, tempo, track count, and bound iKi threadId.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'daw_snapshot',
    description:
      'Read the DAW project as compact Agent Music Representation (AMR) with track/FX/selection/marker context. Uses live REAPER if connected, or `projectPath` for file mode.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Optional .rpp path (file mode fallback)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'daw_edit',
    description:
      'Apply AMR patch operations (add/del/set notes, with optional `why` teaching rationale). Defaults to creating a non-destructive proposal take so the user can A/B compare. In live REAPER, wrapped in a single Undo block.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        projectPath: { type: 'string', description: 'Optional .rpp path (file mode)' },
        outPath: { type: 'string', description: 'Output .rpp path in file mode' },
        ops: {
          type: 'array',
          description: 'AMR PatchOp list: { op: "add"|"del"|"set", ... }',
          items: { type: 'object' },
        },
        newTrack: { type: 'string', description: 'Create a new track with this name and write notes into it' },
        range: { type: 'string', description: 'Bar.beat range for newTrack, e.g. "9.1-17.1"' },
        newTake: { type: 'boolean', description: 'Append as a proposal take (default true)' },
        takeName: { type: 'string', description: 'Label for the proposal take' },
        undoLabel: { type: 'string', description: 'Undo block label in REAPER' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'daw_arrange',
    description:
      'Arrange live REAPER session: add timeline comments (markers/regions), add/rename/mute/solo tracks, set time selection, or control transport (play/stop/seek).',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        ops: { type: 'array', items: { type: 'object' } },
        undoLabel: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'daw_fx',
    description: 'Inspect or modify track FX in live REAPER (list FX + formatted parameter values, add FX by name, set normalized parameter).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'set_param'] },
        trackIndex: { type: 'number', description: '1-based track index' },
        trackName: { type: 'string' },
        name: { type: 'string', description: 'FX name for action=add' },
        fxIndex: { type: 'number' },
        paramIndex: { type: 'number' },
        value: { type: 'number', description: 'Normalized 0..1 parameter value' },
        maxParams: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'daw_render',
    description:
      'Render a REAPER project (or live project) offline to WAV and run an RMS silence health check (fails loudly if audio is silent due to missing plugins).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to .rpp (if omitted, saves & renders live REAPER project)' },
        outDir: { type: 'string', description: 'Output directory for rendered WAV' },
        pattern: { type: 'string', description: 'Output filename stem (default "mix")' },
        allowSilent: { type: 'boolean', description: 'Do not error on silent audio (default false)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'daw_listen',
    description:
      'Listen to a rendered section or audio file using GPT-6.3 Astra native audio input (Responses API input_audio) and return musical analysis / transcription / feedback.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'What to listen for (e.g. groove, pitch errors, guitar articulation, chords)' },
        audioPath: { type: 'string', description: 'Existing audio file to listen to (skips render if provided)' },
        projectPath: { type: 'string', description: 'Project .rpp to render before listening' },
        startSec: { type: 'number', description: 'Start offset in seconds to slice' },
        durationSec: { type: 'number', description: 'Duration in seconds to slice (recommended <= 30s)' },
        lossless: { type: 'boolean', description: 'Send mono WAV instead of mono MP3 96k' },
        model: { type: 'string', description: 'Model ID (default CONOTE_MODEL or gpt-6.3-astra)' },
      },
      additionalProperties: false,
    },
  },
];

function normalizeOps(raw: unknown, defaultItem?: string): PatchOp[] {
  if (!Array.isArray(raw)) throw new Error('ops must be an array');
  return raw.map((op, i) => {
    if (typeof op !== 'object' || op === null) throw new Error(`op ${i + 1} is not an object`);
    const copy = { ...(op as Record<string, unknown>) };
    if (typeof copy.at === 'string') copy.at = parsePos(copy.at);
    if (!copy.op) throw new Error(`op ${i + 1} has no "op" field`);
    if (copy.op === 'add' && !copy.item && defaultItem) copy.item = defaultItem;
    return copy as PatchOp;
  });
}

function midiChunkLines(chunkText: string): string[] {
  return chunkText
    .split('\n')
    .filter((l) => /^[Ee][mM]?\s+/.test(l.trim()));
}

export interface DawToolContext {
  bridge: BridgeClient;
}

export async function callDawTool(
  ctx: DawToolContext,
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  switch (name) {
    case 'daw_status': {
      const alive = ctx.bridge.isAlive();
      const status = ctx.bridge.readStatus();
      return {
        mode: alive ? 'live' : 'file',
        bridgeDir: ctx.bridge.dir,
        alive,
        status,
      };
    }

    case 'daw_snapshot': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath : undefined;
      if (!projectPath && ctx.bridge.isAlive()) {
        const snap = await ctx.bridge.call<LiveSnapshot>('project.snapshot');
        const score = liveSnapshotToScore(snap);
        return {
          mode: 'live',
          projectName: snap.projectName,
          projectPath: snap.projectPath,
          threadId: snap.threadId,
          cursorSec: snap.cursorSec,
          timeSelection: snap.timeSelection,
          markers: snap.markers,
          amr: emitScore(score),
        };
      }
      if (!projectPath) {
        throw new Error(
          'REAPER live bridge is not running and no projectPath was provided. Run CoNote.lua in REAPER or pass projectPath.',
        );
      }
      const view = readProject(readFileSync(projectPath, 'utf8'));
      const reason = unsupportedReason(view);
      if (reason) throw new Error(reason);
      const score = projectScore(view);
      return {
        mode: 'file',
        projectPath: resolve(projectPath),
        amr: emitScore(score),
      };
    }

    case 'daw_edit': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath : undefined;
      const newTake = args.newTake !== false;
      const newTrackName = typeof args.newTrack === 'string' ? args.newTrack : undefined;
      const range = typeof args.range === 'string' ? args.range : undefined;

      // Live REAPER path
      if (!projectPath && ctx.bridge.isAlive()) {
        const snap = await ctx.bridge.call<LiveSnapshot>('project.snapshot');
        let score: Score = liveSnapshotToScore(snap);
        const before = score;
        const map = new TempoMap(score.tempo, score.ppq);
        let newItemId: string | undefined;
        let newTrackRangeSec: { startSec: number; endSec: number } | undefined;

        if (newTrackName) {
          if (!range) throw new Error('newTrack requires range, e.g. "9.1-17.1"');
          const [sText, eText] = range.split('-');
          const startTick = map.posToTicks(parsePos(sText));
          const endTick = map.posToTicks(parsePos(eText));
          if (endTick <= startTick) throw new Error(`empty range ${range}`);
          newTrackRangeSec = {
            startSec: map.ticksToSeconds(startTick),
            endSec: map.ticksToSeconds(endTick),
          };
          const empty = buildMidiChunk({ events: [], endTick: endTick - startTick });
          newItemId = '__new_track_item__';
          const item = itemFromMidiChunk(empty, { id: newItemId, name: newTrackName, startTick, lengthTick: endTick - startTick });
          score = {
            ...score,
            tracks: [...score.tracks, { index: score.tracks.length + 1, name: newTrackName, items: [item] }],
          };
        }

        const ops = normalizeOps(args.ops, newItemId);
        const result = applyPatch(score, ops);
        score = result.score;

        const applied: unknown[] = [];
        for (const track of score.tracks) {
          for (const item of track.items) {
            const was = before.tracks.find((t) => t.index === track.index)?.items.find((i) => i.id === item.id);
            const nextChunk = emitMidiChunk(itemToMidiChunk(item));
            if (was && emitMidiChunk(itemToMidiChunk(was)) === nextChunk) continue;
            const lines = midiChunkLines(nextChunk);
            if (item.id === newItemId && newTrackRangeSec) {
              const res = await ctx.bridge.call('project.apply_midi', {
                newTrack: true,
                trackName: newTrackName,
                takeName: typeof args.takeName === 'string' ? args.takeName : newTrackName,
                startSec: newTrackRangeSec.startSec,
                endSec: newTrackRangeSec.endSec,
                midiLines: lines,
                undoLabel: typeof args.undoLabel === 'string' ? args.undoLabel : `CoNote: add ${newTrackName}`,
              });
              applied.push(res);
            } else {
              const res = await ctx.bridge.call('project.apply_midi', {
                itemId: item.id,
                midiLines: lines,
                newTake,
                takeName: typeof args.takeName === 'string' ? args.takeName : 'CoNote Proposal',
                undoLabel: typeof args.undoLabel === 'string' ? args.undoLabel : 'CoNote: MIDI edit',
              });
              applied.push(res);
            }
          }
        }
        return {
          mode: 'live',
          changeCount: result.changes.length,
          summary: result.changes.map((c) => describeChange(c, score.ppq)),
          applied,
        };
      }

      // File mode path
      if (!projectPath) {
        throw new Error('REAPER live bridge is not running and no projectPath was provided.');
      }
      const view = readProject(readFileSync(projectPath, 'utf8'));
      const reason = unsupportedReason(view);
      if (reason) throw new Error(reason);
      const blocks = itemBlockIndex(view);
      let score = projectScore(view);
      const before = score;
      const map = new TempoMap(score.tempo, score.ppq);
      let newItemId: string | undefined;

      if (newTrackName) {
        if (!range) throw new Error('newTrack requires range, e.g. "9.1-17.1"');
        const [sText, eText] = range.split('-');
        const startTick = map.posToTicks(parsePos(sText));
        const endTick = map.posToTicks(parsePos(eText));
        if (endTick <= startTick) throw new Error(`empty range ${range}`);
        const startSec = map.ticksToSeconds(startTick);
        const endSec = map.ticksToSeconds(endTick);
        const empty = buildMidiChunk({ events: [], endTick: endTick - startTick });
        const trackBlock = addTrack(view.root, { name: newTrackName, jsfx: 'CoNote/conote_draft_synth.jsfx' });
        const itemBlock = addMidiItem(trackBlock, {
          positionSec: startSec,
          lengthSec: endSec - startSec,
          name: newTrackName,
          chunk: empty,
        });
        newItemId = `i-${view.tracks.length + 1}`;
        const item = itemFromMidiChunk(empty, { id: newItemId, startTick, lengthTick: endTick - startTick });
        score = {
          ...score,
          tracks: [...score.tracks, { index: score.tracks.length + 1, name: newTrackName, items: [item] }],
        };
        blocks.set(newItemId, {
          block: itemBlock,
          position: startSec,
          length: endSec - startSec,
          name: newTrackName,
          midiTakes: [empty],
          activeTake: 0,
        });
      }

      const ops = normalizeOps(args.ops, newItemId);
      const result = applyPatch(score, ops);
      score = result.score;

      let written = 0;
      for (const track of score.tracks) {
        for (const item of track.items) {
          const block = blocks.get(item.id);
          if (!block) continue;
          const was = before.tracks.find((t) => t.index === track.index)?.items.find((i) => i.id === item.id);
          if (was && emitMidiChunk(itemToMidiChunk(was)) === emitMidiChunk(itemToMidiChunk(item))) continue;
          writeItemMidi(block, itemToMidiChunk(item), { newTake: newTake && item.id !== newItemId });
          written++;
        }
      }

      const outPath =
        typeof args.outPath === 'string'
          ? resolve(args.outPath)
          : join(dirname(resolve(projectPath)), `${basename(projectPath, extname(projectPath))}.conote.rpp`);
      writeFileSync(outPath, serializeRpp(view.root));
      return {
        mode: 'file',
        outPath,
        itemsWritten: written,
        changeCount: result.changes.length,
        summary: result.changes.map((c) => describeChange(c, score.ppq)),
      };
    }

    case 'daw_arrange': {
      return await ctx.bridge.call('project.arrange', args);
    }

    case 'daw_fx': {
      return await ctx.bridge.call('project.fx', args);
    }

    case 'daw_render': {
      let targetPath = typeof args.projectPath === 'string' ? resolve(args.projectPath) : undefined;
      if (!targetPath) {
        const saved = await ctx.bridge.call<{ projectPath: string }>('project.save_copy');
        targetPath = resolve(saved.projectPath);
      }
      const view = readProject(readFileSync(targetPath, 'utf8'));
      const outDir = resolve(
        typeof args.outDir === 'string' ? args.outDir : join(dirname(targetPath), 'conote-render'),
      );
      const pattern = typeof args.pattern === 'string' ? args.pattern : 'mix';
      mkdirSync(outDir, { recursive: true });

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

      const tmpRpp = join(outDir, `${basename(targetPath, extname(targetPath))}.render.rpp`);
      writeFileSync(tmpRpp, serializeRpp(view.root));

      const res = renderProject(tmpRpp);
      if (!res.ok) {
        throw new Error(`REAPER render failed (exit ${res.status}): ${res.stderr}`);
      }
      const wav = listFiles(outDir).find((f) => basename(f) === `${pattern}.wav`);
      if (!wav) {
        throw new Error(`REAPER exited 0 but expected output ${pattern}.wav was not found in ${outDir}`);
      }
      const stats = measureAudio(wav);
      if (stats.isSilent && !args.allowSilent) {
        throw new Error(
          `Rendered audio is SILENT (max ${stats.maxVolumeDb} dB). Check that track instruments/JSFX are installed and unmuted.`,
        );
      }
      return {
        wavPath: wav,
        renderMs: Math.round(res.ms),
        stats,
      };
    }

    case 'daw_listen': {
      const prompt = typeof args.prompt === 'string' ? args.prompt : '';
      if (!prompt) throw new Error('prompt is required');

      const apiKey = process.env.CONOTE_API_KEY ?? process.env.OPENAI_API_KEY;
      if (!apiKey) {
        throw new Error(
          'daw_listen requires CONOTE_API_KEY (or OPENAI_API_KEY) for direct Responses API input_audio calls (pi-ai does not support audio content yet).',
        );
      }
      const baseUrl = (process.env.CONOTE_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
      const model = typeof args.model === 'string' ? args.model : (process.env.CONOTE_MODEL ?? 'gpt-6.3-astra');
      const lossless = Boolean(args.lossless);

      let sourceAudio = typeof args.audioPath === 'string' ? resolve(args.audioPath) : undefined;
      if (!sourceAudio) {
        const rendered = (await callDawTool(ctx, 'daw_render', {
          projectPath: args.projectPath,
          pattern: 'listen',
        })) as { wavPath: string };
        sourceAudio = rendered.wavPath;
      }

      const preStats = measureAudio(sourceAudio);
      if (preStats.isSilent) {
        throw new Error(`Refusing to send silent audio to ${model} (max ${preStats.maxVolumeDb} dB).`);
      }

      const ext = lossless ? 'wav' : 'mp3';
      const mime = lossless ? 'audio/wav' : 'audio/mpeg';
      const encodedPath = join(dirname(sourceAudio), `listen_encoded.${ext}`);
      encodeForListen(sourceAudio, encodedPath, {
        lossless,
        startSec: typeof args.startSec === 'number' ? args.startSec : undefined,
        durationSec: typeof args.durationSec === 'number' ? args.durationSec : undefined,
      });

      const b64 = readFileSync(encodedPath).toString('base64');
      const body = {
        model,
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', audio_url: `data:${mime};base64,${b64}` },
              { type: 'input_text', text: prompt },
            ],
          },
        ],
      };

      const resp = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`Responses API HTTP ${resp.status}: ${text.slice(0, 400)}`);
      }
      const json = JSON.parse(text) as { output_text?: string; output?: unknown };
      return {
        model,
        audioStats: preStats,
        analysis: json.output_text ?? JSON.stringify(json.output ?? json),
      };
    }

    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
