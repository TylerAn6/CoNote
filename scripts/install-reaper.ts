// Install CoNote's REAPER-side assets into the user's REAPER resource folder.
//
// Symlinks rather than copies, so editing the files in this repo takes effect in
// REAPER immediately - no reinstall step while developing.
//
//   node scripts/install-reaper.ts [--copy]

import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync, cpSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const copy = process.argv.includes('--copy');

function reaperResourceDir(): string {
  if (process.env.REAPER_RESOURCE_PATH) return process.env.REAPER_RESOURCE_PATH;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'REAPER');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'REAPER');
  return join(homedir(), '.config', 'REAPER');
}

const target = reaperResourceDir();
if (!existsSync(target)) {
  console.error(`REAPER resource folder not found: ${target}`);
  console.error('Set REAPER_RESOURCE_PATH if REAPER lives somewhere unusual.');
  process.exit(1);
}

const assets: Array<{ from: string; to: string }> = [
  { from: join(repo, 'reaper', 'Effects', 'CoNote'), to: join(target, 'Effects', 'CoNote') },
  { from: join(repo, 'reaper', 'Scripts', 'CoNote'), to: join(target, 'Scripts', 'CoNote') },
];

for (const { from, to } of assets) {
  if (!existsSync(from)) {
    console.log(`skip  ${from} (not in repo yet)`);
    continue;
  }
  mkdirSync(dirname(to), { recursive: true });
  if (existsSync(to) || isSymlink(to)) {
    if (isSymlink(to) && readlinkSync(to) === from) {
      console.log(`ok    ${to} -> ${from}`);
      continue;
    }
    if (isSymlink(to) || copy) rmSync(to, { recursive: true, force: true });
    else {
      console.error(`refuse: ${to} exists and is not a CoNote symlink. Move it away first.`);
      process.exit(1);
    }
  }
  if (copy) {
    cpSync(from, to, { recursive: true });
    console.log(`copy  ${to}`);
  } else {
    symlinkSync(from, to, 'dir');
    console.log(`link  ${to} -> ${from}`);
  }
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
