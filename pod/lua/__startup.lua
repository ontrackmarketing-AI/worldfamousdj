-- WFDJ REAPER Startup Script (__startup.lua)
-- Installed read-only into /home/reaperd/.config/REAPER/Scripts/__startup.lua
-- Starts the fixed-dispatch WFDJ bridge deferred loop.
-- Security (F-015 / F-016): ZERO dynamic code loading, ZERO shell calls, ZERO user paths.

local BRIDGE_SCRIPT_ID = "/opt/studio/lua/wfdj_bridge.lua"

local function wfdj_start_bridge()
  local ok, bridge_mod = pcall(require, "wfdj_bridge")
  if ok and type(bridge_mod) == "table" and type(bridge_mod.start) == "function" then
    bridge_mod.start()
    return
  end
  -- Fallback when REAPER invokes Scripts/__startup.lua directly: add /opt/studio/lua to package.path
  package.path = "/opt/studio/lua/?.lua;" .. package.path
  local ok2, bridge_mod2 = pcall(require, "wfdj_bridge")
  if ok2 and type(bridge_mod2) == "table" and type(bridge_mod2.start) == "function" then
    bridge_mod2.start()
  else
    reaper.ShowConsoleMsg("[WFDJ] ERROR: unable to start bridge from " .. BRIDGE_SCRIPT_ID .. "\n")
  end
end

wfdj_start_bridge()
