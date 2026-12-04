-- Run only in a disposable REAPER instance created by probe-reaper-vst3.sh.
local output = assert(os.getenv('WFDJ_REAPER_PROBE_OUTPUT'))
local include_vital = os.getenv('WFDJ_REAPER_PROBE_VITAL') == '1'
local wanted = {
  { label = 'Surge XT', terms = {'surge xt'} },
  { label = 'sfizz', terms = {'sfizz'} },
  { label = 'LSP multiband compressor', terms = {'lsp', 'multiband compressor'} },
  { label = 'LSP limiter', terms = {'lsp', 'limiter'} },
  { label = 'Airwindows Consolidated', terms = {'airwindows consolidated'} },
}
if include_vital then wanted[#wanted + 1] = { label = 'Vital', terms = {'vital'} } end

local installed = {}
for i = 0, 100000 do
  local ok, name = reaper.EnumInstalledFX(i)
  if not ok then break end
  if name:lower():find('vst3', 1, true) then installed[#installed + 1] = name end
end
local f = assert(io.open(output .. '.partial', 'w'))
for _, name in ipairs(installed) do f:write('SCANNED\t', name, '\n') end
reaper.InsertTrackAtIndex(0, false)
local track = reaper.GetTrack(0, 0)
local failed = false
for _, expected in ipairs(wanted) do
  local match
  for _, name in ipairs(installed) do
    local lower, all = name:lower(), true
    for _, term in ipairs(expected.terms) do
      if not lower:find(term, 1, true) then all = false; break end
    end
    if all then match = name; break end
  end
  local index = match and reaper.TrackFX_AddByName(track, match, false, -1) or -1
  if index < 0 then failed = true end
  f:write(index >= 0 and 'PASS\t' or 'FAIL\t', expected.label, '\t', match or 'not scanned', '\n')
  f:flush()
  if index >= 0 then reaper.TrackFX_Delete(track, index) end
end
f:write(failed and 'RESULT\tFAIL\n' or 'RESULT\tPASS\n')
f:close()
assert(os.rename(output .. '.partial', output))
reaper.Main_OnCommand(40004, 0)
