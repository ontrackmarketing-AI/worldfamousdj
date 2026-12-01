// WFDJ ops script (saved from 2026-12-01 live setup session). Run from repo root: node ops/neon/bootstrap-roles.mjs
// Reads secrets from the gitignored repo-root .env. Never commit .env.
// WARNING: ALREADY RUN ON PRODUCTION (2026-12-01). Re-running ROTATES the wfdj_app / wfdj_music / wfdj_readonly
// passwords on the live Neon branch and rewrites .env — only re-run intentionally (e.g. planned rotation per PRD §12.4).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(`${process.cwd()}/package.json`);
const { config: parseDotenv } = require('dotenv');
const pg = require('pg');

const repoRoot = process.cwd();
const envLocalPath = path.join(repoRoot, '.env.local');
const envPath = path.join(repoRoot, '.env');

const parsedLocal = parseDotenv({ path: envLocalPath }).parsed ?? {};
const directOwnerUrl = parsedLocal.DATABASE_URL_UNPOOLED;
const pooledOwnerUrl = parsedLocal.DATABASE_URL;

if (!directOwnerUrl || !pooledOwnerUrl) {
  throw new Error('Missing DATABASE_URL or DATABASE_URL_UNPOOLED in .env.local');
}

function buildRoleUrl(templateUrl, roleName, password) {
  const u = new URL(templateUrl);
  u.username = roleName;
  u.password = password;
  return u.toString();
}

function genPassword() {
  return crypto.randomBytes(24).toString('base64url');
}

const client = new pg.Client({ connectionString: directOwnerUrl });
await client.connect();

try {
  const ver = await client.query('SELECT version() AS v');
  console.log('Postgres:', ver.rows[0].v);

  const exts = await client.query(
    `SELECT name, default_version FROM pg_available_extensions WHERE name IN ('vector','pgcrypto','pg_trgm') ORDER BY name`,
  );
  console.log('Available extensions:', JSON.stringify(exts.rows));

  const roles = ['wfdj_app', 'wfdj_music', 'wfdj_readonly'];
  const passwords = {};

  for (const role of roles) {
    const pw = genPassword();
    passwords[role] = pw;
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    const escapedPw = pw.replace(/'/g, "''");
    if (exists.rowCount === 0) {
      await client.query(
        `CREATE ROLE ${role} LOGIN NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD '${escapedPw}'`,
      );
      console.log(`Created role: ${role} (NOINHERIT NOCREATEDB NOCREATEROLE)`);
    } else {
      await client.query(
        `ALTER ROLE ${role} LOGIN NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD '${escapedPw}'`,
      );
      console.log(`Updated role: ${role} (NOINHERIT NOCREATEDB NOCREATEROLE)`);
    }
    // Ensure schema USAGE + CONNECT on current database
    await client.query(`GRANT CONNECT ON DATABASE neondb TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  }

  const roleFlags = await client.query(
    `SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolbypassrls
     FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
    [roles],
  );
  console.log('Role security flags:', JSON.stringify(roleFlags.rows));

  // Build .env starting from existing .env or minimal header, updating only DB keys
  const existingLines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
    : ['# Local WFDJ environment (gitignored; copy production values to 1Password WorldFamousDJ)'];

  const updates = new Map([
    ['DATABASE_URL', buildRoleUrl(pooledOwnerUrl, 'wfdj_app', passwords.wfdj_app)],
    ['DATABASE_URL_APP_DIRECT', buildRoleUrl(directOwnerUrl, 'wfdj_app', passwords.wfdj_app)],
    ['DATABASE_URL_DIRECT', directOwnerUrl],
    ['DATABASE_URL_MUSIC', buildRoleUrl(pooledOwnerUrl, 'wfdj_music', passwords.wfdj_music)],
    ['DATABASE_URL_READONLY', buildRoleUrl(pooledOwnerUrl, 'wfdj_readonly', passwords.wfdj_readonly)],
  ]);

  const seen = new Set();
  const nextLines = existingLines.map((line) => {
    const m = /^([A-Z0-9_]+)=/.exec(line);
    if (m && updates.has(m[1])) {
      seen.add(m[1]);
      return `${m[1]}=${updates.get(m[1])}`;
    }
    return line;
  });

  for (const [k, v] of updates.entries()) {
    if (!seen.has(k)) nextLines.push(`${k}=${v}`);
  }

  fs.writeFileSync(envPath, nextLines.join('\n').replace(/\n*$/, '\n'), 'utf8');
  console.log('Wrote 5 canonical Neon connection strings to .env (redacted).');
} finally {
  await client.end();
}
