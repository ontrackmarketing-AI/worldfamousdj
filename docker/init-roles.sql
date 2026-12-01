-- Local dev / CI Postgres role bootstrap (mirrors Neon pre-0013 roles)
-- Passwords here are strictly for local Docker / ephemeral CI containers only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wfdj_app') THEN
    CREATE ROLE wfdj_app LOGIN NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD 'wfdj_app_dev_password';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wfdj_music') THEN
    CREATE ROLE wfdj_music LOGIN NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD 'wfdj_music_dev_password';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wfdj_readonly') THEN
    CREATE ROLE wfdj_readonly LOGIN NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD 'wfdj_readonly_dev_password';
  END IF;
END
$$;
