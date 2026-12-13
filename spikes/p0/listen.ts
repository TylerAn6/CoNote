// P0 spike 1: can the model actually hear a render?
//
// The whole "listen" channel depends on this: render a section, upload it, and
// ask the model what it hears. Until pi-ai grows an audio content type, this call
// happens inside the tool, not in the main agent loop.
//
// Shapes below follow the audio-understanding guide (Responses API):
//   {"type":"input_audio","file_id":"file-abc123"}
//   {"type":"input_audio","audio_url":"data:audio/mpeg;base64,..."}
//   {"type":"input_audio","audio_url":"data:audio/pcm;base64,...","format":{"type":"audio/pcm","sample_rate":16000}}
// `file_id` / `audio_url` sit NEXT TO `type`, not inside a nested object.
//
// Supported formats are wav, mp3, m4a, webm, ogg and pcm - FLAC is not one of
// them, which is why the default here is mp3 rather than the lossless FLAC the
// architecture doc originally assumed.
//
// This is the one P0 question that cannot be answered offline - it needs an API
// key. It is written to fail loudly and usefully rather than pretend.
//
//   CONOTE_API_KEY=... node spikes/p0/listen.ts [--seconds 8] [--model <id>] [--inline] [--lossless]
//
// --inline sends base64 audio instead of a file_id, to compare the two paths.
// --lossless sends WAV instead of mp3.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { popSong, writeRpp } from './lib/rpp.ts';
import { audioDuration, fmtMs, renderProject } from './lib/reaper.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'out', 'listen');
mkdirSync(outDir, { recursive: true });

const apiKey = process.env.CONOTE_API_KEY ?? process.env.OPENAI_API_KEY;
const baseUrl = process.env.CONOTE_BASE_URL ?? 'https://api.openai.com/v1';
const model = process.env.CONOTE_MODEL ?? arg('model', 'gpt-6.3-astra');
const seconds = Number(arg('seconds', '8'));
const inline = process.argv.includes('--inline');
const lossless = process.argv.includes('--lossless');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

if (!apiKey) {
  console.error('No API key. Set CONOTE_API_KEY (or OPENAI_API_KEY) and re-run.');
  console.error('This spike cannot be faked: the point is whether the model hears the render.');
  process.exit(2);
}

// ---- 1. render a short section ---------------------------------------------

const bars = Math.max(1, Math.ceil(seconds / 2)); // 2s per bar at 120 bpm
const rpp = join(outDir, 'section.rpp');
writeFileSync(rpp, writeRpp({ bpm: 120, bars, tracks: popSong(bars), render: { dir: outDir, pattern: 'section' } }));
const rendered = renderProject(rpp);
if (!rendered.ok) {
  console.error('render failed:', rendered.stderr);
  process.exit(1);
}
const wav = join(outDir, 'section.wav');
console.log(`rendered   ${fmtMs(rendered.ms)}  ${audioDuration(wav).toFixed(1)}s`);

// ---- 2. encode to a format the API accepts ---------------------------------

const mime = lossless ? 'audio/wav' : 'audio/mpeg';
const audioPath = join(outDir, lossless ? 'section.wav' : 'section.mp3');
if (!lossless) {
  const conv = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', wav, '-ac', '1', '-b:a', '96k', audioPath], {
    encoding: 'utf8',
  });
  if (conv.status !== 0) {
    console.error('ffmpeg failed:', conv.stderr);
    process.exit(1);
  }
}
const bytes = readFileSync(audioPath);
console.log(`encoded    ${mime}  ${(bytes.length / 1024).toFixed(0)} KiB`);

// ---- 3. upload, then ask ---------------------------------------------------

const started = performance.now();

async function upload(): Promise<string> {
  const form = new FormData();
  form.append('purpose', 'user_data');
  form.append('file', new Blob([bytes], { type: mime }), audioPath.split('/').pop()!);
  const res = await fetch(`${baseUrl}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const body = (await res.json()) as { id?: string; error?: unknown };
  if (!res.ok || !body.id) throw new Error(`files upload failed (${res.status}): ${JSON.stringify(body)}`);
  return body.id;
}

const audioPart = inline
  ? { type: 'input_audio', audio_url: `data:${mime};base64,${bytes.toString('base64')}` }
  : { type: 'input_audio', file_id: await upload() };

const response = await fetch(`${baseUrl}/responses`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model,
    input: [
      {
        role: 'user',
        content: [
          audioPart,
          {
            type: 'input_text',
            text: 'You are listening to a short draft render. Describe the instrumentation, the harmony, and anything that sounds wrong or unfinished. Be specific about bar numbers where you can.',
          },
        ],
      },
    ],
  }),
});

const body = (await response.json()) as Record<string, unknown>;
const elapsed = performance.now() - started;

if (!response.ok) {
  console.error(`responses call failed (${response.status})`);
  console.error(JSON.stringify(body, null, 2).slice(0, 2000));
  process.exit(1);
}

const text =
  (body.output_text as string | undefined) ??
  (body.output as Array<{ content?: Array<{ text?: string }> }> | undefined)
    ?.flatMap((o) => o.content ?? [])
    .map((c) => c.text ?? '')
    .join('') ??
  '';

console.log(`\nmodel      ${model} (${inline ? 'inline base64' : 'file_id'}, ${mime})`);
console.log(`round-trip ${fmtMs(elapsed)}`);
console.log(`usage      ${JSON.stringify(body.usage ?? {})}`);
console.log('\n--- what the model heard ---\n');
console.log(text.trim() || '(empty response)');
