import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { DeconstructTransferLoop } from '../src/worker/deconstruct-transfer.js';
import { createLogger, type MediaStore } from '../src/shared/index.js';

if (!process.env.D1_ADMIN_URL || !process.env.D1_APP_URL || !process.env.D1_MUSIC_URL) throw Error('D1 fixture requires a disposable migrated database and D1_ADMIN_URL, D1_APP_URL, D1_MUSIC_URL');
const admin = new pg.Pool({ connectionString: process.env.D1_ADMIN_URL });
const app = new pg.Pool({ connectionString: process.env.D1_APP_URL });
const music = new pg.Pool({ connectionString: process.env.D1_MUSIC_URL });
const objects = new Map<string, Buffer>();
let failure: 'expired' | 'partial' | null = 'expired';
const server = createServer(async (req, res) => {
  const key = req.url!;
  if (failure === 'expired') { failure = null; res.statusCode = 403; res.end(); return; }
  if (req.method === 'PUT') { const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer); const body = Buffer.concat(chunks); objects.set(key, failure === 'partial' ? body.subarray(0, 1) : body); if (failure === 'partial') failure = null; res.end('ok'); }
  else { const value = objects.get(key); if (!value) { res.statusCode = 404; res.end(); } else res.end(value); }
});
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const addr = server.address(); if (!addr || typeof addr === 'string') throw Error('listen');
const url = (uri: string) => `http://127.0.0.1:${addr.port}/${encodeURIComponent(uri)}`;
const store = { presignGet: async (u: string) => url(u), presignPut: async (u: string) => url(u) } as MediaStore;
const loop = new DeconstructTransferLoop(app, store, createLogger({level:'debug'}));
const song = randomUUID(), session = randomUUID(), job = randomUUID(), asset = randomUUID();
const uri = `r2://wfdj-media/media/masters/${song}.wav`; const master = Buffer.from(`stub master audio ${song}`); const sha = createHash('sha256').update(master).digest('hex'); objects.set(`/${encodeURIComponent(uri)}`, master);
try {
 await admin.query("INSERT INTO songs(id,title,master_uri,master_sha256) VALUES ($1,'fixture',$2,$3)",[song,uri,sha]);
 await admin.query("INSERT INTO gpu_sessions(id,status) VALUES ($1,'off')",[session]);
 await admin.query("INSERT INTO library_assets(id,song_id,label,kind,actor_type,actor_id) VALUES ($1,$2,'fixture','bass','system','fixture')",[asset,song]);
 await admin.query("INSERT INTO jobs(id,job_type,run_on,status,claimed_by,gpu_session_id,attempts,lease_expires_at,payload) VALUES ($1,'deconstruct_track','runpod','running','test-worker',$2,1,now()+interval '3 minutes',$3::jsonb)",[job,session,JSON.stringify({song_id:song,master_uri:uri,master_sha256:sha})]);
 const secret = '1'.repeat(64);
 const request = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4) AS id',[job,'test-worker',session,secret]);
 await loop.tick();
 const response = await music.query('SELECT public.read_deconstruct_transfer($1,$2) AS response',[request.rows[0].id,secret]);
 const data = response.rows[0].response;
 if (!data?.upload_urls?.['stem:vocals']) throw Error('missing response');
 const wrong = await music.query('SELECT public.read_deconstruct_transfer($1,$2) AS response',[request.rows[0].id,'2'.repeat(64)]);
 if (wrong.rows[0].response !== null) throw Error('wrong secret accepted');
 const code = `import sys, tempfile, json, os
from pathlib import Path
from wfdj_pod.media import HttpPresignedMediaClient
from wfdj_pod.db import PostgresPodDatabase
from wfdj_pod.deconstruct import run_deconstruct_job, DeconstructStageRunner
p=Path(tempfile.mkdtemp()); db=PostgresPodDatabase(os.environ['D1_MUSIC_URL'],p/'hb'); db._active_attempt=int(sys.argv[5])
payload=json.loads(sys.argv[3]); payload.update(json.loads(sys.argv[4])); job={'id':sys.argv[1], 'payload':payload}
run_deconstruct_job(job,db,HttpPresignedMediaClient(),p,'test-worker',sys.argv[2],runner=DeconstructStageRunner(stub_mode=True))
`;
 const run = async (capabilities: unknown, attempt: number) => {
   const child = spawn('python',['-c',code,job,session,JSON.stringify({song_id:song,master_uri:uri,master_sha256:sha}),JSON.stringify(capabilities),String(attempt)],{stdio:'ignore',env:{...process.env,PYTHONPATH:'pod'}});
   return new Promise<number | null>(r => child.on('exit',r));
 };
 if (await run(data,1) === 0) throw Error('expired URL was accepted');
 let check = await admin.query('SELECT audio_ready FROM library_assets WHERE id=$1',[asset]);
 if (check.rows[0].audio_ready) throw Error('expired URL published asset');
 const retry = async (attempt: number) => {
   await admin.query("UPDATE jobs SET attempts=$2,lease_expires_at=now()+interval '3 minutes' WHERE id=$1",[job,attempt]);
   const req = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4) AS id',[job,'test-worker',session,secret]);
   await loop.tick();
   const result = await music.query('SELECT public.read_deconstruct_transfer($1,$2) AS response',[req.rows[0].id,secret]);
   return result.rows[0].response;
 };
 failure = 'partial'; const second = await retry(2);
 if (await run(second,2) === 0) throw Error('partial upload was accepted');
 check = await admin.query('SELECT audio_ready FROM library_assets WHERE id=$1',[asset]);
 if (check.rows[0].audio_ready) throw Error('partial upload published asset');
 const third = await retry(3);
 if (await run(third,3) !== 0) throw Error('retry failed');
 check = await admin.query('SELECT audio_ready, storage_uri FROM library_assets WHERE id=$1',[asset]);
 if (!check.rows[0].audio_ready || !check.rows[0].storage_uri.includes(`/${job}/3/`)) throw Error('asset not published from verified attempt');
 const counts = await admin.query('SELECT count(*)::int AS n FROM song_stems WHERE song_id=$1',[song]);
 if (counts.rows[0].n !== 5) throw Error('unexpected ready stem count');
 console.log('TS signing → Python HTTP PUT/GET passed; wrong secret denied');
} finally { server.close(); await Promise.all([admin.end(),app.end(),music.end()]); }

