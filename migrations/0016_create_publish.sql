-- Forward migration 0016: planning, generations, decisions, rules, genre cards/bridges
-- (with L1-L4 bass-music & hard/soft rule seeds), owned elements, official sounds,
-- releases, clip_elements, posts, post_stat_snapshots, post_scores (WFDJ-PRD.md v2.1 §5.6)

-- ---------------------------------------------------------------------------
-- 1. Planning, generations, decision_log, decision_outcomes
-- ---------------------------------------------------------------------------

ALTER TABLE planning_sessions
  ADD COLUMN job_id               uuid REFERENCES jobs (id),
  ADD COLUMN brief_text           text,
  ADD COLUMN gear                 smallint CHECK (gear IN (1, 2)),
  ADD COLUMN is_exploration       boolean      NOT NULL DEFAULT false,
  ADD COLUMN experiment_id        uuid REFERENCES experiments (id),
  ADD COLUMN variant_id           uuid REFERENCES experiment_variants (id),
  ADD COLUMN retrieved_asset_ids  uuid[]       NOT NULL DEFAULT '{}',
  ADD COLUMN retrieved_lesson_ids uuid[]       NOT NULL DEFAULT '{}',
  ADD COLUMN goal_id              uuid REFERENCES goals (id),
  ADD COLUMN work_item_id         uuid REFERENCES work_items (id),
  ADD COLUMN plan                 jsonb,
  ADD COLUMN answerable_prob      numeric(4,3),
  ADD COLUMN jev_degraded         boolean      NOT NULL DEFAULT false,
  ADD CONSTRAINT planning_status_chk
    CHECK (status IN ('open', 'blocked_unanswerable', 'awaiting_confirm', 'planned', 'closed', 'cancelled'));

ALTER TABLE generations
  ADD COLUMN job_id               uuid REFERENCES jobs (id),
  ADD COLUMN parent_generation_id uuid REFERENCES generations (id),
  ADD COLUMN gear                 smallint CHECK (gear IN (1, 2)),
  ADD COLUMN template_rpp         text,
  ADD COLUMN project_uri          text,
  ADD COLUMN premaster_uri        text,
  ADD COLUMN master_club_uri      text,
  ADD COLUMN master_stream_uri    text,
  ADD COLUMN stems_export_uri     text,
  ADD COLUMN video_uri            text,
  ADD COLUMN bpm                  numeric(6,2),
  ADD COLUMN camelot              text,
  ADD COLUMN bars                 int,
  ADD COLUMN drop_start_ms        int,
  ADD COLUMN caption_text         text,
  ADD COLUMN hook_text            text,
  ADD COLUMN qa_report            jsonb,
  ADD COLUMN render_attempts      smallint   NOT NULL DEFAULT 0,
  ADD COLUMN actor_type           actor_type NOT NULL DEFAULT 'agent',
  ADD COLUMN actor_id             text       NOT NULL DEFAULT 'qwen_dsh',
  ADD COLUMN publish_gate_status  text       NOT NULL DEFAULT 'pending'
    CHECK (publish_gate_status IN ('pending', 'deliver', 'held', 'overridden')),
  ADD COLUMN slack_channel_id     text,
  ADD COLUMN slack_message_ts     text;

-- B8: nothing leaves the pod as 'unknown'
ALTER TABLE generations
  ADD CONSTRAINT generations_commercial_set_chk
    CHECK (status NOT IN ('succeeded', 'awaiting_grade', 'approved') OR commercial_track <> 'unknown');

-- Idempotent re-run on job retries
CREATE UNIQUE INDEX generations_job_uq
  ON generations (job_id)
  WHERE job_id IS NOT NULL;

ALTER TABLE decision_log
  ADD COLUMN jev_degraded boolean NOT NULL DEFAULT false,
  ADD COLUMN job_id       uuid REFERENCES jobs (id),
  ADD CONSTRAINT decision_type_chk CHECK (decision_type IN (
    'rag_rerank',
    'answerability',
    'experiment_assign',
    'theory_check',
    'tool_gate',
    'plan',
    'qa_verdict',
    'publish_gate',
    'pop_trigger',
    'lesson_transition',
    'budget_gate'
  ));

ALTER TABLE decision_outcomes
  ADD COLUMN post_id uuid REFERENCES posts (id),
  ADD CONSTRAINT outcome_type_chk
    CHECK (outcome_type IN ('slack_grade', 'post_24h', 'post_72h', 'post_7d'));

-- Includes post_id so multi-platform posts (TikTok + IG + YT) never collide
CREATE UNIQUE INDEX decision_outcomes_uq
  ON decision_outcomes (
    decision_log_id,
    outcome_type,
    COALESCE(post_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- ---------------------------------------------------------------------------
-- 2. Rules, genre_cards, genre_bridges
-- ---------------------------------------------------------------------------

ALTER TABLE rules
  ADD COLUMN domain               text,
  ADD COLUMN previous_payload     jsonb,
  ADD COLUMN updated_by_lesson_id uuid REFERENCES lessons (id),
  ADD CONSTRAINT rules_hard_immutable_chk
    CHECK (NOT (kind = 'hard' AND updated_by_lesson_id IS NOT NULL));

ALTER TABLE genre_cards
  ADD COLUMN tempo_bpm_typical numeric(6,2),
  ADD COLUMN typical_keys      text[],
  ADD COLUMN template_rpp      text,
  ADD COLUMN reference_uri     text,
  ADD COLUMN sample_size       int NOT NULL DEFAULT 0;

ALTER TABLE genre_bridges
  ADD COLUMN tempo_ratio       text
    CHECK (tempo_ratio IN ('1:1', '2:1', '1:2', '3:2', '2:3', '4:3', '3:4')),
  ADD COLUMN transition_recipe jsonb,
  ADD COLUMN attempts          int NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- 3. Owned elements, official sounds, releases, clip_elements
-- ---------------------------------------------------------------------------

ALTER TABLE owned_elements
  ADD COLUMN bpm        numeric(6,2),
  ADD COLUMN camelot    text,
  ADD COLUMN created_by text;

ALTER TABLE owned_element_versions
  ADD COLUMN midi_uri                text,
  ADD COLUMN stem_uri                text,
  ADD COLUMN patch_spec              jsonb,
  ADD COLUMN duration_ms             int,
  ADD COLUMN originality_attested_by text,
  ADD COLUMN originality_attested_at timestamptz;

CREATE TYPE official_sound_status AS ENUM (
  'draft',
  'submitted_to_distro',
  'live_on_tiktok',
  'rejected',
  'taken_down',
  'retired'
);

ALTER TABLE official_sounds
  ADD COLUMN status            official_sound_status NOT NULL DEFAULT 'draft',
  ADD COLUMN distributor       text
    CHECK (distributor IN ('distrokid', 'soundon', 'tunecore', 'other')),
  ADD COLUMN isrc              text,
  ADD COLUMN sound_edit_uri    text,
  ADD COLUMN duration_ms       int,
  ADD COLUMN tiktok_sound_url  text,
  ADD COLUMN submitted_at      timestamptz,
  ADD COLUMN live_confirmed_at timestamptz,
  ADD COLUMN live_confirmed_by text,
  ADD COLUMN status_note       text;

CREATE UNIQUE INDEX official_sounds_isrc_uq
  ON official_sounds (isrc)
  WHERE isrc IS NOT NULL;

ALTER TABLE official_sounds
  ADD CONSTRAINT official_sounds_live_chk
    CHECK (status <> 'live_on_tiktok' OR (tiktok_sound_url IS NOT NULL AND live_confirmed_at IS NOT NULL));

ALTER TABLE releases
  ADD COLUMN kind           text NOT NULL DEFAULT 'single'
    CHECK (kind IN ('sound_edit', 'single', 'ep')),
  ADD COLUMN master_uri     text,
  ADD COLUMN cover_art_uri  text,
  ADD COLUMN billing_entity text;

ALTER TABLE clip_elements
  ADD COLUMN library_asset_id uuid REFERENCES library_assets (id),
  ADD COLUMN role             text NOT NULL DEFAULT 'borrowed'
    CHECK (role IN ('borrowed', 'owned', 'sample', 'synth')),
  ADD COLUMN commercial_track commercial_track NOT NULL DEFAULT 'unknown',
  ADD COLUMN track_name       text;

CREATE INDEX clip_elements_gen_idx
  ON clip_elements (generation_id);

CREATE INDEX clip_elements_owned_idx
  ON clip_elements (owned_element_version_id)
  WHERE owned_element_version_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Posts, post_stat_snapshots (post & sound scope), post_scores
-- ---------------------------------------------------------------------------

ALTER TABLE posts
  ADD COLUMN status                 text NOT NULL DEFAULT 'posted'
    CHECK (status IN ('posted', 'removed', 'muted', 'deleted')),
  ADD COLUMN sound_selected         boolean,
  ADD COLUMN gate_override_reason   text,
  ADD COLUMN follower_count_at_post int,
  ADD COLUMN posted_by              text,
  ADD COLUMN slack_thread_ts        text;

CREATE INDEX posts_generation_idx
  ON posts (generation_id);

ALTER TABLE post_stat_snapshots
  ADD COLUMN capture_method    text NOT NULL DEFAULT 'manual'
    CHECK (capture_method IN (
      'tiktok_display_api',
      'instagram_insights',
      'youtube_api',
      'slack_vision_ocr',
      'chartmetric_api',
      'soundcharts_api',
      'manual'
    )),
  ADD COLUMN evidence_uri      text,
  ADD COLUMN ocr_confidence    numeric(4,3),
  ADD COLUMN scope             text NOT NULL DEFAULT 'post'
    CHECK (scope IN ('post', 'sound')),
  ADD COLUMN official_sound_id uuid REFERENCES official_sounds (id),
  ALTER COLUMN post_id DROP NOT NULL;

ALTER TABLE post_stat_snapshots
  ADD CONSTRAINT pss_scope_chk
    CHECK ((scope = 'post' AND post_id IS NOT NULL) OR (scope = 'sound' AND official_sound_id IS NOT NULL));

ALTER TABLE post_scores
  ADD COLUMN horizon             text NOT NULL DEFAULT '72h'
    CHECK (horizon IN ('24h', '72h', '7d')),
  ADD COLUMN save_share_per_view numeric(8,5),
  ADD COLUMN baseline_median     numeric(8,5),
  ADD COLUMN baseline_n          int,
  ADD COLUMN api_snapshot_id     uuid REFERENCES post_stat_snapshots (id),
  ADD COLUMN ocr_snapshot_id     uuid REFERENCES post_stat_snapshots (id);

CREATE UNIQUE INDEX post_scores_uq
  ON post_scores (post_id, horizon, formula_version);

-- ---------------------------------------------------------------------------
-- 5. Seed L1-L4 bass-music genres, genre_cards, genre_bridges (idempotent)
-- ---------------------------------------------------------------------------

INSERT INTO genres (discogs_style, name, slug, metadata)
VALUES
  ('Bass House',  'Bass House',               'bass-house',       '{"role":"output","lanes":["L1"]}'::jsonb),
  ('Dubstep',     'Dubstep / Riddim',         'dubstep-riddim',   '{"role":"output","lanes":["L2","L3"]}'::jsonb),
  ('Tech House',  'Tech House',               'tech-house',       '{"role":"output","lanes":["L4"]}'::jsonb),
  ('Electronic',  'Open Format Bass Mashup',  'open-format-bass', '{"role":"output","lanes":["fallback"]}'::jsonb),
  ('Hip Hop',     'Rap / Hip-Hop',            'rap-hip-hop',      '{"role":"source","lanes":["L1","L2"]}'::jsonb),
  ('Pop',         'Pop',                      'pop',              '{"role":"source","lanes":["L3"]}'::jsonb),
  ('Country',     'Country',                  'country',          '{"role":"source","lanes":["L4"]}'::jsonb)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO genre_cards (
  genre_id, version, tempo_bpm_min, tempo_bpm_max, tempo_bpm_typical,
  meter, swing, structure_notes, chord_habits, drum_patterns, instruments,
  vocal_style, mix_targets, hook_placement, typical_keys, template_rpp,
  confidence, source
)
SELECT
  g.id, 1, 124.00, 128.00, 126.00,
  '4/4', 0.050,
  'L1 Rap x Bass House: 8-bar vocal tension build, 2-bar owned-element reveal, 6-bar four-on-the-floor bass-house drop.',
  '{"scales":["phrygian","natural_minor","minor_pentatonic"],"default_scale":"phrygian"}'::jsonb,
  '{"pattern":"four_on_the_floor","kick_beats":[1,2,3,4],"clap_beats":[2,4]}'::jsonb,
  '["Surge XT","Vital","ReaSamplOmatic5000"]'::jsonb,
  'Rap acapella stretched to 126 BPM with formant preservation; 100 Hz HPF.',
  '{"club_lufs_i":-7.5,"club_lufs_tol":1.0,"stream_lufs_i":-14.0,"true_peak_max_dbtp":-1.0,"lane":"L1"}'::jsonb,
  'Bar 9-10 owned-element solo reveal leading directly into Bar 11 drop.',
  ARRAY['4A', '5A', '6A', '7A', '8A', '9A'],
  'BassHouse_126.rpp',
  0.300, 'seed'
FROM genres g WHERE g.slug = 'bass-house'
ON CONFLICT (genre_id, version) DO NOTHING;

INSERT INTO genre_cards (
  genre_id, version, tempo_bpm_min, tempo_bpm_max, tempo_bpm_typical,
  meter, swing, structure_notes, chord_habits, drum_patterns, instruments,
  vocal_style, mix_targets, hook_placement, typical_keys, template_rpp,
  confidence, source
)
SELECT
  g.id, 1, 140.00, 150.00, 140.00,
  '4/4', 0.000,
  'L2/L3 Rap or Pop x Dubstep/Riddim: half-time feel (snare on beat 3), Kick+Clap_Snare sidechain 3/4, Sub_Bass 120 Hz LPF, layered Mid_Bass_2/3 growls.',
  '{"scales":["phrygian","natural_minor","harmonic_minor","minor_pentatonic"],"default_scale":"phrygian"}'::jsonb,
  '{"pattern":"half_time","kick_beats":[1],"snare_beats":[3],"sidechain_sources":["Kick","Clap_Snare"]}'::jsonb,
  '["Surge XT","Vital","LSP Multiband Compressor","Airwindows Clipper"]'::jsonb,
  'Rap or pop vocal at 70-75 BPM mapped 2:1 into 140-150 BPM half-time; 100 Hz HPF.',
  '{"club_lufs_i":-6.5,"club_lufs_tol":1.0,"stream_lufs_i":-14.0,"true_peak_max_dbtp":-1.0,"lanes":["L2","L3"],"half_time":true}'::jsonb,
  'Bar 9-10 owned-element solo reveal (3.43 s at 140 BPM) before heavy half-time drop at Bar 11.',
  ARRAY['4A', '5A', '6A', '7A', '9A'],
  'Dubstep_140.rpp',
  0.300, 'seed'
FROM genres g WHERE g.slug = 'dubstep-riddim'
ON CONFLICT (genre_id, version) DO NOTHING;

INSERT INTO genre_cards (
  genre_id, version, tempo_bpm_min, tempo_bpm_max, tempo_bpm_typical,
  meter, swing, structure_notes, chord_habits, drum_patterns, instruments,
  vocal_style, mix_targets, hook_placement, typical_keys, template_rpp,
  confidence, source
)
SELECT
  g.id, 1, 124.00, 128.00, 126.00,
  '4/4', 0.080,
  'L4 Country x Tech House: four-on-the-floor groove with rolling sub-bass and swung top percussion.',
  '{"scales":["natural_minor","dorian","minor_pentatonic","major"],"default_scale":"natural_minor"}'::jsonb,
  '{"pattern":"four_on_the_floor","kick_beats":[1,2,3,4],"clap_beats":[2,4]}'::jsonb,
  '["Surge XT","sfizz","ReaSamplOmatic5000"]'::jsonb,
  'Country vocal lead stretched within 12% to 126 BPM; clean plate reverb.',
  '{"club_lufs_i":-8.8,"club_lufs_tol":1.0,"stream_lufs_i":-14.0,"true_peak_max_dbtp":-1.0,"lane":"L4"}'::jsonb,
  'Bar 9-10 owned hook solo reveal into Bar 11 rolling tech-house drop.',
  ARRAY['5A', '6A', '7A', '8A', '9A', '10A'],
  'TechHouse_126.rpp',
  0.300, 'seed'
FROM genres g WHERE g.slug = 'tech-house'
ON CONFLICT (genre_id, version) DO NOTHING;

INSERT INTO genre_cards (
  genre_id, version, tempo_bpm_min, tempo_bpm_max, tempo_bpm_typical,
  meter, swing, structure_notes, chord_habits, drum_patterns, instruments,
  vocal_style, mix_targets, hook_placement, typical_keys, template_rpp,
  confidence, source
)
SELECT
  g.id, 1, 120.00, 150.00, 128.00,
  '4/4', 0.000,
  'Fallback bass-music mashup template for source/output pairs outside lanes L1-L4.',
  '{"scales":["natural_minor","phrygian","dorian","minor_pentatonic","major"],"default_scale":"natural_minor"}'::jsonb,
  '{"pattern":"flexible"}'::jsonb,
  '["Surge XT","Vital","sfizz"]'::jsonb,
  'Formant-preserved lead vocal with 100 Hz HPF.',
  '{"club_lufs_i":-8.0,"club_lufs_tol":1.0,"stream_lufs_i":-14.0,"true_peak_max_dbtp":-1.0,"lane":"fallback"}'::jsonb,
  '2-bar owned-element reveal immediately before drop.',
  ARRAY['5A', '6A', '7A', '8A', '9A'],
  'OpenFormat_Mashup.rpp',
  0.200, 'seed'
FROM genres g WHERE g.slug = 'open-format-bass'
ON CONFLICT (genre_id, version) DO NOTHING;

INSERT INTO genre_bridges (from_genre_id, to_genre_id, technique, description, tempo_ratio, transition_recipe)
SELECT f.id, t.id, v.technique, v.description, v.tempo_ratio, v.recipe
FROM (VALUES
  ('rap-hip-hop', 'bass-house',     'L1_rap_bass_house',       'L1: Rap vocal over 126 BPM bass house drop (1:1 or 4:3 chop)',          '4:3', '{"lane":"L1","template":"BassHouse_126.rpp","washout_bars":[7,8]}'::jsonb),
  ('rap-hip-hop', 'dubstep-riddim', 'L2_rap_dubstep_halftime', 'L2: 70-75 BPM rap vocal 2:1 half-time into 140-150 BPM dubstep/riddim', '2:1', '{"lane":"L2","template":"Dubstep_140.rpp","washout_bars":[7,8]}'::jsonb),
  ('pop',         'dubstep-riddim', 'L3_pop_dubstep_halftime', 'L3: 70-75 BPM pop vocal 2:1 half-time into 140-150 BPM dubstep',        '2:1', '{"lane":"L3","template":"Dubstep_140.rpp","washout_bars":[7,8]}'::jsonb),
  ('country',     'tech-house',     'L4_country_tech_house',   'L4: Country vocal 1:1 into 126 BPM rolling tech house drop',            '1:1', '{"lane":"L4","template":"TechHouse_126.rpp","washout_bars":[7,8]}'::jsonb)
) AS v(from_slug, to_slug, technique, description, tempo_ratio, recipe)
JOIN genres f ON f.slug = v.from_slug
JOIN genres t ON t.slug = v.to_slug
ON CONFLICT (from_genre_id, to_genre_id, technique) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 6. Seed hard and soft rules (WFDJ-PRD.md §8.3, §11.2, §14.1) — idempotent
-- ---------------------------------------------------------------------------

INSERT INTO rules (code, kind, domain, title, description, check_fn, payload)
VALUES
  -- Hard rules (immutable to lessons via rules_hard_immutable_chk)
  ('hard.camelot_compat', 'hard', 'theory', 'Camelot harmonic compatibility',
   'After pitch shift, simultaneous pitched elements must share Camelot code, be N+/-1 same letter, or same N opposite letter.',
   'check_camelot_compat', '{}'::jsonb),
  ('hard.pitch_shift_ceiling', 'hard', 'theory', 'Hard pitch-shift ceiling',
   'Audio pitch shift may never exceed +/-3 semitones (+/-1 for owned elements; 0 for drums).',
   'check_pitch_shift_ceiling', '{"max_semitones":3,"owned_max_semitones":1}'::jsonb),
  ('hard.tempo_ratio', 'hard', 'theory', 'Allowed tempo ratios',
   'Target BPM and stem BPM must satisfy ratio r in {1, 2, 1/2, 3/2, 2/3, 4/3, 3/4} within max_stretch.',
   'check_tempo_ratio', '{"ratios":["1:1","2:1","1:2","3:2","2:3","4:3","3:4"]}'::jsonb),
  ('hard.stretch_ceiling', 'hard', 'theory', 'Hard time-stretch ceiling',
   'Time-stretch percentage may never exceed 15%.',
   'check_stretch_ceiling', '{"max_stretch_pct":15}'::jsonb),
  ('hard.phrase_boundary', 'hard', 'theory', '4-bar phrase boundary alignment',
   'Section starts, drop entries, and vocal entries align to multiples of 4 bars within +/-15 ms.',
   'check_phrase_boundary', '{"bar_multiple":4,"tolerance_ms":15}'::jsonb),
  ('hard.single_bass', 'hard', 'theory', 'Single bass source below 150 Hz',
   'At most one un-muted bass source in windows > 2 bars (BASS_BUS counts as one; DRUMS_BUS excluded in audio QA).',
   'check_single_bass', '{"window_bars":2,"hpf_hz":150,"hpf_slope_db_oct":24}'::jsonb),
  ('hard.single_lead_vocal', 'hard', 'theory', 'Single lead vocal source',
   'At most one lead vocal source at a time in windows > 2 bars (Vocal_Chop_Owned exempt).',
   'check_single_lead_vocal', '{"window_bars":2}'::jsonb),
  ('hard.midi_scale', 'hard', 'theory', 'Genre scale and Sub_Bass constraints',
   'MIDI notes stay in genre-configured scale; Sub_Bass monophonic (<=1/16-bar legato) and >= C#1/D1 (MIDI 25).',
   'check_midi_scale', '{"sub_min_midi":25,"low_octave_split_midi":40,"max_legato_overlap_beats":0.25,"passing_tone_max_beats":0.5}'::jsonb),
  ('hard.mono_sub', 'hard', 'qa', 'Mono sub below 120 Hz',
   'Master chain keeps frequencies below 120 Hz summed to mono within 1.5 dB.',
   'check_mono_sub', '{"hz":120,"max_delta_db":1.5}'::jsonb),
  ('hard.owned_element_originality', 'hard', 'legal', 'Owned element originality attestation',
   'Owned element versions require commercial_track=commercial_clear and curator originality_attested_by.',
   'check_owned_element_originality', '{"require_commercial_clear":true,"require_attestation":true}'::jsonb),
  ('hard.gear2_clear_only', 'hard', 'legal', 'Gear 2 commercial_clear assets only',
   'Every clip_elements row in a Gear 2 make must be commercial_clear; pod refuses non-clear assets.',
   'check_gear2_clear_only', '{"required_commercial_track":"commercial_clear"}'::jsonb),
  ('hard.true_peak', 'hard', 'qa', 'True peak ceiling',
   'Delivered masters target <= -1.0 dBTP; QA fails above -0.8 dBTP.',
   'check_true_peak', '{"target_dbtp":-1.0,"fail_above_dbtp":-0.8}'::jsonb),

  -- Soft rules (patchable by proven lessons with previous_payload backup)
  ('soft.pitch_shift_semitones', 'soft', 'theory', 'Preferred pitch-shift limit',
   'Default +/-2 semitone limit for borrowed melodic/vocal stems.',
   'check_pitch_shift', '{"max":2,"owned_max":1}'::jsonb),
  ('soft.energy_lift', 'soft', 'theory', 'Drop boundary energy lift',
   'Optional +1 or +2 semitone modulation at drop boundaries while preserving Camelot compatibility.',
   'check_energy_lift', '{"allowed":[1,2]}'::jsonb),
  ('soft.max_stretch_pct', 'soft', 'theory', 'Preferred time-stretch limit',
   'Default 12% max time-stretch before hard 15% ceiling.',
   'check_max_stretch', '{"max_stretch_pct":12}'::jsonb),
  ('soft.owned_solo_window', 'soft', 'qa', 'Owned element solo recognition window (G2-3)',
   'Gear 1 clips with an owned element mute borrowed tracks for >= 2 bars and >= 3.0 s.',
   'check_owned_solo_window', '{"bars":2,"min_sec":3.0,"silence_dbfs":-60}'::jsonb),
  ('soft.lufs_club_social', 'soft', 'qa', 'Per-lane club/social integrated loudness targets',
   'Per-lane LUFS-I targets and +/-1.0 LU tolerances for club/social masters.',
   'check_lufs_club_social', '{"BassHouse_126":{"target":-7.5,"tol":1.0},"Dubstep_140":{"target":-6.5,"tol":1.0},"TechHouse_126":{"target":-8.8,"tol":1.0},"OpenFormat_Mashup":{"target":-8.0,"tol":1.0}}'::jsonb),
  ('soft.drop_detect', 'soft', 'analysis', 'Bass-music drop heuristic thresholds',
   'Mix, bass-stem, and sub-bass (<120 Hz) RMS jump thresholds for deconstruct drop detection.',
   'check_drop_detect', '{"mix_db":4,"bass_db":6,"sub_db":8}'::jsonb),
  ('soft.pop_thresholds', 'soft', 'learning', 'Pop trigger & kill-or-pivot thresholds',
   'Cold-start floor, views floor, efficiency pop ratio, fan-video velocity, and 60-post kill-or-pivot parameters.',
   'check_pop_trigger', '{"min_baseline_n":15,"min_views":1000,"efficiency_ratio":2.5,"breakout_ratio":5.0,"sound_videos_per_day":25,"sound_velocity_mult":3.0,"kill_or_pivot_posts":60,"kill_or_pivot_repeat":30}'::jsonb),
  ('soft.rightsholder_denylist', 'soft', 'legal', 'High-enforcement rightsholder denylist',
   'Curator-editable list of artists/labels excluded from Gear 1 make_plan.',
   'check_rightsholder_denylist', '{"artists":[],"labels":[]}'::jsonb)
ON CONFLICT (code) DO NOTHING;
