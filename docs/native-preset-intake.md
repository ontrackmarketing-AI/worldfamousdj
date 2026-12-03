# Native synth preset intake

`index_surge.py` accepts a private JSON array manifest and native REAPER-loadable
`.vstpreset` files under `/studio/samples/presets`. It does not convert raw
`.fxp` or `.vital` patches. Prepare and validate each native state with the
pinned plugin and REAPER first, including an isolated load and render or state
check. Keep vendor and private state outside the repository and public CI.

Each manifest entry has `path` (relative to the selected preset root), `plugin`
(`Vital` or `Surge XT`), `sha256`, optional `name`, `source`, `licence_note`,
and `load_evidence` (a reference to the REAPER version and test evidence).
Set `human_cleared` to true for material cleared by an authorized person, or
`vendor_factory_assured` to true only for a documented factory preset covered
by the PRD's factory-preset assurance. The manifest is operator-controlled;
these fields record an assertion and the indexer does not independently prove
rights or execute REAPER. A hash binds the assertion to the file bytes.

Run `python pod/tools/index_surge.py --manifest /private/manifest.json --dry-run`
to inspect, then omit `--dry-run` with the music database connection configured.
The indexer rejects the entire manifest on an invalid entry. It retires obsolete
raw-format rows created by earlier versions of this indexer; it does not alter
other actors' assets. Existing native entries are not automatically revoked when
removed from a manifest; revoke those explicitly through the asset workflow.
