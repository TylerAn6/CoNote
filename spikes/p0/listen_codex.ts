// P0.5 spike: GPT-6.3 Astra native audio probe via Codex OAuth (`openai-codex-responses`).
//
// Designed for community contributors who hold a ChatGPT / Codex subscription.
// Reuses iKi's existing Codex OAuth credential store (~/.iki/agent/auth.json)
// or explicit env tokens (CONOTE_CODEX_TOKEN / CODEX_ACCESS_TOKEN) with zero
// extra npm dependencies (Node >=24 built-ins only).
//
// Verified protocol facts from @earendil-works/pi-ai (openai-codex-responses.js):
//   - Endpoint:  https://chatgpt.com/backend-api/codex/responses
//   - Auth:      Authorization: Bearer <oauth_jwt> + chatgpt-account-id (from JWT)
//   - Files API: NOT available on chatgpt.com/backend-api -> MUST inline audio_url
//   - Transport: WebSocket sends uncompressed JSON frames and hits close code 1009
//                on base64 audio; SSE supports Content-Encoding: zstd (level 3)
//   - Body:      Requires store: false, stream: true
//   - Formats:   wav / mp3 / m4a / webm / ogg / pcm (NO FLAC)
//
// Usage:
//   npm run p0:listen:codex -- --dry-run
//   npm run p0:listen:codex -- --model gpt-6.3-astra --transport sse
//   npm run p0:listen:codex -- --audio path/to/clip.mp3 --transport sse
//
// Exit codes:
//   0  success (or --dry-run inspection completed)
//   1  invalid arguments, audio safety check failure, or upstream API error
//   2  missing / expired Codex OAuth credentials (NEVER fakes results)

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { encodeForListen, measureAudio } from '../../packages/bridge/src/audio.ts';
import { fmtMs, renderProject } from './lib/reaper.ts';
import { popSong, writeRpp } from './lib/rpp.ts';

const DEFAULT_BASE_URL = 'https://chatgpt.com/backend-api';
const DEFAULT_MODEL = 'gpt-6.3-astra';
const DEFAULT_PROMPT =
  'You are listening to a short draft render. Describe the instrumentation, the harmony, the rhythm/groove, and anything that sounds wrong or unfinished. Be specific about bar numbers where you can.';
const JWT_CLAIM_PATH = 'https://api.openai.com/auth';
const ZSTD_LEVEL = 3;
const MAX_INLINE_BYTES = 50 * 1024 * 1024;
const MAX_DECODED_BYTES = 64 * 1024 * 1024;
const RECOMMENDED_MAX_SEC = 30;
const HARD_MAX_SEC = 20 * 60;

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.pcm': 'audio/pcm',
};

type TransportMode = 'sse' | 'auto';

interface CliOptions {
  model: string;
  audioPath?: string;
  seconds: number;
  secondsExplicit: boolean;
  transport: TransportMode;
  dryRun: boolean;
  lossless: boolean;
  baseUrl: string;
  prompt: string;
  help: boolean;
}

interface ResolvedCodexAuth {
  token: string;
  accountId: string;
  source: string;
  expiresAt?: number;
}

function printHelp(): void {
  console.log(`Usage: node spikes/p0/listen_codex.ts [options]

Options:
  --model <id>             Model ID (default: CONOTE_CODEX_MODEL or "${DEFAULT_MODEL}")
  --audio <path>           Existing audio file (wav/mp3/m4a/webm/ogg/pcm; FLAC rejected)
  --seconds <n>            Duration in seconds for draft render or slicing (default: 8)
  --transport <sse|auto>   Codex transport mode (default: sse; audio auto-selects SSE+zstd)
  --lossless               Encode rendered/sliced audio as mono 24kHz WAV instead of MP3 96k
  --prompt <text>          Custom listening prompt
  --base-url <url>         Override Codex backend base URL (default: ${DEFAULT_BASE_URL})
  --dry-run                Validate audio & print redacted request payload without network
  -h, --help               Show this help

Credentials (checked in order):
  1. CONOTE_CODEX_TOKEN
  2. CODEX_ACCESS_TOKEN
  3. ~/.iki/agent/auth.json  ("openai-codex".access, created by \`iki login openai-codex\`)`);
}

function parseArgs(argv: string[]): CliOptions {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    if (idx < 0) return undefined;
    const next = argv[idx + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return next;
  };

  const help = argv.includes('--help') || argv.includes('-h');
  const transportRaw = (getVal('--transport') ?? 'sse').toLowerCase();
  if (transportRaw !== 'sse' && transportRaw !== 'auto') {
    throw new Error(`Invalid --transport "${transportRaw}". Expected "sse" or "auto".`);
  }

  const secondsRaw = getVal('--seconds');
  const seconds = secondsRaw !== undefined ? Number(secondsRaw) : 8;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Invalid --seconds "${secondsRaw}". Expected a positive number.`);
  }

  return {
    model: getVal('--model') ?? process.env.CONOTE_CODEX_MODEL ?? DEFAULT_MODEL,
    audioPath: getVal('--audio'),
    seconds,
    secondsExplicit: secondsRaw !== undefined,
    transport: transportRaw,
    dryRun: argv.includes('--dry-run'),
    lossless: argv.includes('--lossless'),
    baseUrl: getVal('--base-url') ?? process.env.CONOTE_CODEX_BASE_URL ?? DEFAULT_BASE_URL,
    prompt: getVal('--prompt') ?? DEFAULT_PROMPT,
    help,
  };
}

function resolveCodexUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  if (normalized.endsWith('/codex/responses')) return normalized;
  if (normalized.endsWith('/codex')) return `${normalized}/responses`;
  return `${normalized}/codex/responses`;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractAccountId(token: string): string | null {
  const payload = decodeJwtPayload(token);
  const authClaim = payload?.[JWT_CLAIM_PATH] as { chatgpt_account_id?: unknown } | undefined;
  return typeof authClaim?.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id.length > 0
    ? authClaim.chatgpt_account_id
    : null;
}

function resolveAuthFilePath(): string {
  const ikiHome = process.env.IKI_HOME?.trim() || join(homedir(), '.iki');
  return join(ikiHome, 'agent', 'auth.json');
}

function resolveCodexAuth(): { auth?: ResolvedCodexAuth; reason?: string } {
  const envToken = process.env.CONOTE_CODEX_TOKEN?.trim() || process.env.CODEX_ACCESS_TOKEN?.trim();
  const envSource = process.env.CONOTE_CODEX_TOKEN?.trim()
    ? 'env:CONOTE_CODEX_TOKEN'
    : process.env.CODEX_ACCESS_TOKEN?.trim()
      ? 'env:CODEX_ACCESS_TOKEN'
      : null;

  if (envToken && envSource) {
    const accountId = extractAccountId(envToken);
    if (!accountId) {
      return {
        reason: `${envSource} is set, but failed to extract chatgpt_account_id from JWT claim "${JWT_CLAIM_PATH}". Make sure it is a valid ChatGPT/Codex OAuth access token (not an sk-... API key).`,
      };
    }
    return { auth: { token: envToken, accountId, source: envSource } };
  }

  const authFile = resolveAuthFilePath();
  if (!existsSync(authFile)) {
    return { reason: `No Codex token in env and auth store not found at ${authFile}.` };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(authFile, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    return { reason: `Failed to parse ${authFile}: ${err instanceof Error ? err.message : String(err)}` };
  }

  const entry = parsed['openai-codex'] as
    | { type?: unknown; access?: unknown; expires?: unknown }
    | undefined;
  if (!entry || entry.type !== 'oauth' || typeof entry.access !== 'string' || !entry.access.trim()) {
    return { reason: `No "openai-codex" OAuth entry found in ${authFile}.` };
  }

  const expiresAt = typeof entry.expires === 'number' ? entry.expires : undefined;
  if (expiresAt !== undefined && expiresAt <= Date.now()) {
    return {
      reason: `Stored "openai-codex" OAuth token in ${authFile} expired at ${new Date(expiresAt).toISOString()}. Refresh it via iKi (\`iki login openai-codex\`).`,
    };
  }

  const accountId = extractAccountId(entry.access.trim());
  if (!accountId) {
    return {
      reason: `Stored "openai-codex" access token in ${authFile} does not contain a valid chatgpt_account_id claim.`,
    };
  }

  return {
    auth: {
      token: entry.access.trim(),
      accountId,
      source: authFile,
      expiresAt,
    },
  };
}

/** Generate a tiny deterministic 2-second C-major chord WAV in pure Node (dry-run fallback when REAPER is absent). */
function writeSyntheticChordWav(targetPath: string, durationSec: number): void {
  const sampleRate = 24_000;
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  const freqs = [261.63, 329.63, 392.0]; // C4 - E4 - G4
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const env = Math.min(1, t / 0.02) * Math.min(1, (durationSec - t) / 0.05);
    let sample = 0;
    for (const f of freqs) sample += Math.sin(2 * Math.PI * f * t);
    const val = Math.max(-1, Math.min(1, (sample / freqs.length) * 0.35 * env));
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }
  writeFileSync(targetPath, buf);
}

function prepareAudio(opts: CliOptions, outDir: string): {
  filePath: string;
  mime: string;
  bytes: Buffer;
  durationSec: number;
  maxVolumeDb: number;
  meanVolumeDb: number;
  origin: string;
} {
  let sourceWavOrAudio: string;
  let origin: string;

  if (opts.audioPath) {
    const resolved = resolve(opts.audioPath);
    if (!existsSync(resolved)) {
      throw new Error(`Audio file not found: ${resolved}`);
    }
    const ext = extname(resolved).toLowerCase();
    if (ext === '.flac') {
      throw new Error(
        'FLAC is NOT supported by OpenAI Responses API input_audio (whitelist: wav, mp3, m4a, webm, ogg, pcm). Convert to mono MP3 96k or WAV first.',
      );
    }
    if (!(ext in EXT_TO_MIME)) {
      throw new Error(
        `Unsupported audio extension "${ext || '(none)'}". Allowed whitelist: ${Object.keys(EXT_TO_MIME).join(', ')}`,
      );
    }
    sourceWavOrAudio = resolved;
    origin = `file:${resolved}`;
  } else {
    const bars = Math.max(1, Math.ceil(opts.seconds / 2)); // 2s per bar at 120 bpm
    const rpp = join(outDir, 'section.rpp');
    writeFileSync(
      rpp,
      writeRpp({ bpm: 120, bars, tracks: popSong(bars), render: { dir: outDir, pattern: 'section' } }),
    );
    try {
      const rendered = renderProject(rpp);
      if (!rendered.ok) {
        throw new Error(`REAPER render failed (exit ${rendered.status}): ${rendered.stderr}`);
      }
      sourceWavOrAudio = join(outDir, 'section.wav');
      origin = `reaper-render (${fmtMs(rendered.ms)}, ${bars} bars)`;
    } catch (err) {
      if (!opts.dryRun) throw err;
      sourceWavOrAudio = join(outDir, 'dry_run_fixture.wav');
      const synthSec = Math.min(opts.seconds, 4);
      writeSyntheticChordWav(sourceWavOrAudio, synthSec);
      origin = `synthetic-dry-run-wav (${synthSec}s C-major chord; REAPER unavailable)`;
    }
  }

  const srcExt = extname(sourceWavOrAudio).toLowerCase();
  const isRawPcm = srcExt === '.pcm';

  // Mandatory RMS/peak silence check before sending anything to the model.
  const preStats = isRawPcm
    ? { durationSec: opts.seconds, meanVolumeDb: -18, maxVolumeDb: -6, isSilent: false }
    : measureAudio(sourceWavOrAudio);

  if (preStats.isSilent) {
    throw new Error(
      `Refusing to send SILENT audio (max ${preStats.maxVolumeDb} dB, threshold -75 dB). Check track instruments / JSFX installation.`,
    );
  }

  let finalPath: string;
  let mime: string;

  if (opts.audioPath && !opts.lossless && !opts.secondsExplicit) {
    finalPath = sourceWavOrAudio;
    mime = EXT_TO_MIME[srcExt];
  } else if (isRawPcm) {
    finalPath = sourceWavOrAudio;
    mime = 'audio/pcm';
  } else {
    const ext = opts.lossless ? 'wav' : 'mp3';
    mime = opts.lossless ? 'audio/wav' : 'audio/mpeg';
    finalPath = join(outDir, `codex_probe.${ext}`);
    encodeForListen(sourceWavOrAudio, finalPath, {
      lossless: opts.lossless,
      durationSec: opts.secondsExplicit ? opts.seconds : undefined,
    });
  }

  const finalStats = isRawPcm ? preStats : measureAudio(finalPath);
  if (finalStats.isSilent) {
    throw new Error(`Encoded audio is SILENT (max ${finalStats.maxVolumeDb} dB). Aborting.`);
  }
  if (finalStats.durationSec > HARD_MAX_SEC) {
    throw new Error(
      `Audio duration ${finalStats.durationSec.toFixed(1)}s exceeds hard 20-minute cap (${HARD_MAX_SEC}s). Slice with --seconds <= 30.`,
    );
  }
  if (finalStats.durationSec > RECOMMENDED_MAX_SEC) {
    console.warn(
      `[warn] Audio is ${finalStats.durationSec.toFixed(1)}s (recommended <= ${RECOMMENDED_MAX_SEC}s to control token usage & latency).`,
    );
  }

  const bytes = readFileSync(finalPath);
  if (bytes.length > MAX_INLINE_BYTES) {
    throw new Error(`Encoded audio ${(bytes.length / 1024 / 1024).toFixed(1)} MiB exceeds 50 MiB inline cap.`);
  }
  // Rough upper-bound decoded PCM estimate (48kHz stereo 16-bit = 192 KB/s)
  const estDecodedBytes = Math.ceil(finalStats.durationSec * 48_000 * 2 * 2);
  if (estDecodedBytes > MAX_DECODED_BYTES) {
    throw new Error(
      `Estimated decoded audio size (${(estDecodedBytes / 1024 / 1024).toFixed(1)} MiB) exceeds 64 MiB request cap.`,
    );
  }

  return {
    filePath: finalPath,
    mime,
    bytes,
    durationSec: finalStats.durationSec,
    maxVolumeDb: finalStats.maxVolumeDb,
    meanVolumeDb: finalStats.meanVolumeDb,
    origin,
  };
}

function buildAudioInputPart(mime: string, b64: string): Record<string, unknown> {
  if (mime === 'audio/pcm') {
    return {
      type: 'input_audio',
      audio_url: `data:audio/pcm;base64,${b64}`,
      format: { type: 'audio/pcm', sample_rate: 16000 },
    };
  }
  return {
    type: 'input_audio',
    audio_url: `data:${mime};base64,${b64}`,
  };
}

function compressZstd(bodyJson: string): Uint8Array | null {
  if (typeof zlib.zstdCompressSync !== 'function') return null;
  try {
    const compressed = zlib.zstdCompressSync(bodyJson, {
      params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
    });
    return new Uint8Array(compressed);
  } catch {
    return null;
  }
}

function redactPreviewBody(body: Record<string, unknown>): Record<string, unknown> {
  const clone = structuredClone(body) as {
    input?: Array<{ content?: Array<{ type?: string; audio_url?: string }> }>;
  };
  for (const item of clone.input ?? []) {
    for (const part of item.content ?? []) {
      if (part.type === 'input_audio' && typeof part.audio_url === 'string') {
        const comma = part.audio_url.indexOf(',');
        const prefix = comma > 0 ? part.audio_url.slice(0, comma + 1) : '';
        const b64Len = comma > 0 ? part.audio_url.length - comma - 1 : part.audio_url.length;
        part.audio_url = `${prefix}<base64:${b64Len} chars>`;
      }
    }
  }
  return clone as Record<string, unknown>;
}

async function consumeCodexSse(response: Response, startedAt: number): Promise<{
  text: string;
  usage: unknown;
  ttftMs: number | null;
  responseId: string | null;
}> {
  if (!response.body) throw new Error('Codex SSE response had no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let usage: unknown = null;
  let ttftMs: number | null = null;
  let responseId: string | null = null;

  const handleData = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[DONE]') return;
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    const type = typeof evt.type === 'string' ? evt.type : '';
    if (type === 'error') {
      const errObj = evt.error as { message?: string; code?: string } | undefined;
      throw new Error(`Codex stream error: ${errObj?.message ?? errObj?.code ?? JSON.stringify(evt)}`);
    }
    if (type === 'response.failed') {
      const resp = evt.response as { error?: { message?: string; code?: string } } | undefined;
      throw new Error(`Codex response failed: ${resp?.error?.message ?? resp?.error?.code ?? 'unknown'}`);
    }
    if (type === 'response.output_text.delta' && typeof evt.delta === 'string') {
      if (ttftMs === null) ttftMs = performance.now() - startedAt;
      text += evt.delta;
    }
    if (type === 'response.completed' || type === 'response.done' || type === 'response.incomplete') {
      const resp = evt.response as
        | { id?: string; usage?: unknown; output_text?: string; output?: Array<{ content?: Array<{ text?: string }> }> }
        | undefined;
      if (resp?.id) responseId = resp.id;
      if (resp?.usage) usage = resp.usage;
      if (!text && typeof resp?.output_text === 'string') text = resp.output_text;
      if (!text && Array.isArray(resp?.output)) {
        text = resp.output
          .flatMap((o) => o.content ?? [])
          .map((c) => c.text ?? '')
          .join('');
      }
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const dataLines = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart());
        if (dataLines.length > 0) handleData(dataLines.join('\n'));
      }
    }
    if (buffer.trim()) {
      const dataLines = buffer
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart());
      if (dataLines.length > 0) handleData(dataLines.join('\n'));
    }
  } finally {
    reader.releaseLock();
  }

  return { text, usage, ttftMs, responseId };
}

async function main(): Promise<void> {
  let opts: CliOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    console.error('Run with --help for usage.');
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const authCheck = resolveCodexAuth();
  if (!opts.dryRun && !authCheck.auth) {
    console.error('Codex OAuth credentials unavailable.');
    console.error(`Reason: ${authCheck.reason}`);
    console.error('');
    console.error('How to run this live probe with a ChatGPT / Codex subscription:');
    console.error('  Option 1 (recommended): run `iki login openai-codex` so ~/.iki/agent/auth.json is populated');
    console.error('  Option 2: export CONOTE_CODEX_TOKEN="<oauth_access_jwt>" (or CODEX_ACCESS_TOKEN)');
    console.error('  Offline check (no credentials needed): npm run p0:listen:codex -- --dry-run');
    console.error('');
    console.error('This probe never fakes model results. Exiting cleanly with code 2.');
    process.exit(2);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const outDir = join(here, 'out', 'listen_codex');
  mkdirSync(outDir, { recursive: true });

  const audio = prepareAudio(opts, outDir);
  const b64 = audio.bytes.toString('base64');
  const sessionId = `conote-probe-${randomUUID()}`;
  const endpoint = resolveCodexUrl(opts.baseUrl);

  const effectiveTransport: 'sse' = 'sse';
  const transportNote =
    opts.transport === 'auto'
      ? 'auto -> forced sse (audio present: avoids Codex WebSocket close code 1009 & enables zstd)'
      : 'sse (explicit; zstd enabled)';

  const payload: Record<string, unknown> = {
    model: opts.model,
    store: false,
    stream: true,
    input: [
      {
        role: 'user',
        content: [
          buildAudioInputPart(audio.mime, b64),
          { type: 'input_text', text: opts.prompt },
        ],
      },
    ],
    text: { verbosity: 'low' },
    include: ['reasoning.encrypted_content'],
    prompt_cache_key: sessionId,
    tool_choice: 'auto',
    parallel_tool_calls: true,
  };

  const bodyJson = JSON.stringify(payload);
  const compressed = compressZstd(bodyJson);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${authCheck.auth ? authCheck.auth.token : '<REDACTED_OAUTH_TOKEN>'}`,
    'chatgpt-account-id': authCheck.auth ? authCheck.auth.accountId : '<REDACTED_ACCOUNT_ID>',
    'OpenAI-Beta': 'responses=experimental',
    originator: 'conote',
    accept: 'text/event-stream',
    'content-type': 'application/json',
    'session-id': sessionId,
    'x-client-request-id': sessionId,
    ...(compressed ? { 'content-encoding': 'zstd' } : {}),
  };

  const rawBytes = Buffer.byteLength(bodyJson, 'utf8');
  const wireBytes = compressed ? compressed.byteLength : rawBytes;

  console.log(`endpoint   ${endpoint}`);
  console.log(`model      ${opts.model}`);
  console.log(`transport  ${transportNote}`);
  console.log(
    `audio      ${audio.origin} -> ${audio.mime} (${audio.durationSec.toFixed(1)}s, ${(audio.bytes.length / 1024).toFixed(1)} KiB, peak ${audio.maxVolumeDb.toFixed(1)} dB, mean ${audio.meanVolumeDb.toFixed(1)} dB)`,
  );
  console.log(
    `payload    json ${(rawBytes / 1024).toFixed(1)} KiB -> ${compressed ? `zstd(L${ZSTD_LEVEL}) ${(wireBytes / 1024).toFixed(1)} KiB (${((wireBytes / rawBytes) * 100).toFixed(1)}%)` : 'uncompressed'}`,
  );

  if (opts.dryRun) {
    const redactedHeaders = {
      ...headers,
      Authorization: 'Bearer <REDACTED>',
      'chatgpt-account-id': '<REDACTED>',
    };
    console.log(
      `auth       ${authCheck.auth ? `ready (${authCheck.auth.source})` : `absent (${authCheck.reason})`}`,
    );
    console.log('\n--- dry-run headers (redacted) ---');
    console.log(JSON.stringify(redactedHeaders, null, 2));
    console.log('\n--- dry-run payload (base64 truncated) ---');
    console.log(JSON.stringify(redactPreviewBody(payload), null, 2));
    console.log(`\n[dry-run] No network call made (effective transport: ${effectiveTransport}).`);
    process.exit(0);
  }

  console.log(`auth       ${authCheck.auth!.source}`);
  const started = performance.now();
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: compressed ?? bodyJson,
  });

  if (!resp.ok) {
    const errText = await resp.text();
    console.error(`\nCodex responses call failed (HTTP ${resp.status})`);
    console.error(errText.slice(0, 2000));
    process.exit(1);
  }

  const result = await consumeCodexSse(resp, started);
  const elapsed = performance.now() - started;

  console.log(`response   id=${result.responseId ?? '(none)'}  ttft=${result.ttftMs !== null ? fmtMs(result.ttftMs) : 'n/a'}  total=${fmtMs(elapsed)}`);
  console.log(`usage      ${JSON.stringify(result.usage ?? {})}`);
  console.log('\n--- what the model heard ---\n');
  console.log(result.text.trim() || '(empty response)');
}

main().catch((err) => {
  console.error(`Fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
