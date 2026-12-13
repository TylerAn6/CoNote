import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { emitScore, itemToMidiChunk, emitMidiChunk } from '../../amr/src/index.ts';
import { BridgeClient, BridgeError, liveSnapshotToScore, measureAudio } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = resolve(here, '../../../reaper/Scripts/CoNote');

/**
 * Harness script that runs the REAL CoNote_Bridge.lua inside Lua 5.4 with an
 * in-memory mock `reaper` table, polling the mailbox directory until killed.
 */
function buildMockReaperLua(bridgeDir: string): string {
  return `
local dir = ${JSON.stringify(bridgeDir)}
local ext = {}
local undo_blocks = {}
local markers = {}
local tracks = {
  {
    guid = "{TR-1}",
    name = "Bass",
    selected = true,
    mute = 0,
    solo = 0,
    fx = { { name = "JS: CoNote Draft Synth", enabled = true, params = { { name = "Gain", val = 0.25, fmt = "0.25" } } } },
    items = {
      {
        guid = "{IT-1}",
        pos = 0.0,
        len = 4.0,
        selected = true,
        cur_take = 0,
        takes = {
          {
            name = "Bass Orig",
            midi = string.pack("<i4Bs4", 0, 0, "\\x90\\x24\\x60")
                .. string.pack("<i4Bs4", 960, 0, "\\x80\\x24\\x00")
                .. string.pack("<i4Bs4", 0, 0, "\\x90\\x2b\\x5a")
                .. string.pack("<i4Bs4", 960, 0, "\\x80\\x2b\\x00")
                .. string.pack("<i4Bs4", 5760, 0, "\\xb0\\x7b\\x00"),
          }
        }
      }
    }
  }
}

reaper = {
  GetAppVersion = function() return "7.86/mock" end,
  EnumProjects = function() return 0, "/tmp/demo.rpp" end,
  IsProjectDirty = function() return 0 end,
  TimeMap_GetTimeSigAtTime = function() return 4, 4, 120.0 end,
  GetProjExtState = function(_, sec, key) return 1, ext[sec .. ":" .. key] or "" end,
  SetProjExtState = function(_, sec, key, val) ext[sec .. ":" .. key] = val; return 1 end,
  CountTracks = function() return #tracks end,
  GetTrack = function(_, i) return tracks[i + 1] end,
  InsertTrackAtIndex = function(i)
    table.insert(tracks, i + 1, { guid = "{TR-" .. (#tracks + 1) .. "}", name = "", selected = false, mute = 0, solo = 0, fx = {}, items = {} })
  end,
  GetSetMediaTrackInfo_String = function(tr, parm, val, set)
    if parm == "P_NAME" then if set then tr.name = val end; return true, tr.name end
    if parm == "GUID" then return true, tr.guid end
    return false, ""
  end,
  IsTrackSelected = function(tr) return tr.selected end,
  GetMediaTrackInfo_Value = function(tr, parm)
    if parm == "B_MUTE" then return tr.mute end
    if parm == "I_SOLO" then return tr.solo end
    return 0
  end,
  SetMediaTrackInfo_Value = function(tr, parm, val)
    if parm == "B_MUTE" then tr.mute = val end
    if parm == "I_SOLO" then tr.solo = val end
  end,
  TrackFX_GetCount = function(tr) return #tr.fx end,
  TrackFX_GetFXName = function(tr, i) return true, tr.fx[i + 1].name end,
  TrackFX_GetEnabled = function(tr, i) return tr.fx[i + 1].enabled end,
  TrackFX_GetNumParams = function(tr, i) return #tr.fx[i + 1].params end,
  TrackFX_GetParamName = function(tr, i, p) return true, tr.fx[i + 1].params[p + 1].name end,
  TrackFX_GetParamNormalized = function(tr, i, p) return tr.fx[i + 1].params[p + 1].val end,
  TrackFX_GetFormattedParamValue = function(tr, i, p) return true, tr.fx[i + 1].params[p + 1].fmt end,
  TrackFX_SetParamNormalized = function(tr, i, p, v) tr.fx[i + 1].params[p + 1].val = v; tr.fx[i + 1].params[p + 1].fmt = tostring(v) end,
  TrackFX_AddByName = function(tr, name)
    tr.fx[#tr.fx + 1] = { name = name, enabled = true, params = {} }
    return #tr.fx - 1
  end,
  CountTrackMediaItems = function(tr) return #tr.items end,
  GetTrackMediaItem = function(tr, i) return tr.items[i + 1] end,
  GetSetMediaItemInfo_String = function(it, parm) if parm == "GUID" then return true, it.guid end; return false, "" end,
  GetMediaItemInfo_Value = function(it, parm)
    if parm == "D_POSITION" then return it.pos end
    if parm == "D_LENGTH" then return it.len end
    if parm == "I_CURTAKE" then return it.cur_take end
    return 0
  end,
  IsMediaItemSelected = function(it) return it.selected end,
  CountTakes = function(it) return #it.takes end,
  GetActiveTake = function(it) return it.takes[it.cur_take + 1] end,
  TakeIsMIDI = function() return true end,
  GetTakeName = function(tk) return tk.name end,
  GetSetMediaItemTakeInfo_String = function(tk, parm, val, set)
    if parm == "P_NAME" then if set then tk.name = val end; return true, tk.name end
    return false, ""
  end,
  MIDI_GetAllEvts = function(tk) return true, tk.midi end,
  MIDI_SetAllEvts = function(tk, buf) tk.midi = buf; return true end,
  MIDI_Sort = function() end,
  MIDI_GetProjQNFromPPQPos = function(_, ppq) return ppq / 960.0 end,
  MIDI_GetPPQPosFromProjQN = function(_, qn) return qn * 960.0 end,
  AddTakeToMediaItem = function(it)
    local tk = { name = "", midi = "" }
    it.takes[#it.takes + 1] = tk
    tk._item = it
    tk._idx = #it.takes - 1
    return tk
  end,
  PCM_Source_CreateFromType = function() return {} end,
  SetMediaItemTake_Source = function() return true end,
  SetActiveTake = function(tk) if tk._item then tk._item.cur_take = tk._idx end end,
  CreateNewMIDIItemInProj = function(tr, s, e)
    local it = { guid = "{IT-NEW}", pos = s, len = e - s, selected = false, cur_take = 0, takes = { { name = "", midi = "" } } }
    tr.items[#tr.items + 1] = it
    return it
  end,
  CountProjectMarkers = function() return #markers, #markers, 0 end,
  EnumProjectMarkers = function(i)
    local m = markers[i + 1]
    if not m then return 0 end
    return 1, m.isrgn, m.pos, m.rgnend, m.name, i + 1
  end,
  AddProjectMarker2 = function(_, isrgn, pos, rgnend, name)
    markers[#markers + 1] = { isrgn = isrgn, pos = pos, rgnend = rgnend, name = name }
    return #markers
  end,
  GetCursorPosition = function() return 0.0 end,
  GetPlayState = function() return 0 end,
  GetSet_LoopTimeRange2 = function() return 0.0, 4.0 end,
  Undo_BeginBlock = function() end,
  Undo_EndBlock = function(desc) undo_blocks[#undo_blocks + 1] = desc end,
  UpdateArrange = function() end,
  RecursiveCreateDirectory = function(p) os.execute('mkdir -p "' .. p .. '"') end,
  EnumerateFiles = function(path, idx)
    local p = io.popen('ls -1 "' .. path .. '" 2>/dev/null')
    if not p then return nil end
    local i = 0
    for line in p:lines() do
      if i == idx then p:close(); return line end
      i = i + 1
    end
    p:close()
    return nil
  end,
}

local bridge = dofile(${JSON.stringify(join(scriptsDir, 'CoNote_Bridge.lua'))})
bridge.init(dir)
while true do
  bridge.step()
  os.execute("sleep 0.02")
end
`;
}

describe('live REAPER bridge (Node <-> real CoNote_Bridge.lua)', () => {
  it('round-trips ping, snapshot -> AMR, proposal take edit, markers, fx, and extstate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conote-bridge-'));
    const harnessPath = join(dir, 'mock_reaper.lua');
    writeFileSync(harnessPath, buildMockReaperLua(dir), 'utf8');

    const child = spawn('lua', [harnessPath], { stdio: 'pipe' });
    const client = new BridgeClient({ dir, pollMs: 15, defaultTimeoutMs: 5000 });

    try {
      // Wait for heartbeat
      const start = Date.now();
      while (!client.isAlive() && Date.now() - start < 3000) {
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.equal(client.isAlive(), true, 'bridge heartbeat should be alive');

      const pong = await client.call<{ reaperVersion: string; trackCount: number }>('ping');
      assert.equal(pong.reaperVersion, '7.86/mock');
      assert.equal(pong.trackCount, 1);

      // Snapshot -> AMR Score
      const snap = await client.call<any>('project.snapshot');
      const score = liveSnapshotToScore(snap);
      assert.equal(score.tracks.length, 1);
      assert.equal(score.tracks[0].items[0].notes.length, 2);
      const amrText = emitScore(score);
      assert.match(amrText, /Bass/);
      assert.match(amrText, /C2/);

      // Apply MIDI as a proposal take (newTake = true)
      const editedLines = [
        'E 0 90 24 64',
        'E 480 80 24 00',
        'E 0 90 28 60',
        'E 480 80 28 00',
        'E 6720 b0 7b 00',
      ];
      const editRes = await client.call<{ takeCount: number; activeTake: number }>('project.apply_midi', {
        itemId: '{IT-1}',
        midiLines: editedLines,
        newTake: true,
        takeName: 'CoNote Proposal',
        undoLabel: 'CoNote: bass line',
      });
      assert.equal(editRes.takeCount, 2);
      assert.equal(editRes.activeTake, 1);

      // Re-snapshot verifies active take now has the new MIDI verbatim
      const snap2 = await client.call<any>('project.snapshot');
      const score2 = liveSnapshotToScore(snap2);
      const chunkText = emitMidiChunk(itemToMidiChunk(score2.tracks[0].items[0]));
      assert.match(chunkText, /E 0 90 24 64/);
      assert.match(chunkText, /E 0 90 28 60/);

      // Timeline comment (marker) + extstate thread binding
      await client.call('project.arrange', {
        ops: [{ op: 'add_marker', posSec: 2.0, name: '[CoNote] Nice groove here' }],
      });
      await client.call('project.extstate', { key: 'threadId', value: 'thr_abc123' });
      const extRes = await client.call<{ value: string }>('project.extstate', { key: 'threadId' });
      assert.equal(extRes.value, 'thr_abc123');

      // FX inspection & set_param
      const fxList = await client.call<{ fx: Array<{ name: string; params: Array<{ value: number }> }> }>('project.fx', {
        trackIndex: 1,
        action: 'list',
      });
      assert.equal(fxList.fx[0].name, 'JS: CoNote Draft Synth');
      await client.call('project.fx', { trackIndex: 1, action: 'set_param', fxIndex: 0, paramIndex: 0, value: 0.5 });

      // Unknown method fails cleanly with BridgeError
      await assert.rejects(
        () => client.call('nonexistent' as any),
        (err: unknown) => err instanceof BridgeError && err.code === 'UNKNOWN_METHOD',
      );
    } finally {
      child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('times out cleanly when REAPER bridge is not running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conote-timeout-'));
    try {
      const client = new BridgeClient({ dir, pollMs: 10, defaultTimeoutMs: 80 });
      assert.equal(client.isAlive(), false);
      await assert.rejects(
        () => client.call('ping'),
        (err: unknown) => err instanceof BridgeError && err.code === 'TIMEOUT',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('audio health check (measureAudio)', () => {
  it('flags silent WAVs and passes non-silent audio', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conote-audio-'));
    try {
      const silentWav = join(dir, 'silent.wav');
      const toneWav = join(dir, 'tone.wav');
      spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '1', silentWav]);
      spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', toneWav]);

      const s1 = measureAudio(silentWav);
      assert.equal(s1.isSilent, true);

      const s2 = measureAudio(toneWav);
      assert.equal(s2.isSilent, false);
      assert.ok(s2.maxVolumeDb > -25, `expected audible peak, got ${s2.maxVolumeDb}`);
      assert.ok(s2.durationSec >= 0.9);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
