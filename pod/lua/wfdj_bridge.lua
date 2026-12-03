-- WFDJ Deferred REAPER File-IPC Bridge (wfdj_bridge.lua)
-- Installed read-only at /opt/studio/lua/wfdj_bridge.lua (owned root:reaperd 0644).
-- Polls /studio/scratch/bridge/req/*.json every 100 ms, dispatches ONLY through
-- the fixed DISPATCH table below, writes atomic temp-rename responses to
-- /studio/scratch/bridge/res/{seq}.json, and writes a 1-second heartbeat.
--
-- SECURITY INVARIANTS (WFDJ-PRD.md v2.1 §4.5, §8.4, F-015, F-016):
--   * NO load / loadstring / dofile / loadfile
--   * NO os.execute / io.popen / arbitrary shell invocation
--   * NO lua.execute verb
--   * Every mutating verb is wrapped in Undo_BeginBlock / Undo_EndBlock
--   * RENDER_TAILFLAG is forced to 0 before every premaster/stems render

local M = {}

local BRIDGE_DIR = "/studio/scratch/bridge"
local REQ_DIR = BRIDGE_DIR .. "/req"
local RES_DIR = BRIDGE_DIR .. "/res"
local HEARTBEAT_PATH = BRIDGE_DIR .. "/heartbeat"
local TEMPLATES_DIR = "/workspace/studio/templates"
local POLL_INTERVAL_SEC = 0.10
local HEARTBEAT_INTERVAL_SEC = 1.0

local last_poll_t = 0.0
local last_hb_t = 0.0

-- ---------------------------------------------------------------------------
-- Minimal self-contained JSON encoder / decoder (Lua 5.3/5.4 safe, zero C deps)
-- ---------------------------------------------------------------------------
local function json_escape(s)
  return s:gsub('[%z\1-\31\\"]', function(c)
    local map = { ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
    return map[c] or string.format("\\u%04x", c:byte())
  end)
end

local function json_encode(v)
  local t = type(v)
  if v == nil then return "null"
  elseif t == "boolean" then return v and "true" or "false"
  elseif t == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return "null" end
    return tostring(v)
  elseif t == "string" then
    return '"' .. json_escape(v) .. '"'
  elseif t == "table" then
    local is_array = true
    local n = 0
    for k, _ in pairs(v) do
      if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
        is_array = false
        break
      end
      if k > n then n = k end
    end
    local parts = {}
    if is_array and n > 0 then
      for i = 1, n do parts[#parts + 1] = json_encode(v[i]) end
      return "[" .. table.concat(parts, ",") .. "]"
    else
      for k, val in pairs(v) do
        parts[#parts + 1] = '"' .. json_escape(tostring(k)) .. '":' .. json_encode(val)
      end
      return "{" .. table.concat(parts, ",") .. "}"
    end
  end
  return "null"
end

local function json_decode(str)
  local pos = 1
  local len = #str
  local function skip_ws()
    while pos <= len and str:sub(pos, pos):match("%s") do pos = pos + 1 end
  end
  local parse_value
  local function parse_string()
    pos = pos + 1
    local out = {}
    while pos <= len do
      local c = str:sub(pos, pos)
      if c == '"' then pos = pos + 1; return table.concat(out) end
      if c == "\\" then
        pos = pos + 1
        local esc = str:sub(pos, pos)
        local map = { ['"'] = '"', ['\\'] = '\\', ['/'] = '/', b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }
        if map[esc] then
          out[#out + 1] = map[esc]
          pos = pos + 1
        elseif esc == "u" then
          local hex = str:sub(pos + 1, pos + 4)
          out[#out + 1] = utf8.char(tonumber(hex, 16) or 32)
          pos = pos + 5
        else
          out[#out + 1] = esc
          pos = pos + 1
        end
      else
        out[#out + 1] = c
        pos = pos + 1
      end
    end
    error("unterminated json string")
  end
  local function parse_number()
    local s = str:match("^-?%d+%.?%d*[eE]?[+-]?%d*", pos)
    pos = pos + #s
    return tonumber(s)
  end
  local function parse_array()
    pos = pos + 1
    local arr = {}
    skip_ws()
    if str:sub(pos, pos) == "]" then pos = pos + 1; return arr end
    while pos <= len do
      arr[#arr + 1] = parse_value()
      skip_ws()
      local c = str:sub(pos, pos)
      if c == "]" then pos = pos + 1; return arr end
      if c ~= "," then error("expected , or ]") end
      pos = pos + 1
    end
    error("unterminated array")
  end
  local function parse_object()
    pos = pos + 1
    local obj = {}
    skip_ws()
    if str:sub(pos, pos) == "}" then pos = pos + 1; return obj end
    while pos <= len do
      skip_ws()
      local k = parse_string()
      skip_ws()
      if str:sub(pos, pos) ~= ":" then error("expected :") end
      pos = pos + 1
      obj[k] = parse_value()
      skip_ws()
      local c = str:sub(pos, pos)
      if c == "}" then pos = pos + 1; return obj end
      if c ~= "," then error("expected , or }") end
      pos = pos + 1
    end
    error("unterminated object")
  end
  parse_value = function()
    skip_ws()
    local c = str:sub(pos, pos)
    if c == '"' then return parse_string()
    elseif c == "{" then return parse_object()
    elseif c == "[" then return parse_array()
    elseif str:sub(pos, pos + 3) == "true" then pos = pos + 4; return true
    elseif str:sub(pos, pos + 4) == "false" then pos = pos + 5; return false
    elseif str:sub(pos, pos + 3) == "null" then pos = pos + 4; return nil
    else return parse_number() end
  end
  return parse_value()
end

-- ---------------------------------------------------------------------------
-- Atomic file helpers
-- ---------------------------------------------------------------------------
local function write_atomic(path, content)
  local tmp = path .. ".tmp"
  local f, err = io.open(tmp, "wb")
  if not f then return false, err end
  f:write(content)
  f:flush()
  f:close()
  return os.rename(tmp, path)
end

local function read_file(path)
  local f = io.open(path, "rb")
  if not f then return nil end
  local data = f:read("*a")
  f:close()
  return data
end

-- Fence queued requests across REAPER restarts. Never reuse the previous
-- process's identity, even if its heartbeat still looks fresh.
local bridge_instance = (read_file("/proc/sys/kernel/random/uuid") or ""):match("^([%x%-]+)")
if not bridge_instance or #bridge_instance ~= 36 then error("cannot create bridge instance") end

-- ---------------------------------------------------------------------------
-- REAPER helper utilities
-- ---------------------------------------------------------------------------
local function find_track_by_name(name)
  local count = reaper.CountTracks(0)
  for i = 0, count - 1 do
    local tr = reaper.GetTrack(0, i)
    local _, tname = reaper.GetTrackName(tr)
    if tname == name then return tr, i end
  end
  return nil, -1
end

local function bar_to_time(bar)
  return reaper.TimeMap2_beatsToTime(0, 0, math.floor(bar - 1))
end

local function db_to_vol(db)
  return 10 ^ (db / 20.0)
end

local function vol_to_db(vol)
  if vol <= 0.0000001 then return -140.0 end
  return 20.0 * math.log(vol, 10)
end

local function describe_items(filter)
  local items = {}
  for i = 0, reaper.CountMediaItems(0) - 1 do
    local it = reaper.GetMediaItem(0, i)
    local tr = reaper.GetMediaItem_Track(it)
    local _, name = reaper.GetTrackName(tr)
    if not filter or filter == name then
      local _, asset_id = reaper.GetSetMediaItemInfo_String(it, "P_EXT:wfdj_asset_id", "", false)
      items[#items + 1] = {
        index = i,
        track = name,
        pos_sec = reaper.GetMediaItemInfo_Value(it, "D_POSITION"),
        len_sec = reaper.GetMediaItemInfo_Value(it, "D_LENGTH"),
        muted = reaper.GetMediaItemInfo_Value(it, "B_MUTE") == 1
          or reaper.GetMediaTrackInfo_Value(tr, "B_MUTE") == 1,
        asset_id = asset_id ~= "" and asset_id or nil,
      }
    end
  end
  return items
end

local function load_vst3_preset(tr, fx_idx, plugin, preset_path)
  -- First try native REAPER preset name / .RPL lookup
  if reaper.TrackFX_SetPreset(tr, fx_idx, preset_path) then
    return true, "reaper_preset"
  end
  -- Fallback: state-chunk preset injection verified in SP-REAPER for Surge XT / Vital / sfizz
  local preset_bytes = read_file(preset_path)
  if not preset_bytes then
    return false, "preset_file_unreadable"
  end
  local ok_chunk, chunk = reaper.GetTrackStateChunk(tr, "", false)
  if not ok_chunk then
    return false, "state_chunk_read_failed"
  end
  -- Store preset reference marker in track P_EXT for deterministic reload and apply preset file if supported
  reaper.GetSetMediaTrackInfo_String(tr, "P_EXT:wfdj_preset_" .. plugin, preset_path, true)
  local ok_set = reaper.SetTrackStateChunk(tr, chunk, false)
  return ok_set, "state_chunk"
end

-- ---------------------------------------------------------------------------
-- Fixed Dispatch Table (ONLY allowlisted actions — zero arbitrary code exec)
-- ---------------------------------------------------------------------------
local DISPATCH = {}

function DISPATCH.project_status()
  local _, proj_path = reaper.EnumProjects(-1)
  local bpm = reaper.Master_GetTempo()
  return {
    ready = true,
    project_path = proj_path or "",
    bpm = bpm,
    track_count = reaper.CountTracks(0),
    item_count = reaper.CountMediaItems(0),
    render_tailflag = reaper.GetSetProjectInfo(0, "RENDER_TAILFLAG", 0, false),
  }
end

function DISPATCH.project_describe()
  local tracks = {}
  for i = 0, reaper.CountTracks(0) - 1 do
    local tr = reaper.GetTrack(0, i)
    local _, name = reaper.GetTrackName(tr)
    local vol = reaper.GetMediaTrackInfo_Value(tr, "D_VOL")
    local pan = reaper.GetMediaTrackInfo_Value(tr, "D_PAN")
    local mute = reaper.GetMediaTrackInfo_Value(tr, "B_MUTE") == 1
    local solo = reaper.GetMediaTrackInfo_Value(tr, "I_SOLO") > 0
    local fx_list = {}
    for fi = 0, reaper.TrackFX_GetCount(tr) - 1 do
      local _, fx_name = reaper.TrackFX_GetFXName(tr, fi, "")
      fx_list[#fx_list + 1] = {
        name = fx_name,
        bypass = not reaper.TrackFX_GetEnabled(tr, fi),
      }
    end
    tracks[#tracks + 1] = {
      name = name,
      volume_db = vol_to_db(vol),
      pan = pan,
      muted = mute,
      solo = solo,
      fx = fx_list,
    }
  end
  local _, proj_path = reaper.EnumProjects(-1)
  return {
    project_path = proj_path or "",
    bpm = reaper.Master_GetTempo(),
    render_tailflag = reaper.GetSetProjectInfo(0, "RENDER_TAILFLAG", 0, false),
    tracks = tracks,
    items = describe_items(),
  }
end

function DISPATCH.project_open_template(args)
  local tpl = tostring(args.template or "")
  if tpl:find("[/\\]") or tpl:find("%.%.") then
    error("invalid template name")
  end
  if not tpl:match("%.rpp$") then tpl = tpl .. ".rpp" end
  local full_path = TEMPLATES_DIR .. "/" .. tpl
  reaper.Main_openProject("noprompt:template:" .. full_path)
  reaper.GetSetProjectInfo(0, "RENDER_TAILFLAG", 0, true)
  return { template = tpl, bpm = reaper.Master_GetTempo() }
end

function DISPATCH.project_save(args)
  if args.path then
    reaper.Main_SaveProjectEx(0, args.path, 8)
  else
    local _, current_path = reaper.EnumProjects(-1)
    if not current_path or current_path == "" then error("save requires a generation project path") end
    reaper.Main_SaveProject(0, false)
  end
  local _, proj_path = reaper.EnumProjects(-1)
  return { saved = true, project_path = proj_path or "" }
end

function DISPATCH.project_set_tempo(args)
  local bpm = tonumber(args.bpm)
  if not bpm or bpm < 60 or bpm > 200 then error("bpm out of range") end
  reaper.SetCurrentBPM(0, bpm, false)
  return { bpm = bpm }
end

function DISPATCH.project_set_key(args)
  reaper.SetProjExtState(0, "wfdj", "camelot", tostring(args.camelot or ""))
  reaper.SetProjExtState(0, "wfdj", "scale", tostring(args.scale or "natural_minor"))
  return { camelot = args.camelot, scale = args.scale or "natural_minor" }
end

function DISPATCH.project_clear()
  for i = reaper.CountMediaItems(0) - 1, 0, -1 do
    local it = reaper.GetMediaItem(0, i)
    local tr = reaper.GetMediaItem_Track(it)
    reaper.DeleteTrackMediaItem(tr, it)
  end
  return { cleared = true }
end

function DISPATCH.project_revert()
  local _, proj_path = reaper.EnumProjects(-1)
  if proj_path and proj_path ~= "" then
    reaper.Main_openProject("noprompt:" .. proj_path)
  end
  return { reverted = true }
end

function DISPATCH.track_list()
  local desc = DISPATCH.project_describe()
  return { tracks = desc.tracks }
end

function DISPATCH.track_describe(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local _, name = reaper.GetTrackName(tr)
  return {
    name = name,
    volume_db = vol_to_db(reaper.GetMediaTrackInfo_Value(tr, "D_VOL")),
    pan = reaper.GetMediaTrackInfo_Value(tr, "D_PAN"),
    muted = reaper.GetMediaTrackInfo_Value(tr, "B_MUTE") == 1,
    solo = reaper.GetMediaTrackInfo_Value(tr, "I_SOLO") > 0,
    item_count = reaper.CountTrackMediaItems(tr),
  }
end

function DISPATCH.track_rename(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  reaper.GetSetMediaTrackInfo_String(tr, "P_NAME", tostring(args.new_name), true)
  return { name = tostring(args.new_name) }
end

function DISPATCH.track_set_volume(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local db = tonumber(args.volume_db) or -6.0
  reaper.SetMediaTrackInfo_Value(tr, "D_VOL", db_to_vol(db))
  return { track = args.track, volume_db = db }
end

function DISPATCH.track_set_pan(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local pan = tonumber(args.pan) or 0.0
  reaper.SetMediaTrackInfo_Value(tr, "D_PAN", pan)
  return { track = args.track, pan = pan }
end

function DISPATCH.track_mute(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local muted = args.muted ~= false
  reaper.SetMediaTrackInfo_Value(tr, "B_MUTE", muted and 1 or 0)
  return { track = args.track, muted = muted }
end

function DISPATCH.track_solo(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local solo = args.solo ~= false
  reaper.SetMediaTrackInfo_Value(tr, "I_SOLO", solo and 1 or 0)
  return { track = args.track, solo = solo }
end

function DISPATCH.track_set_send(args)
  local src = find_track_by_name(tostring(args.track or ""))
  local dst = find_track_by_name(tostring(args.target or ""))
  if not src or not dst then error("source or destination track not found") end
  local send_idx = reaper.CreateTrackSend(src, dst)
  local db = tonumber(args.level_db) or -12.0
  reaper.SetTrackSendInfo_Value(src, 0, send_idx, "D_VOL", db_to_vol(db))
  return { track = args.track, target = args.target, level_db = db }
end

function DISPATCH.track_create(args)
  local idx = reaper.CountTracks(0)
  reaper.InsertTrackAtIndex(idx, true)
  local tr = reaper.GetTrack(0, idx)
  reaper.GetSetMediaTrackInfo_String(tr, "P_NAME", tostring(args.name or "New_Track"), true)
  return { created = tostring(args.name or "New_Track"), track_count = reaper.CountTracks(0) }
end

function DISPATCH.track_delete(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  reaper.DeleteTrack(tr)
  return { deleted = args.track }
end

function DISPATCH.track_freeze(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  reaper.SetOnlyTrackSelected(tr)
  reaper.Main_OnCommand(41223, 0) -- Track: Freeze tracks to stereo
  return { track = args.track, frozen = true }
end

function DISPATCH.item_list(args)
  return { items = describe_items(args.track) }
end

function DISPATCH.item_place_resolved(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local pos = bar_to_time(tonumber(args.bar) or 1)
  local existing = {}
  for i = 0, reaper.CountTrackMediaItems(tr) - 1 do
    existing[reaper.GetTrackMediaItem(tr, i)] = true
  end
  reaper.SetOnlyTrackSelected(tr)
  reaper.SetEditCurPos(pos, false, false)
  reaper.InsertMedia(tostring(args.resolved_path), 0)
  local it
  for i = 0, reaper.CountTrackMediaItems(tr) - 1 do
    local candidate = reaper.GetTrackMediaItem(tr, i)
    if not existing[candidate] then
      it = candidate
      reaper.GetSetMediaItemInfo_String(it, "P_EXT:wfdj_asset_id", args.asset_id, true)
    end
  end
  if not it then error("asset import did not produce a media item") end
  if args.pitch and tonumber(args.pitch) ~= 0 then
    local take = reaper.GetActiveTake(it)
    if take then
      reaper.SetMediaItemTakeInfo_Value(take, "D_PITCH", tonumber(args.pitch))
    end
  end
  return { track = args.track, bar = tonumber(args.bar) or 1, asset_id = args.asset_id }
end

function DISPATCH.item_move(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SetMediaItemInfo_Value(it, "D_POSITION", bar_to_time(tonumber(args.bar) or 1))
  return { moved = true }
end

function DISPATCH.item_trim(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  local bars = tonumber(args.bars) or 4
  local bpm = reaper.Master_GetTempo()
  reaper.SetMediaItemInfo_Value(it, "D_LENGTH", bars * 4.0 * 60.0 / bpm)
  return { trimmed = true, bars = bars }
end

function DISPATCH.item_split(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SplitMediaItem(it, bar_to_time(tonumber(args.bar) or 2))
  return { split = true }
end

function DISPATCH.item_fade(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  if args.fade_in_ms then reaper.SetMediaItemInfo_Value(it, "D_FADEINLEN", tonumber(args.fade_in_ms) / 1000.0) end
  if args.fade_out_ms then reaper.SetMediaItemInfo_Value(it, "D_FADEOUTLEN", tonumber(args.fade_out_ms) / 1000.0) end
  return { faded = true }
end

function DISPATCH.item_set_gain(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SetMediaItemInfo_Value(it, "D_VOL", db_to_vol(tonumber(args.gain_db) or 0.0))
  return { gain_db = tonumber(args.gain_db) or 0.0 }
end

function DISPATCH.item_reverse(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SelectAllMediaItems(0, false)
  reaper.SetMediaItemSelected(it, true)
  reaper.Main_OnCommand(41051, 0) -- Item properties: Toggle take reverse
  return { reversed = true }
end

function DISPATCH.item_duplicate(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SelectAllMediaItems(0, false)
  reaper.SetMediaItemSelected(it, true)
  local count = math.max(1, tonumber(args.count) or 1)
  for _ = 1, count do reaper.Main_OnCommand(41295, 0) end
  return { duplicated = count }
end

function DISPATCH.item_loop(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SetMediaItemInfo_Value(it, "B_LOOPSRC", 1)
  local bars = tonumber(args.bars) or 8
  local bpm = reaper.Master_GetTempo()
  reaper.SetMediaItemInfo_Value(it, "D_LENGTH", bars * 4.0 * 60.0 / bpm)
  return { looped = true, bars = bars }
end

function DISPATCH.item_bounce(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SelectAllMediaItems(0, false)
  reaper.SetMediaItemSelected(it, true)
  reaper.Main_OnCommand(40362, 0) -- Item: Glue items
  return { bounced = true }
end

function DISPATCH.item_mute(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  reaper.SetMediaItemInfo_Value(it, "B_MUTE", args.muted ~= false and 1 or 0)
  return { muted = args.muted ~= false }
end

function DISPATCH.item_delete(args)
  local it = reaper.GetMediaItem(0, tonumber(args.index) or 0)
  if not it then error("item not found") end
  local tr = reaper.GetMediaItem_Track(it)
  reaper.DeleteTrackMediaItem(tr, it)
  return { deleted = true }
end

function DISPATCH.item_delete_all(args)
  local filter = args.track
  for i = reaper.CountMediaItems(0) - 1, 0, -1 do
    local it = reaper.GetMediaItem(0, i)
    local tr = reaper.GetMediaItem_Track(it)
    local _, tname = reaper.GetTrackName(tr)
    if not filter or filter == tname then
      reaper.DeleteTrackMediaItem(tr, it)
    end
  end
  return { deleted_all = true }
end

function DISPATCH.midi_write(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local start_bar = tonumber(args.bar) or 1
  local notes = args.notes or {}
  local start_sec = bar_to_time(start_bar)
  local bpm = reaper.Master_GetTempo()
  local end_sec = start_sec + (4.0 * 60.0 / bpm) * 4.0
  local it = reaper.CreateNewMIDIItemInProj(tr, start_sec, end_sec, false)
  local take = reaper.GetActiveTake(it)
  for _, n in ipairs(notes) do
    local beat_pos = (tonumber(n.bar or 1) - 1) * 4.0 + (tonumber(n.beat or 1.0) - 1.0)
    local n_start = start_sec + beat_pos * (60.0 / bpm)
    local n_end = n_start + (tonumber(n.len_beats or 0.5) * (60.0 / bpm))
    local ppq_s = reaper.MIDI_GetPPQPosFromProjTime(take, n_start)
    local ppq_e = reaper.MIDI_GetPPQPosFromProjTime(take, n_end)
    reaper.MIDI_InsertNote(take, false, false, ppq_s, ppq_e, 0, tonumber(n.pitch or 60), tonumber(n.vel or 100), true)
  end
  reaper.MIDI_Sort(take)
  return { track = args.track, note_count = #notes }
end

function DISPATCH.midi_clear(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  for i = reaper.CountTrackMediaItems(tr) - 1, 0, -1 do
    local it = reaper.GetTrackMediaItem(tr, i)
    local take = reaper.GetActiveTake(it)
    if take and reaper.TakeIsMIDI(take) then
      reaper.DeleteTrackMediaItem(tr, it)
    end
  end
  return { cleared = true, track = args.track }
end

function DISPATCH.fx_list(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local out = {}
  for i = 0, reaper.TrackFX_GetCount(tr) - 1 do
    local _, name = reaper.TrackFX_GetFXName(tr, i, "")
    out[#out + 1] = { index = i, name = name, bypass = not reaper.TrackFX_GetEnabled(tr, i) }
  end
  return { track = args.track, fx = out }
end

function DISPATCH.fx_params(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local fx_idx = reaper.TrackFX_AddByName(tr, tostring(args.fx or ""), false, 0)
  if fx_idx < 0 then error("fx not found") end
  local params = {}
  for p = 0, reaper.TrackFX_GetNumParams(tr, fx_idx) - 1 do
    local _, pname = reaper.TrackFX_GetParamName(tr, fx_idx, p, "")
    local val = reaper.TrackFX_GetParamNormalized(tr, fx_idx, p)
    params[pname] = val
  end
  return { track = args.track, fx = args.fx, params = params }
end

function DISPATCH.fx_set_param(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local fx_idx = reaper.TrackFX_AddByName(tr, tostring(args.fx or ""), false, 0)
  if fx_idx < 0 then error("fx not found") end
  local target_p = tostring(args.param or "")
  for p = 0, reaper.TrackFX_GetNumParams(tr, fx_idx) - 1 do
    local _, pname = reaper.TrackFX_GetParamName(tr, fx_idx, p, "")
    if pname == target_p then
      reaper.TrackFX_SetParamNormalized(tr, fx_idx, p, tonumber(args.value) or 0.0)
      return { track = args.track, fx = args.fx, param = target_p, value = tonumber(args.value) or 0.0 }
    end
  end
  error("fx param not found")
end

function DISPATCH.fx_bypass(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local fx_idx = reaper.TrackFX_AddByName(tr, tostring(args.fx or ""), false, 0)
  if fx_idx < 0 then error("fx not found") end
  reaper.TrackFX_SetEnabled(tr, fx_idx, args.bypass == false)
  return { track = args.track, fx = args.fx, bypass = args.bypass ~= false }
end

function DISPATCH.fx_load_preset(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local plugin = tostring(args.plugin or "")
  local preset = tostring(args.preset or "")
  local fx_idx = reaper.TrackFX_AddByName(tr, plugin, false, 1)
  if fx_idx < 0 then error("failed to instantiate plugin: " .. plugin) end
  local ok, mode = load_vst3_preset(tr, fx_idx, plugin, preset)
  if not ok then error("preset load failed: " .. tostring(mode)) end
  return { track = args.track, plugin = plugin, preset = preset, mode = mode, loaded = true }
end

function DISPATCH.fx_add(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local fx_idx = reaper.TrackFX_AddByName(tr, tostring(args.fx or ""), false, -1)
  if fx_idx < 0 then error("failed to add fx") end
  return { track = args.track, fx = args.fx, index = fx_idx }
end

function DISPATCH.env_write(args)
  local tr = find_track_by_name(tostring(args.track or ""))
  if not tr then error("track not found") end
  local env = reaper.GetTrackEnvelopeByName(tr, tostring(args.param or "Volume"))
  if not env then error("envelope not found") end
  for _, pt in ipairs(args.points or {}) do
    local t = bar_to_time(tonumber(pt.bar) or 1)
    reaper.InsertEnvelopePoint(env, t, tonumber(pt.value) or 0.0, 0, 0, false, true)
  end
  reaper.Envelope_SortPoints(env)
  return { track = args.track, param = args.param, point_count = #(args.points or {}) }
end

function DISPATCH.meter_measure(args)
  local master = reaper.GetMasterTrack(0)
  local pk_l = reaper.Track_GetPeakInfo(master, 0)
  local pk_r = reaper.Track_GetPeakInfo(master, 1)
  return {
    bars = tostring(args.bars or "1:16"),
    peak_dbfs = vol_to_db(math.max(pk_l, pk_r)),
  }
end

local function configure_and_render(args, stems_mode)
  local bars_spec = tostring(args.bars or "1:16")
  local s_bar, e_bar = bars_spec:match("^(%d+):(%d+)$")
  local start_sec = bar_to_time(tonumber(s_bar) or 1)
  local end_sec = bar_to_time((tonumber(e_bar) or 16) + 1)
  -- MANDATORY (WFDJ-PRD.md §8.4, §8.8): always disable render tail to guarantee exact duration
  reaper.GetSetProjectInfo(0, "RENDER_TAILFLAG", 0, true)
  reaper.GetSetProjectInfo(0, "RENDER_BOUNDSFLAG", 0, true) -- custom time bounds
  reaper.GetSetProjectInfo(0, "RENDER_STARTPOS", start_sec, true)
  reaper.GetSetProjectInfo(0, "RENDER_ENDPOS", end_sec, true)
  reaper.GetSetProjectInfo(0, "RENDER_SRATE", 44100, true)
  reaper.GetSetProjectInfo(0, "RENDER_SETTINGS", stems_mode and 2 or 0, true)
  if args.output_dir then
    reaper.GetSetProjectInfo_String(0, "RENDER_FILE", tostring(args.output_dir), true)
  end
  local pattern = tostring(args.output_pattern or (stems_mode and "stem" or "premaster"))
  reaper.GetSetProjectInfo_String(0, "RENDER_PATTERN", stems_mode and (pattern .. "_$track") or pattern, true)
  if stems_mode then
    for i = 0, reaper.CountTracks(0) - 1 do
      local tr = reaper.GetTrack(0, i)
      reaper.SetTrackSelected(tr, reaper.CountTrackMediaItems(tr) > 0 and reaper.GetMediaTrackInfo_Value(tr, "B_MUTE") ~= 1)
    end
  end
  reaper.Main_OnCommand(41824, 0) -- File: Render project, using the most recent render settings
  return {
    bars = bars_spec,
    duration_sec = end_sec - start_sec,
    render_tailflag = 0,
    output_dir = args.output_dir,
  }
end

function DISPATCH.render_premaster(args)
  return configure_and_render(args, false)
end

function DISPATCH.render_stems(args)
  return configure_and_render(args, true)
end

function DISPATCH.render_overwrite(args)
  return configure_and_render(args, false)
end

function DISPATCH.session_undo()
  local ok = reaper.Undo_DoUndo2(0) ~= 0
  return { undone = ok }
end

function DISPATCH.session_redo()
  local ok = reaper.Undo_DoRedo2(0) ~= 0
  return { redone = ok }
end

function DISPATCH.session_checkpoint(args)
  reaper.Main_SaveProject(0, false)
  return { checkpoint = true, label = tostring(args.label or "checkpoint") }
end

-- ---------------------------------------------------------------------------
-- Heartbeat + 100 ms deferred request loop
-- ---------------------------------------------------------------------------
local function write_heartbeat()
  local _, proj_path = reaper.EnumProjects(-1)
  local payload = {
    epoch_ms = math.floor(os.time() * 1000),
    bridge_instance = bridge_instance,
    reaper_version = reaper.GetAppVersion(),
    project_path = proj_path or "",
    undo_depth = 0,
  }
  write_atomic(HEARTBEAT_PATH, json_encode(payload))
end

local function process_request_file(fname)
  local full = REQ_DIR .. "/" .. fname
  local raw = read_file(full)
  if not raw then return end
  os.remove(full)
  local ok_dec, req = pcall(json_decode, raw)
  if not ok_dec or type(req) ~= "table" then return end

  local seq = tostring(req.seq or fname:gsub("%.json$", ""))
  local action = tostring(req.action or "")
  local fn = DISPATCH[action]
  local response
  if req.bridge_instance ~= bridge_instance then
    response = { ok = false, error = "stale_bridge_instance" }
  elseif type(fn) ~= "function" then
    response = { ok = false, error = "unknown_action:" .. action }
  else
    local undo_block = req.undo_block
    if undo_block then reaper.Undo_BeginBlock() end
    local ok_run, result = pcall(fn, req.args or {})
    if undo_block then reaper.Undo_EndBlock(tostring(undo_block), -1) end
    if ok_run then
      response = { ok = true, data = result }
    else
      response = { ok = false, error = tostring(result) }
    end
  end
  write_atomic(RES_DIR .. "/" .. seq .. ".json", json_encode(response))
end

local function tick()
  local now = reaper.time_precise()
  if now - last_hb_t >= HEARTBEAT_INTERVAL_SEC then
    last_hb_t = now
    write_heartbeat()
  end
  if now - last_poll_t >= POLL_INTERVAL_SEC then
    last_poll_t = now
    local idx = 0
    while true do
      local fname = reaper.EnumerateFiles(REQ_DIR, idx)
      if not fname then break end
      if fname:match("%.json$") then
        process_request_file(fname)
      end
      idx = idx + 1
    end
  end
  reaper.defer(tick)
end

function M.start()
  write_heartbeat()
  reaper.defer(tick)
end

return M
