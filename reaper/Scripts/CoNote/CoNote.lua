-- CoNote.lua: Dockable ReaImGui companion panel + live bridge inside REAPER.
--
-- Load once via REAPER Actions -> Load ReaScript -> CoNote.lua.
-- Opening this panel automatically starts the live CoNote_Bridge mailbox so
-- iKi (via CoNote MCP) can snapshot, edit (with Undo blocks & proposal takes),
-- arrange, inspect FX, and bind threads to this .rpp project.

local script_dir = debug.getinfo(1, 'S').source:match('^@(.+)[/\\]') or '.'
local Bridge = dofile(script_dir .. '/CoNote_Bridge.lua')
local JSON = dofile(script_dir .. '/CoNote_JSON.lua')

Bridge.init()

if not reaper.ImGui_CreateContext then
  reaper.ShowMessageBox(
    'ReaImGui is not installed. CoNote will continue running as a headless bridge.\n'
      .. 'Install ReaImGui via ReaPack for the in-DAW panel.',
    'CoNote',
    0
  )
  local function headless_loop()
    Bridge.step()
    reaper.defer(headless_loop)
  end
  reaper.defer(headless_loop)
  return
end

local ctx = reaper.ImGui_CreateContext('CoNote')
local ui = {
  open = true,
  thread_input = '',
  thread_loaded_proj = nil,
  prompt_input = '',
  role = 1,
  roles = { 'Co-Author', 'Teacher', 'Critic', 'Engineer' },
  log = {},
  chat_status = 'Idle (ready for iKi via MCP)',
}

local function add_log(who, text)
  ui.log[#ui.log + 1] = { who = who, text = text, ts = os.date('%H:%M:%S') }
  if #ui.log > 80 then table.remove(ui.log, 1) end
end

local function sync_project_thread()
  local _, proj_path = reaper.EnumProjects(-1)
  if proj_path ~= ui.thread_loaded_proj then
    ui.thread_loaded_proj = proj_path
    local _, tid = reaper.GetProjExtState(0, 'CoNote', 'threadId')
    ui.thread_input = tid or ''
  end
end

local function selection_summary()
  local parts = {}
  local ts_s, ts_e = reaper.GetSet_LoopTimeRange2(0, false, false, 0, 0, false)
  if ts_e > ts_s then
    parts[#parts + 1] = string.format('Time %.2fs–%.2fs', ts_s, ts_e)
  end
  local sel_tracks = reaper.CountSelectedTracks(0)
  if sel_tracks > 0 then
    parts[#parts + 1] = string.format('%d track(s)', sel_tracks)
  end
  local sel_items = reaper.CountSelectedMediaItems(0)
  if sel_items > 0 then
    parts[#parts + 1] = string.format('%d item(s)', sel_items)
  end
  if #parts == 0 then return 'No selection (full project context)' end
  return table.concat(parts, ' · ')
end

local function write_prompt_request(prompt_text)
  local st = Bridge.get_state()
  local req_dir = st.dir .. '/prompts'
  reaper.RecursiveCreateDirectory(req_dir, 0)
  local id = tostring(os.time()) .. '-' .. tostring(math.random(1000, 9999))
  local payload = {
    id = id,
    role = ui.roles[ui.role],
    threadId = (#ui.thread_input > 0) and ui.thread_input or nil,
    prompt = prompt_text,
    selection = selection_summary(),
    createdAt = os.time(),
  }
  local path = req_dir .. '/' .. id .. '.json'
  local tmp = path .. '.tmp'
  local f = io.open(tmp, 'wb')
  if f then
    f:write(JSON.encode(payload))
    f:close()
    os.rename(tmp, path)
    add_log('You (' .. ui.roles[ui.role] .. ')', prompt_text)
    ui.chat_status = 'Queued prompt ' .. id
  end
end

local function poll_replies()
  local st = Bridge.get_state()
  local reply_dir = st.dir .. '/replies'
  local idx = 0
  while true do
    local fname = reaper.EnumerateFiles(reply_dir, idx)
    if not fname then break end
    if fname:match('%.json$') then
      local p = reply_dir .. '/' .. fname
      local f = io.open(p, 'rb')
      if f then
        local raw = f:read('*a')
        f:close()
        os.remove(p)
        local ok, msg = pcall(JSON.decode, raw)
        if ok and type(msg) == 'table' and msg.text then
          add_log(msg.who or 'CoNote', msg.text)
          ui.chat_status = 'Reply received'
        end
      end
    end
    idx = idx + 1
  end
end

add_log('System', 'CoNote bridge started at ' .. Bridge.get_state().dir)

local function frame()
  local st = Bridge.step()
  sync_project_thread()
  poll_replies()

  reaper.ImGui_SetNextWindowSize(ctx, 440, 560, reaper.ImGui_Cond_FirstUseEver())
  local visible, open = reaper.ImGui_Begin(ctx, 'CoNote — Agent Music Studio', true)
  if visible then
    local _, proj_path = reaper.EnumProjects(-1)
    local proj_name = (proj_path and proj_path:match('([^/\\]+)$')) or 'Untitled'
    local num, den, bpm = reaper.TimeMap_GetTimeSigAtTime(0, 0)

    -- Header / Live bridge status
    reaper.ImGui_TextColored(ctx, 0x66E0A3FF, 'LIVE BRIDGE ACTIVE')
    reaper.ImGui_SameLine(ctx)
    reaper.ImGui_TextDisabled(ctx, string.format('· %s · %.1f BPM %d/%d', proj_name, bpm or 120, num or 4, den or 4))
    reaper.ImGui_TextDisabled(ctx, string.format('RPCs handled: %d  |  Last: %s', st.processed, st.last_event or 'none'))
    reaper.ImGui_Separator(ctx)

    -- Selection context
    reaper.ImGui_Text(ctx, 'Context: ' .. selection_summary())

    -- Thread binding (SetProjExtState)
    reaper.ImGui_SetNextItemWidth(ctx, 220)
    local changed, new_tid = reaper.ImGui_InputText(ctx, 'iKi Thread ID', ui.thread_input)
    if changed then ui.thread_input = new_tid end
    reaper.ImGui_SameLine(ctx)
    if reaper.ImGui_Button(ctx, 'Bind') then
      reaper.SetProjExtState(0, 'CoNote', 'threadId', ui.thread_input)
      Bridge.write_heartbeat()
      add_log('System', 'Bound project to iKi thread: ' .. (ui.thread_input ~= '' and ui.thread_input or '(cleared)'))
    end
    reaper.ImGui_SameLine(ctx)
    if reaper.ImGui_Button(ctx, 'Undo AI') then
      reaper.Main_OnCommand(40029, 0) -- Edit: Undo
      add_log('System', 'Triggered REAPER Undo')
    end

    reaper.ImGui_Separator(ctx)

    -- Role selector
    reaper.ImGui_Text(ctx, 'Mode:')
    for i, rname in ipairs(ui.roles) do
      reaper.ImGui_SameLine(ctx)
      if reaper.ImGui_RadioButton(ctx, rname, ui.role == i) then
        ui.role = i
      end
    end

    -- Conversation / event log
    if reaper.ImGui_BeginChild(ctx, 'log_region', 0, -95, 1) then
      for _, entry in ipairs(ui.log) do
        reaper.ImGui_TextDisabled(ctx, '[' .. entry.ts .. '] ' .. entry.who)
        reaper.ImGui_TextWrapped(ctx, entry.text)
        reaper.ImGui_Spacing(ctx)
      end
      reaper.ImGui_EndChild(ctx)
    end

    -- Prompt input
    reaper.ImGui_SetNextItemWidth(ctx, -70)
    local enter_pressed
    enter_pressed, ui.prompt_input = reaper.ImGui_InputText(
      ctx,
      '##prompt',
      ui.prompt_input,
      reaper.ImGui_InputTextFlags_EnterReturnsTrue()
    )
    reaper.ImGui_SameLine(ctx)
    local send_clicked = reaper.ImGui_Button(ctx, 'Send', 60, 0)
    if (enter_pressed or send_clicked) and #ui.prompt_input > 0 then
      write_prompt_request(ui.prompt_input)
      ui.prompt_input = ''
    end

    reaper.ImGui_TextDisabled(ctx, ui.chat_status)
    reaper.ImGui_End(ctx)
  end

  if open then
    reaper.defer(frame)
  end
end

reaper.defer(frame)
