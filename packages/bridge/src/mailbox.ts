// Atomic file-mailbox transport for the live REAPER bridge.
//
// Layout under `dir` (default: ~/.conote/bridge):
//   status.json         written periodically by CoNote_Bridge.lua
//   inbox/<id>.json     written atomically by Node, consumed by Lua
//   outbox/<id>.json    written atomically by Lua, consumed by Node

import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { BridgeMethod, BridgeRequest, BridgeResponse, BridgeStatus } from './protocol.ts';

export class BridgeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

export function defaultBridgeDir(): string {
  return process.env.CONOTE_BRIDGE_DIR || join(homedir(), '.conote', 'bridge');
}

export interface BridgeClientOptions {
  dir?: string;
  pollMs?: number;
  defaultTimeoutMs?: number;
}

export class BridgeClient {
  readonly dir: string;
  readonly inboxDir: string;
  readonly outboxDir: string;
  readonly statusPath: string;
  private readonly pollMs: number;
  private readonly defaultTimeoutMs: number;

  constructor(opts: BridgeClientOptions = {}) {
    this.dir = opts.dir ?? defaultBridgeDir();
    this.inboxDir = join(this.dir, 'inbox');
    this.outboxDir = join(this.dir, 'outbox');
    this.statusPath = join(this.dir, 'status.json');
    this.pollMs = opts.pollMs ?? 25;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 10_000;
  }

  ensureDirs(): void {
    mkdirSync(this.inboxDir, { recursive: true });
    mkdirSync(this.outboxDir, { recursive: true });
  }

  /** Read the bridge heartbeat status, or null if missing/unparseable. */
  readStatus(): BridgeStatus | null {
    if (!existsSync(this.statusPath)) return null;
    try {
      const raw = readFileSync(this.statusPath, 'utf8');
      return JSON.parse(raw) as BridgeStatus;
    } catch {
      return null;
    }
  }

  /** True if CoNote_Bridge.lua updated status.json within `maxAgeMs`. */
  isAlive(maxAgeMs = 5_000): boolean {
    const st = this.readStatus();
    if (!st || typeof st.updatedAt !== 'number') return false;
    // Lua os.time() is in seconds; accept both seconds and ms timestamps.
    const updatedMs = st.updatedAt < 1e12 ? st.updatedAt * 1000 : st.updatedAt;
    return Date.now() - updatedMs <= maxAgeMs;
  }

  async call<T = unknown>(
    method: BridgeMethod,
    params?: Record<string, unknown>,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<T> {
    this.ensureDirs();
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const req: BridgeRequest = { id, method, params, sentAt: Date.now() };

    const reqTmp = join(this.inboxDir, `${id}.json.tmp`);
    const reqPath = join(this.inboxDir, `${id}.json`);
    const resPath = join(this.outboxDir, `${id}.json`);

    writeFileSync(reqTmp, JSON.stringify(req), 'utf8');
    renameSync(reqTmp, reqPath);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (existsSync(resPath)) {
        let raw: string;
        try {
          raw = readFileSync(resPath, 'utf8');
        } catch {
          await sleep(this.pollMs);
          continue;
        }
        try {
          unlinkSync(resPath);
        } catch {
          // ignore cleanup race
        }
        let res: BridgeResponse;
        try {
          res = JSON.parse(raw) as BridgeResponse;
        } catch (err) {
          throw new BridgeError('BAD_RESPONSE', `malformed JSON from REAPER bridge: ${(err as Error).message}`);
        }
        if (!res.ok) {
          throw new BridgeError(res.error.code || 'BRIDGE_ERROR', res.error.message);
        }
        return res.result as T;
      }
      await sleep(this.pollMs);
    }

    // Best-effort cleanup of unanswered request so stale ops don't execute later.
    try {
      if (existsSync(reqPath)) unlinkSync(reqPath);
    } catch {
      // ignore
    }
    throw new BridgeError(
      'TIMEOUT',
      `REAPER bridge did not respond to "${method}" within ${timeoutMs}ms. Is CoNote.lua running in REAPER?`,
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
