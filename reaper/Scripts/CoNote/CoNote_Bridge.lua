-- CoNote_Bridge.lua: live REAPER bridge for CoNote / iKi.
--
-- Can be required as a module by CoNote.lua (ReaImGui panel) or run directly
-- from REAPER's Action List as a headless background bridge.
--
-- Transport: atomic file mailbox under ~/.conote/bridge (or CONOTE_BRIDGE_DIR).
-- Every mutating RPC runs on REAPER's main thread inside Undo_BeginBlock /
-- Undo_EndBlock so one AI step = one Cmd+Z.

local script_dir = debug.getinfo(1, 'S').source:match('^@(.+)[/\\]') or '.'
local JSON = dofile(script_dir .. '/CoNote_JSON.lua')

local M = {}

local function get_bridge_dir()
  local env = os.getenv('CONOTE_BRIDGE_DIR')
  if env and #env > 0 then return env end
  local home = os.getenv('HOME') or os.getenv('USERPROFILE') or '.'
  return home .. '/.conote/bridge'
end

local function ensure_dir(path)
  if reaper and reaper.RecursiveCreateDirectory then
    reaper.RecursiveCreateDirectory(path, 0)
  else
    os.execute('mkdir -p "' .. path .. '"')
  end
end

local function write_atomic(path, content)
  local tmp = path .. '.tmp'
  local f, err = io.open(tmp, 'wb')
  if not f then error('write_atomic open failed: ' .. tostring(err)) end
  f:write(content)
  f:close()
  local ok, rerr = os.rename(tmp, path)
  if not ok then
    os.remove(tmp)
    error('write_atomic rename failed: ' .. tostring(rerr))
  end
end

local function read_file(path)
  local f = io.open(path, 'rb')
  if not f then return nil end
  local data = f:read('*a')
  f:close()
  return data
end

-- ---------- MIDI binary <-> <SOURCE MIDI> lines -----------------------------

--- Decode REAPER MIDI_GetAllEvts binary buffer into `<SOURCE MIDI>` lines.
function M.unpack_midi_lines(buf)
  local lines = {}
  local pos = 1
  local len = #buf
  while pos <= len do
    local offset, flags, msg, next_pos = string.unpack('<i4Bs4', buf, pos)
    pos = next_pos
    if #msg > 0 then
      local hex = {}
      for i = 1, #msg do
        hex[i] = string.format('%02x', msg:byte(i))
      end
      local selected = (flags & 1) ~= 0
      local muted = (flags & 2) ~= 0
      local tag = selected and 'e' or 'E'
      if muted then tag = selected and 'em' or 'Em' end
      lines[#lines + 1] = string.format('%s %d %s', tag, offset, table.concat(hex, ' '))
    end
  end
  return lines
end

--- Encode `<SOURCE MIDI>` lines ("E <delta> <hex> ...") into MIDI_SetAllEvts buffer.
function M.pack_midi_lines(lines)
  local chunks = {}
  for _, line in ipairs(lines) do
    local tag, delta_str, rest = line:match('^%s*([Ee][mM]?)%s+(-?%d+)%s+(.+)$')
    if tag and delta_str and rest then
      local offset = tonumber(delta_str)
      local flags = 0
      if tag:sub(1, 1) == 'e' then flags = flags | 1 end
      if tag:sub(2, 2):lower() == 'm' then flags = flags | 2 end
      local bytes = {}
      for h in rest:gmatch('%x%x') do
        bytes[#bytes + 1] = string.char(tonumber(h, 16))
      end
      chunks[#chunks + 1] = string.pack('<i4Bs4', offset, flags, table.concat(bytes))
    end
  end
  return table.concat(chunks)
end

-- ---------- project helpers -------------------------------------------------

local function get_project_meta()
  local _, proj_path = reaper.EnumProjects(-1)
  proj_path = proj_path or ''
  local proj_name = proj_path:match('([^/\\]+)$') or 'Untitled'
  local num, den, bpm = reaper.TimeMap_GetTimeSigAtTime(0, 0)
  local _, thread_id = reaper.GetProjExtState(0, 'CoNote', 'threadId')
  return {
    reaperVersion = reaper.GetAppVersion(),
    projectPath = proj_path,
    projectName = proj_name,
    dirty = reaper.IsProjectDirty(0) ~= 0,
    bpm = bpm or 120,
    timeSigNum = num or 4,
    timeSigDen = den or 4,
    trackCount = reaper.CountTracks(0),
    playState = reaper.GetPlayState(),
    threadId = (thread_id and #thread_id > 0) and thread_id or nil,
    updatedAt = os.time(),
  }
end

local function find_item_by_id(target_id)
  local tcount = reaper.CountTracks(0)
  local seq = 0
  for ti = 0, tcount - 1 do
    local tr = reaper.GetTrack(0, ti)
    local icount = reaper.CountTrackMediaItems(tr)
    for ii = 0, icount - 1 do
      local item = reaper.GetTrackMediaItem(tr, ii)
      seq = seq + 1
      local _, guid = reaper.GetSetMediaItemInfo_String(item, 'GUID', '', false)
      local fallback_id = 'i' .. tostring(seq)
      if guid == target_id or fallback_id == target_id then
        return item, tr
      end
    end
  end
  return nil, nil
end

local function find_track(params)
  if params.trackIndex then
    local tr = reaper.GetTrack(0, params.trackIndex - 1)
    if tr then return tr end
  end
  if params.trackName then
    local tcount = reaper.CountTracks(0)
    for ti = 0, tcount - 1 do
      local tr = reaper.GetTrack(0, ti)
      local _, name = reaper.GetSetMediaTrackInfo_String(tr, 'P_NAME', '', false)
      if name == params.trackName then return tr end
    end
  end
  return nil
end

-- ---------- RPC handlers ----------------------------------------------------

local handlers = {}

function handlers.ping()
  return get_project_meta()
end

handlers['project.snapshot'] = function()
  local meta = get_project_meta()
  local tcount = reaper.CountTracks(0)
  local tracks = {}
  local item_seq = 0

  for ti = 0, tcount - 1 do
    local tr = reaper.GetTrack(0, ti)
    local _, tname = reaper.GetSetMediaTrackInfo_String(tr, 'P_NAME', '', false)
    local _, tguid = reaper.GetSetMediaTrackInfo_String(tr, 'GUID', '', false)

    local fx_list = {}
    local fx_count = reaper.TrackFX_GetCount(tr)
    for fi = 0, fx_count - 1 do
      local _, fx_name = reaper.TrackFX_GetFXName(tr, fi)
      fx_list[#fx_list + 1] = {
        index = fi,
        name = fx_name or '',
        enabled = reaper.TrackFX_GetEnabled(tr, fi),
      }
    end

    local items = {}
    local icount = reaper.CountTrackMediaItems(tr)
    for ii = 0, icount - 1 do
      local item = reaper.GetTrackMediaItem(tr, ii)
      item_seq = item_seq + 1
      local take = reaper.GetActiveTake(item)
      if take and reaper.TakeIsMIDI(take) then
        local _, iguid = reaper.GetSetMediaItemInfo_String(item, 'GUID', '', false)
        local pos = reaper.GetMediaItemInfo_Value(item, 'D_POSITION')
        local len = reaper.GetMediaItemInfo_Value(item, 'D_LENGTH')
        local _, buf = reaper.MIDI_GetAllEvts(take, '')
        local start_qn = reaper.MIDI_GetProjQNFromPPQPos(take, 0)
        local ppq = math.floor(
          reaper.MIDI_GetPPQPosFromProjQN(take, start_qn + 1)
          - reaper.MIDI_GetPPQPosFromProjQN(take, start_qn) + 0.5
        )
        if ppq <= 0 then ppq = 960 end
        items[#items + 1] = {
          id = (iguid and #iguid > 0) and iguid or ('i' .. tostring(item_seq)),
          guid = iguid or '',
          name = reaper.GetTakeName(take) or '',
          positionSec = pos,
          lengthSec = len,
          selected = reaper.IsMediaItemSelected(item),
          takeCount = reaper.CountTakes(item),
          activeTake = math.floor(reaper.GetMediaItemInfo_Value(item, 'I_CURTAKE')),
          ppq = ppq,
          midiLines = M.unpack_midi_lines(buf or ''),
        }
      end
    end

    tracks[#tracks + 1] = {
      index = ti + 1,
      guid = tguid or '',
      name = tname or '',
      selected = reaper.IsTrackSelected(tr),
      muted = reaper.GetMediaTrackInfo_Value(tr, 'B_MUTE') ~= 0,
      solo = reaper.GetMediaTrackInfo_Value(tr, 'I_SOLO') ~= 0,
      fx = fx_list,
      items = items,
    }
  end

  local markers = {}
  local total_m = reaper.CountProjectMarkers(0)
  for mi = 0, total_m - 1 do
    local retval, isrgn, pos, rgnend, name, idx = reaper.EnumProjectMarkers(mi)
    if retval ~= 0 then
      markers[#markers + 1] = {
        index = idx,
        isRegion = isrgn,
        posSec = pos,
        endSec = rgnend,
        name = name or '',
      }
    end
  end

  local ts_start, ts_end = reaper.GetSet_LoopTimeRange2(0, false, false, 0, 0, false)
  local time_sel = nil
  if ts_end > ts_start then
    time_sel = { startSec = ts_start, endSec = ts_end }
  end

  return {
    reaperVersion = meta.reaperVersion,
    projectPath = meta.projectPath,
    projectName = meta.projectName,
    threadId = meta.threadId,
    bpm = meta.bpm,
    timeSigNum = meta.timeSigNum,
    timeSigDen = meta.timeSigDen,
    ppq = 960,
    cursorSec = reaper.GetCursorPosition(),
    timeSelection = time_sel,
    markers = markers,
    tracks = tracks,
  }
end

handlers['project.apply_midi'] = function(params)
  params = params or {}
  local lines = params.midiLines
  if type(lines) ~= 'table' then
    error('midiLines array is required')
  end
  local packed = M.pack_midi_lines(lines)
  local undo_desc = params.undoLabel or 'CoNote: MIDI edit'

  reaper.Undo_BeginBlock()
  local ok, res = pcall(function()
    if params.newTrack then
      local idx = reaper.CountTracks(0)
      reaper.InsertTrackAtIndex(idx, true)
      local tr = reaper.GetTrack(0, idx)
      local name = params.trackName or 'CoNote'
      reaper.GetSetMediaTrackInfo_String(tr, 'P_NAME', name, true)
      local fx = params.instrument or 'CoNote/conote_draft_synth.jsfx'
      if fx and #fx > 0 then
        reaper.TrackFX_AddByName(tr, fx, false, -1)
      end
      local start_sec = params.startSec or 0
      local end_sec = params.endSec or (start_sec + 4)
      local item = reaper.CreateNewMIDIItemInProj(tr, start_sec, end_sec, false)
      local take = reaper.GetActiveTake(item)
      reaper.GetSetMediaItemTakeInfo_String(take, 'P_NAME', params.takeName or name, true)
      reaper.MIDI_SetAllEvts(take, packed)
      reaper.MIDI_Sort(take)
      local _, iguid = reaper.GetSetMediaItemInfo_String(item, 'GUID', '', false)
      return { itemId = iguid, trackIndex = idx + 1, takeCount = 1 }
    end

    local item = find_item_by_id(params.itemId)
    if not item then error('item not found: ' .. tostring(params.itemId)) end

    local new_take = params.newTake ~= false
    local take
    if new_take then
      take = reaper.AddTakeToMediaItem(item)
      local src = reaper.PCM_Source_CreateFromType('MIDI')
      reaper.SetMediaItemTake_Source(take, src)
      reaper.SetActiveTake(take)
      if params.takeName then
        reaper.GetSetMediaItemTakeInfo_String(take, 'P_NAME', params.takeName, true)
      end
    else
      take = reaper.GetActiveTake(item)
    end
    if not take then error('no active MIDI take') end
    reaper.MIDI_SetAllEvts(take, packed)
    reaper.MIDI_Sort(take)
    return {
      itemId = params.itemId,
      takeCount = reaper.CountTakes(item),
      activeTake = math.floor(reaper.GetMediaItemInfo_Value(item, 'I_CURTAKE')),
    }
  end)
  reaper.Undo_EndBlock(undo_desc, -1)
  reaper.UpdateArrange()
  if not ok then error(res) end
  return res
end

handlers['project.arrange'] = function(params)
  params = params or {}
  local ops = params.ops or {}
  local results = {}
  reaper.Undo_BeginBlock()
  local ok, err = pcall(function()
    for _, op in ipairs(ops) do
      if op.op == 'add_marker' then
        local idx = reaper.AddProjectMarker2(0, false, op.posSec or 0, 0, op.name or '', -1, op.color or 0)
        results[#results + 1] = { op = op.op, index = idx }
      elseif op.op == 'add_region' then
        local idx = reaper.AddProjectMarker2(0, true, op.startSec or 0, op.endSec or 0, op.name or '', -1, op.color or 0)
        results[#results + 1] = { op = op.op, index = idx }
      elseif op.op == 'add_track' then
        local idx = reaper.CountTracks(0)
        reaper.InsertTrackAtIndex(idx, true)
        local tr = reaper.GetTrack(0, idx)
        if op.name then reaper.GetSetMediaTrackInfo_String(tr, 'P_NAME', op.name, true) end
        results[#results + 1] = { op = op.op, trackIndex = idx + 1 }
      elseif op.op == 'set_track' then
        local tr = find_track(op)
        if not tr then error('track not found') end
        if op.name ~= nil then reaper.GetSetMediaTrackInfo_String(tr, 'P_NAME', op.name, true) end
        if op.mute ~= nil then reaper.SetMediaTrackInfo_Value(tr, 'B_MUTE', op.mute and 1 or 0) end
        if op.solo ~= nil then reaper.SetMediaTrackInfo_Value(tr, 'I_SOLO', op.solo and 1 or 0) end
        results[#results + 1] = { op = op.op, ok = true }
      elseif op.op == 'set_time_selection' then
        reaper.GetSet_LoopTimeRange2(0, true, false, op.startSec or 0, op.endSec or 0, false)
        results[#results + 1] = { op = op.op, ok = true }
      elseif op.op == 'transport' then
        if op.action == 'play' then reaper.OnPlayButton()
        elseif op.action == 'stop' then reaper.OnStopButton()
        elseif op.action == 'seek' and op.posSec then reaper.SetEditCurPos(op.posSec, true, false) end
        results[#results + 1] = { op = op.op, action = op.action }
      else
        error('unknown arrange op: ' .. tostring(op.op))
      end
    end
  end)
  reaper.Undo_EndBlock(params.undoLabel or 'CoNote: arrange', -1)
  reaper.UpdateArrange()
  if not ok then error(err) end
  return { results = results }
end

handlers['project.fx'] = function(params)
  params = params or {}
  local tr = find_track(params)
  if not tr then error('track not found') end
  local action = params.action or 'list'

  if action == 'list' then
    local out = {}
    local n = reaper.TrackFX_GetCount(tr)
    for fi = 0, n - 1 do
      local _, name = reaper.TrackFX_GetFXName(tr, fi)
      local pcount = reaper.TrackFX_GetNumParams(tr, fi)
      local plist = {}
      local limit = math.min(pcount, params.maxParams or 32)
      for pi = 0, limit - 1 do
        local _, pname = reaper.TrackFX_GetParamName(tr, fi, pi)
        local norm = reaper.TrackFX_GetParamNormalized(tr, fi, pi)
        local _, fmt = reaper.TrackFX_GetFormattedParamValue(tr, fi, pi, '')
        plist[#plist + 1] = { index = pi, name = pname, value = norm, formatted = fmt }
      end
      out[#out + 1] = {
        index = fi,
        name = name,
        enabled = reaper.TrackFX_GetEnabled(tr, fi),
        params = plist,
      }
    end
    return { fx = out }
  end

  reaper.Undo_BeginBlock()
  local ok, res = pcall(function()
    if action == 'add' then
      local idx = reaper.TrackFX_AddByName(tr, params.name or '', false, -1)
      if idx < 0 then error('FX not found: ' .. tostring(params.name)) end
      return { index = idx, name = params.name }
    elseif action == 'set_param' then
      local fi = params.fxIndex or 0
      local pi = params.paramIndex or 0
      reaper.TrackFX_SetParamNormalized(tr, fi, pi, params.value or 0)
      local _, fmt = reaper.TrackFX_GetFormattedParamValue(tr, fi, pi, '')
      return { fxIndex = fi, paramIndex = pi, value = params.value, formatted = fmt }
    else
      error('unknown fx action: ' .. tostring(action))
    end
  end)
  reaper.Undo_EndBlock(params.undoLabel or 'CoNote: FX', -1)
  reaper.UpdateArrange()
  if not ok then error(res) end
  return res
end

handlers['project.extstate'] = function(params)
  params = params or {}
  local key = params.key
  if not key or #key == 0 then error('key is required') end
  if params.value ~= nil then
    reaper.SetProjExtState(0, 'CoNote', key, tostring(params.value))
    return { key = key, value = tostring(params.value) }
  else
    local _, val = reaper.GetProjExtState(0, 'CoNote', key)
    return { key = key, value = val }
  end
end

handlers['project.save_copy'] = function()
  -- Save the current project if it has a path so shadow render sees latest edits.
  local _, proj_path = reaper.EnumProjects(-1)
  if not proj_path or #proj_path == 0 then
    error('project has not been saved yet; save the project in REAPER first')
  end
  reaper.Main_SaveProject(0, false)
  return { projectPath = proj_path }
end

-- ---------- mailbox loop ----------------------------------------------------

local state = {
  dir = nil,
  inbox = nil,
  outbox = nil,
  status_path = nil,
  last_heartbeat = 0,
  last_event = nil,
  processed = 0,
}

function M.init(custom_dir)
  state.dir = custom_dir or get_bridge_dir()
  state.inbox = state.dir .. '/inbox'
  state.outbox = state.dir .. '/outbox'
  state.status_path = state.dir .. '/status.json'
  ensure_dir(state.inbox)
  ensure_dir(state.outbox)
  M.write_heartbeat()
  return state
end

function M.write_heartbeat()
  local meta = get_project_meta()
  write_atomic(state.status_path, JSON.encode(meta))
  state.last_heartbeat = os.time()
end

function M.dispatch(req)
  local fn = handlers[req.method]
  if not fn then
    return {
      id = req.id,
      ok = false,
      error = { code = 'UNKNOWN_METHOD', message = 'unknown method: ' .. tostring(req.method) },
    }
  end
  local ok, result = pcall(fn, req.params)
  if ok then
    return { id = req.id, ok = true, result = result }
  else
    return {
      id = req.id,
      ok = false,
      error = { code = 'EXEC_ERROR', message = tostring(result) },
    }
  end
end

function M.step()
  if not state.dir then M.init() end
  local now = os.time()
  if now - state.last_heartbeat >= 1 then
    M.write_heartbeat()
  end

  local idx = 0
  local to_process = {}
  while true do
    local fname = reaper.EnumerateFiles(state.inbox, idx)
    if not fname then break end
    if fname:match('%.json$') then
      to_process[#to_process + 1] = fname
    end
    idx = idx + 1
  end

  for _, fname in ipairs(to_process) do
    local req_path = state.inbox .. '/' .. fname
    local raw = read_file(req_path)
    os.remove(req_path)
    if raw and #raw > 0 then
      local ok, req = pcall(JSON.decode, raw)
      if ok and type(req) == 'table' and req.id then
        local res = M.dispatch(req)
        write_atomic(state.outbox .. '/' .. req.id .. '.json', JSON.encode(res))
        state.processed = state.processed + 1
        state.last_event = req.method .. (res.ok and ' (ok)' or ' (err)')
      end
    end
  end
  return state
end

function M.get_state()
  return state
end

-- If run directly as a ReaScript (not via require/dofile from CoNote.lua),
-- start a headless defer() loop.
local is_main = (debug.getinfo(2) == nil)
if is_main and reaper then
  M.init()
  local function loop()
    M.step()
    reaper.defer(loop)
  end
  reaper.defer(loop)
end

return M
