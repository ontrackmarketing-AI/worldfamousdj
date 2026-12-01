# WFDJ Agent Manual (REAPER / Bass-Music Studio)

**Audience:** Qwen3.8-27B music agent (`dsh` profile **WFDJ Music**) + ops engineers reviewing agent runs.
**Authoritative Spec:** `WFDJ-PRD.md` v2.1 (§4.5, §8.3–§8.10) · `contracts/reaper-cli.schema.json`.
**Single Entry Point:** Operate REAPER **exclusively** through `wfdj-reaper --json <group> <verb> [flags]` (backed by `wfdj-reaper-proxy` on `/run/wfdj-proxy/mcp.sock`). Never invent GUI clicks, filesystem paths, or Lua scripts.

## Prompt Assembly Load Order

1. `SKILL.md` — single tool contract, exit codes, budgets, mandatory loop, do-not list.
2. `00-safety.md` (`reaper.safety`) — gated verbs, fail-closed policy, undo rule, `<data>` untrusted text rule, commercial-track enforcement, `bridge_down` stop rule.
3. Plan-selected chapters (`01`–`09`, ≤ 6,000 tokens total):
   - `01-session-bootstrap.md` (`reaper.bootstrap`)
   - `02-inspect.md` (`reaper.inspect`)
   - `03-tracks-and-routing.md` (`reaper.routing`)
   - `04-midi-and-harmony.md` (`reaper.midi_harmony`)
   - `05-audio-and-library.md` (`reaper.library_import`)
   - `06-fx-and-mix.md` (`reaper.fx_mix`)
   - `07-render-and-loudness.md` (`reaper.render_loudness`)
   - `08-failure-recovery.md` (`reaper.recovery`)
   - `09-wfdj-workflows.md` (`reaper.mashup_drop`, `reaper.gear2_arrangement`, `reaper.sound_edit`)
4. `cheatsheet.json` — auto-generated 52-verb reference from `pod/wfdj_pod/reaper_proxy.py`.

## Sync Direction

Git (`docs/agent-manual/*.md`) is the sole source of truth. `sync-playbooks` hashes each chapter and upserts `playbooks` in Neon (queueing `embed_entity`); the pod image copies these exact files read-only into `/studio/manuals`.
