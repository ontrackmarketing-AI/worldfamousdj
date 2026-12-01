-- Deferred / stub tables: judges (crowd page deferred), trend + shopping

CREATE TABLE IF NOT EXISTS judges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name    text,
  external_ref    text,
  weight          numeric(6,4) NOT NULL DEFAULT 0.1,
  reputation      numeric(8,4) NOT NULL DEFAULT 0,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

COMMENT ON TABLE judges IS
  'STUB — public crowd judge page deferred. Do not mix into curator training extracts.';

CREATE TABLE IF NOT EXISTS trend_snapshots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform        text NOT NULL,
  captured_at     timestamptz NOT NULL DEFAULT now(),
  chart_name      text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE trend_snapshots IS
  'STUB — trend radar scale feature; safe to leave empty in MVP.';

CREATE TABLE IF NOT EXISTS shopping_list_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL,
  artist          text,
  source          text,
  fit_score       numeric(6,3),
  status          text NOT NULL DEFAULT 'proposed', -- proposed | approved | purchased | rejected
  song_id         uuid REFERENCES songs (id),
  approved_by     text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE shopping_list_items IS
  'STUB — licensed purchase queue for trend radar; not required for MVP loop.';
