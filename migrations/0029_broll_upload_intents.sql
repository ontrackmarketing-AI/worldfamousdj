CREATE TABLE broll_upload_intents (
 id uuid PRIMARY KEY,
 staging_uri text UNIQUE,
 actor_id text NOT NULL,
 actor_type actor_type NOT NULL,
 action_ms integer CHECK (action_ms IS NULL OR action_ms >= 0),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'registered')),
 media_object_id uuid REFERENCES media_objects(id),
 CHECK ((status = 'registered') = (media_object_id IS NOT NULL)),
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX broll_upload_intents_expiry_idx ON broll_upload_intents(expires_at);
REVOKE ALL ON broll_upload_intents FROM PUBLIC, wfdj_music, wfdj_readonly;
GRANT SELECT, INSERT, UPDATE ON broll_upload_intents TO wfdj_app;
