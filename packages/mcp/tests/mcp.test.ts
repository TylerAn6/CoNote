import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BridgeClient } from '../../bridge/src/index.ts';
import { createMcpHandler } from '../src/index.ts';
import { popSong, writeRpp } from '../../../spikes/p0/lib/rpp.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

describe('CoNote MCP server', () => {
  it('handles initialize, tools/list, daw_status, daw_snapshot, daw_edit, and daw_render with RMS check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conote-mcp-'));
    const bridge = new BridgeClient({ dir: join(dir, 'bridge') });
    const handle = createMcpHandler(bridge);

    try {
      const initRes = (await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' })) as any;
      assert.equal(initRes.result.serverInfo.name, 'conote');

      const listRes = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as any;
      const names = listRes.result.tools.map((t: any) => t.name);
      assert.deepEqual(names, [
        'daw_status',
        'daw_snapshot',
        'daw_edit',
        'daw_arrange',
        'daw_fx',
        'daw_render',
        'daw_listen',
      ]);

      // Create a tiny 2-bar RPP fixture
      const rppPath = join(dir, 'song.rpp');
      writeFileSync(rppPath, writeRpp({ bpm: 120, bars: 2, tracks: popSong(2) }), 'utf8');

      // Snapshot
      const snapRes = (await handle({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'daw_snapshot', arguments: { projectPath: rppPath } },
      })) as any;
      assert.equal(snapRes.result.isError, false);
      const snapPayload = JSON.parse(snapRes.result.content[0].text);
      assert.equal(snapPayload.mode, 'file');
      assert.match(snapPayload.amr, /Pad/);
      assert.match(snapPayload.amr, /Bass/);

      // Edit: add a new track with notes + why rationale
      const editedPath = join(dir, 'song.edited.rpp');
      const editRes = (await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'daw_edit',
          arguments: {
            projectPath: rppPath,
            outPath: editedPath,
            newTrack: 'Counter',
            range: '1.1-3.1',
            ops: [
              { op: 'add', at: '1.1', pitch: 'E5', dur: 'h', vel: 90, why: '3rd above C major tonic' },
              { op: 'add', at: '2.1', pitch: 'C5', dur: 'h', vel: 85, why: 'resolve to Am chord tone' },
            ],
          },
        },
      })) as any;
      assert.equal(editRes.result.isError, false);
      const editPayload = JSON.parse(editRes.result.content[0].text);
      assert.equal(editPayload.changeCount, 2);
      assert.equal(editPayload.outPath, editedPath);

      // Render with real REAPER + RMS health check
      const renderRes = (await handle({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'daw_render',
          arguments: { projectPath: editedPath, outDir: join(dir, 'render'), pattern: 'mix' },
        },
      })) as any;
      assert.equal(renderRes.result.isError, false, renderRes.result.content[0].text);
      const renderPayload = JSON.parse(renderRes.result.content[0].text);
      assert.equal(renderPayload.stats.isSilent, false);
      assert.ok(renderPayload.stats.durationSec >= 3.5);

      // daw_listen without API key fails clearly
      const prevKey = process.env.CONOTE_API_KEY;
      const prevOai = process.env.OPENAI_API_KEY;
      delete process.env.CONOTE_API_KEY;
      delete process.env.OPENAI_API_KEY;
      try {
        const listenRes = (await handle({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'daw_listen', arguments: { prompt: 'Describe the bassline', audioPath: renderPayload.wavPath } },
        })) as any;
        assert.equal(listenRes.result.isError, true);
        assert.match(listenRes.result.content[0].text, /CONOTE_API_KEY/);
      } finally {
        if (prevKey) process.env.CONOTE_API_KEY = prevKey;
        if (prevOai) process.env.OPENAI_API_KEY = prevOai;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('speaks JSON-RPC over stdio via src/mcp.ts', async () => {
    const child = spawn(process.execPath, [join(repoRoot, 'src/mcp.ts')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    try {
      const reply = await new Promise<string>((resolveReply, reject) => {
        const timer = setTimeout(() => reject(new Error('stdio MCP timeout')), 4000);
        child.stdout.once('data', (chunk) => {
          clearTimeout(timer);
          resolveReply(chunk.toString('utf8'));
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'initialize' }) + '\n');
      });
      const parsed = JSON.parse(reply.trim());
      assert.equal(parsed.id, 99);
      assert.equal(parsed.result.serverInfo.name, 'conote');
    } finally {
      child.kill('SIGKILL');
    }
  });
});
