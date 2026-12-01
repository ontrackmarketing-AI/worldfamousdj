# Failure recovery (stub)

| Symptom | Action |
| --- | --- |
| Bridge heartbeat missing | Stop tools; alert ops; restart bridge/REAPER |
| Render failed | Read JSON error; fix path/FX; retry once; then Slack |
| Bad edit | `session undo` until describe looks right |
| Tool denied by Jev | Do not retry same call; ask Slack or revise plan |
