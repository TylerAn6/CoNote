// Audio health check and encoding helpers for render / listen.
//
// P0 finding: REAPER exits 0 and writes a silent WAV when a plugin is missing.
// Every render or listen call MUST run `measureAudio` and reject silent output
// so we never send silence to the model.

import { spawnSync } from 'node:child_process';

export interface AudioStats {
  durationSec: number;
  meanVolumeDb: number;
  maxVolumeDb: number;
  isSilent: boolean;
}

/**
 * Measure duration, mean volume, and peak volume using ffmpeg's volumedetect.
 * Throws if ffmpeg fails or cannot parse the file.
 */
export function measureAudio(audioPath: string, silenceThresholdDb = -75): AudioStats {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', audioPath, '-af', 'volumedetect', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg volumedetect failed (${res.status}): ${res.stderr.slice(-400)}`);
  }
  const stderr = res.stderr;
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0;

  const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const meanVolumeDb = meanMatch ? Number(meanMatch[1]) : -Infinity;
  const maxVolumeDb = maxMatch ? Number(maxMatch[1]) : -Infinity;

  return {
    durationSec,
    meanVolumeDb,
    maxVolumeDb,
    isSilent: maxVolumeDb <= silenceThresholdDb,
  };
}

/**
 * Encode a rendered WAV into an Astra-compatible audio file (mono MP3 96k by
 * default, or mono 24kHz WAV when lossless=true). FLAC is NOT supported by the
 * OpenAI Responses API input_audio endpoint.
 */
export function encodeForListen(
  inputPath: string,
  outputPath: string,
  opts: { lossless?: boolean; startSec?: number; durationSec?: number } = {},
): void {
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (opts.startSec !== undefined && opts.startSec > 0) {
    args.push('-ss', String(opts.startSec));
  }
  args.push('-i', inputPath);
  if (opts.durationSec !== undefined && opts.durationSec > 0) {
    args.push('-t', String(opts.durationSec));
  }
  args.push('-ac', '1');
  if (opts.lossless) {
    args.push('-ar', '24000', '-c:a', 'pcm_s16le', outputPath);
  } else {
    args.push('-ar', '24000', '-b:a', '96k', '-c:a', 'libmp3lame', outputPath);
  }
  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`ffmpeg encode failed (${res.status}): ${res.stderr}`);
  }
}
