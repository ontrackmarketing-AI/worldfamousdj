-- Allow bounded cleanup of expired OAuth enrollment attempts by the application.
GRANT DELETE ON oauth_enrollment_states TO wfdj_app;
CREATE INDEX oauth_enrollment_states_expiry_idx ON oauth_enrollment_states (expires_at);
