# Safety

- Every harness mutation must be one undo step; prefer `session undo` over manual repair.  
- Destructive tools (`delete`, `render overwrite`, `execute_lua`) require **Jev tool-call-gate** allow or human ask.  
- Respect `commercial_track` on generations — research tools never silently become release masters.  
- Do not overwrite Drive paths without a new versioned filename.  
- If bridge heartbeat is stale, **stop mutating** and surface `#wfdj-ops`.
