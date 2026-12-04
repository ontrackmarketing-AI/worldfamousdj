CREATE TABLE oauth_enrollment_states (
 state_hash text PRIMARY KEY,
 slack_user_id text NOT NULL,
 actor_type actor_type NOT NULL,
 provider text NOT NULL CHECK (provider IN ('soundcloud', 'tiktok')),
 verifier_enc bytea,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON oauth_enrollment_states FROM PUBLIC, wfdj_music, wfdj_readonly;
GRANT SELECT, INSERT, UPDATE ON oauth_enrollment_states TO wfdj_app;
