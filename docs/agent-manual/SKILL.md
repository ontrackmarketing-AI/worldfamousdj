---
name: reaper-harness
description: REAPER skill for DeepSeek Harness (dsh) music agent. Tools via cli-anything-reaper/MCP. Inspect before mutate; always --json; undo every mistake.
---

# REAPER harness skill

## When to use

Making or mixing music in World Famous DJ sessions: tracks, MIDI, FX, import library assets, render candidates.

## How to call

Prefer tools bound by the runtime. Equivalent CLI shape:

```bash
cli-anything-reaper --json <group> <command> [flags]
```

Always pass `--json`. Parse `ok` / `error` fields before continuing.

## Command groups (MVP target)

| Group | Intent |
| --- | --- |
| `project` | status, open, save, describe |
| `track` | list, create, rename, color, volume, mute, solo |
| `midi` | create item, write notes, clear (after theory filter) |
| `audio` | import media, place item, split |
| `fx` | list available, add, set param, bypass |
| `render` | time selection / project / stems |
| `session` | undo, redo, heartbeat |

## Mandatory workflow

1. `project status` / `describe` — inspect.  
2. Plan against WFDJ Agent Manual + hard `rules`.  
3. Mutate in small steps; verify with `list` / `describe`.  
4. `render` → verify loudness targets.  
5. On error → `undo` or follow `08-failure-recovery.md`.

## Do not

- Click the REAPER GUI.  
- Call arbitrary Lua unless gated and logged.  
- Write MIDI that fails theory checks.  
- Leave the GPU session idle after render (idle watchdog still applies).
