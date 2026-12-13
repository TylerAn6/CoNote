// Helpers for driving REAPER headlessly from a spike.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function findReaper(): string {
  const candidates = [
    process.env.REAPER_BIN,
    '/Applications/REAPER.app/Contents/MacOS/REAPER',
    join(process.env.HOME ?? '', 'Applications/REAPER.app/Contents/MacOS/REAPER'),
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('REAPER not found. Set REAPER_BIN=/path/to/REAPER');
}

export interface RenderResult {
  ok: boolean;
  ms: number;
  status: number | null;
  stderr: string;
}

/** Render a project to disk and wait for REAPER to exit. */
export function renderProject(rppPath: string, opts: { newinst?: boolean; timeoutMs?: number } = {}): RenderResult {
  const bin = findReaper();
  const args = ['-nosplash'];
  if (opts.newinst !== false) args.push('-newinst');
  args.push('-renderproject', rppPath);

  const started = performance.now();
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 600_000,
    env: { ...process.env, REAPER_NO_NETWORK: '1' },
  });
  const ms = performance.now() - started;
  return { ok: res.status === 0, ms, status: res.status, stderr: (res.stderr ?? '').trim() };
}

/** Same as renderProject, but does not block - used to run instances in parallel. */
export function renderProjectAsync(rppPath: string, opts: { newinst?: boolean; timeoutMs?: number } = {}): Promise<RenderResult> {
  const bin = findReaper();
  const args = ['-nosplash'];
  if (opts.newinst !== false) args.push('-newinst');
  args.push('-renderproject', rppPath);

  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: { ...process.env, REAPER_NO_NETWORK: '1' } });
    let stderr = '';
    child.stderr?.on('data', (d) => (stderr += String(d)));
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 600_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ ok: status === 0, ms: performance.now() - started, status, stderr: stderr.trim() });
    });
  });
}

/** Files under a directory, recursively. */export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(p));
    else if (statSync(p).isFile()) out.push(p);
  }
  return out;
}

/** Duration of an audio file in seconds, via ffprobe. */
export function audioDuration(file: string): number {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    { encoding: 'utf8' },
  );
  return Number(res.stdout.trim());
}

/** SHA-256 of the decoded PCM, so WAV header differences do not mask equality. */
export function pcmHash(file: string): string {
  const res = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-acodec', 'pcm_s16le', '-'], {
    maxBuffer: 1 << 30,
  });
  if (res.status !== 0) throw new Error(`ffmpeg failed on ${file}`);
  return createHash('sha256').update(res.stdout).digest('hex');
}

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}
