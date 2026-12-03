# World Famous DJ (WFDJ) — 10-NotebookLM, Google Drive & `pgvector` Master Architecture

**Google Drive Account:** `bryson@heliumsolutions.io` (`AGY_ACCOUNT=bryson@heliumsolutions.io`)
**Shared Drive:** `worldfamousdj` (`0ACbnog90ZkT0Uk9PVA`)
**Knowledge Root:** `kowledge` (`1OqVJHpNZ69UNAm2I-8X5WtJlHNKhdkZB`)
**NotebookLM Sources Folder:** `NotebookLM Sources` (`1vAW1Qz0ZlvrYBruYs7ZviUHOi1tf-vv5`)

---

## 10-NotebookLM Mapping (1:1 Mirror of Drive & `pgvector`)

| Notebook ID | NotebookLM Title & URL | Assigned Prompts | Gemini Drive Folder ID | ChatGPT Drive Folder ID |
| --- | --- | --- | --- | --- |
| **NB-01** | [`WFDJ 01 — Sound Physics, Acoustics & Loudness`](https://notebook.google.com/notebook/5a0b5482-b90a-4171-9686-6abac24584d1) | `KB-01`–`KB-04` | `18SPQPitsQIfceX6rnt6fHp1tcNoAF0Ir` | `1mL_Qzxfty2PJ7VLOboSmC68KHnbLcDS9` |
| **NB-02** | [`WFDJ 02 — Music Theory, Harmony & Groove`](https://notebook.google.com/notebook/49a80d50-18cf-4936-bc00-9f4faca129ec) | `KB-05`–`KB-09` | `1G7xUDyipfodW6z_qk_MtNcwqXaRSFstP` | `18vYZx7X66VZ7YddLe-ZLuvlDAVRU1nrf` |
| **NB-03** | [`WFDJ 03 — Synthesis, Bass & Drum Sound Design`](https://notebook.google.com/notebook/6c658a4b-d312-4dca-8bb4-906728248f53) | `KB-10`–`KB-14` | `11UQTUec71xCSp9xt81vizT9GLm2OUu3O` | `1itqhzI7RxhauXeiwAvU96x3LOOXICLGQ` |
| **NB-04** | [`WFDJ 04 — Mashups, Vocals & Mixing 2 Songs Cleanly`](https://notebook.google.com/notebook/c2dd73eb-7ec7-4beb-98a9-8797879fc163) | `KB-15`–`KB-18` | `11j9ujIBT8xOKb4321QNgRm8LH1qPuy1Q` | `1pvC9DRr10tHzqpwKHriMXMr3LgWGo8Hm` |
| **NB-05** | [`WFDJ 05 — Mixing Engineering, Arrangement & Mastering`](https://notebook.google.com/notebook/49a79554-7bf2-45eb-ae03-51f06dd9cd7c) | `KB-19`–`KB-22` | `19VSlA5s_iWPNO2877X3FX8SF_sTShOL-` | `1uzQeg5QpgtmxoZ8dGNzRoDf68h--Dlaf` |
| **NB-06** | [`WFDJ 06 — Genre Blueprints (House, Dubstep, Riddim, Mashup)`](https://notebook.google.com/notebook/0ae6ec99-7cde-4132-9449-7d6768a05fe5) | `KB-23`–`KB-28` | `18SlyaU4JNGhkSh2mkB9EWgyiSRJAR2s4` | `12vmLJ9lK1K97hULplUNSqRXAAVba0Qwd` |
| **NB-07** | [`WFDJ 07 — Viral Short-Form, Official Sounds & Rights`](https://notebook.google.com/notebook/2288add7-d810-4807-9d05-3a04a1614158) | `KB-29`–`KB-32` | `15pQf-E4AUgI9i7kdmJLvAwi2Okppmqf0` | `1kGbynLGbsalIFrs_1X-IkW6E1fuS24_q` |
| **NB-08** | [`WFDJ 08 — System Whitepapers: DAW, Plugins & Audio ML`](https://notebook.google.com/notebook/63cc0132-4292-4a7f-a37a-abe5b19fd57e) | `WP-01`–`WP-09` | `1__UBuSwrA8IafL9PG-w8UTBJj6L9--E9` | `12Xy5AvdUP_h1pWMwFIQri6OdNNbcntqF` |
| **NB-09** | [`WFDJ 09 — System Whitepapers: AI, RAG, Cloud & Ops`](https://notebook.google.com/notebook/36856d56-fa7e-4613-a505-6b676c74faf61) | `WP-10`–`WP-18` | `1gxRwIZPKZA3ROWXWDOq3p97FxUBcjLoO` | `1UklD7c9OTYg39cdtWsaunav_06rv3x3L` |
| **NB-10** | [`WFDJ 10 — Master Index & Executive Overview`](https://notebook.google.com/notebook/56933f3a-e7eb-4469-a5d2-26b6dcac3b35) | `WFDJ-PRD.md`, Review Brief, Agent Manual `00–09` | `1OqVJHpNZ69UNAm2I-8X5WtJlHNKhdkZB` | `1OqVJHpNZ69UNAm2I-8X5WtJlHNKhdkZB` |

---

## Repeatable 5-Step SOP Per Prompt (`KB-01..KB-32`, `WP-01..WP-18`)

1. **Run Deep Research** in both **Gemini Deep Research** and **ChatGPT Deep Research**.
2. **Gemini Export:** Click `Share & Export → Export to Docs` (auto-moved/renamed to `<ID> - <Title> [Gemini]` in its Pillar folder via `gdrive`) + `Share & Export → Export to Notebook` (into its assigned `WFDJ 0X` NotebookLM notebook) + `gdrive readonly export <docId> docs/<dir>/<ID>-<slug>.gemini.md --format md`.
3. **ChatGPT Export:** Download → `Export to Markdown` (strip `U+E200..U+E201` cite tokens → save `docs/<dir>/<ID>-<slug>.chatgpt.md` + upload/rename to `<ID> - <Title> [ChatGPT].md` in matching Drive Pillar folder) + 1-line normal-chat follow-up listing all cited source URLs.
4. **NotebookLM Sources:** Deduplicate & merge Gemini + ChatGPT URLs into `docs/knowledge-base/sources/<ID>-sources.md` + upload to `kowledge / NotebookLM Sources / <ID> - NotebookLM Sources.md`.
5. **Neon `pgvector` Ingestion:** Commit & push to `origin/main` → pull on `ttt-ci` → run `npm run sync:playbooks` so `wfdj-worker` embeds both `.gemini.md` and `.chatgpt.md` into `retrieval_documents`.

---

## Progress Tracker

- [x] `KB-01` — Gemini (`61.9 KB`) + ChatGPT (`28.6 KB`) + `114` unique NotebookLM URLs — Saved in Drive & Repo
- [ ] `KB-02` — Frequency Spectrum & Masking (`NB-01`)
- [ ] `KB-03` — Phase, Stereo & Mono Compatibility (`NB-01`)
- [ ] `KB-04` — Loudness, Dynamics & Translation (`NB-01`)
- [ ] `KB-05`–`KB-09` (`NB-02`)
- [ ] `KB-10`–`KB-14` (`NB-03`)
- [ ] `KB-15`–`KB-18` (`NB-04`)
- [ ] `KB-19`–`KB-22` (`NB-05`)
- [ ] `KB-23`–`KB-28` (`NB-06`)
- [ ] `KB-29`–`KB-32` (`NB-07`)
- [ ] `WP-01`–`WP-09` (`NB-08`)
- [ ] `WP-10`–`WP-18` (`NB-09`)
