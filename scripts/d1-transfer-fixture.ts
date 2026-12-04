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
const loop = new DeconstructTransferLoop(app, store, createLogger({level:'debug'}), 'wfdj-media');
let connectAttempts = 0, warnings = 0;
const fakePool = { connect: async () => {
  if (++connectAttempts === 1) throw new Error('injected outage');
  return { query: async () => ({ rows: [] }), release: () => undefined };
} } as unknown as pg.Pool;
const fakeLogger = { warn: () => { warnings++; }, debug() {}, info() {}, error() {}, child() { return this; } };
const recoveryLoop = new DeconstructTransferLoop(fakePool, store, fakeLogger, 'wfdj-media');
await recoveryLoop.tick(); await recoveryLoop.tick();
if (connectAttempts !== 2 || warnings !== 1) throw Error('signer did not recover after connection outage');
const song = randomUUID(), session = randomUUID(), job = randomUUID(), asset = randomUUID();
const uri = `r2://wfdj-media/media/masters/${song}.wav`; const master = Buffer.from(`stub master audio ${song}`); const sha = createHash('sha256').update(master).digest('hex'); objects.set(`/${encodeURIComponent(uri)}`, master);
try {
 await admin.query("INSERT INTO songs(id,title,master_uri,master_sha256) VALUES ($1,'fixture',$2,$3)",[song,uri,sha]);
 await admin.query("INSERT INTO gpu_sessions(id,status) VALUES ($1,'off')",[session]);
 await admin.query("INSERT INTO library_assets(id,song_id,label,kind,actor_type,actor_id) VALUES ($1,$2,'fixture','bass','system','fixture')",[asset,song]);
 await admin.query("INSERT INTO jobs(id,job_type,run_on,status,claimed_by,gpu_session_id,attempts,lease_expires_at,payload) VALUES ($1,'deconstruct_track','runpod','running','test-worker',$2,1,now()+interval '3 minutes',$3::jsonb)",[job,session,JSON.stringify({song_id:song,master_uri:uri,master_sha256:sha})]);
 const secret = '1'.repeat(64);
 const malformed = randomUUID();
 await admin.query("INSERT INTO jobs(id,job_type,run_on,status,claimed_by,gpu_session_id,attempts,lease_expires_at,payload) VALUES ($1,'deconstruct_track','runpod','running','test-worker',$2,1,now()+interval '3 minutes',$3::jsonb)",[malformed,session,JSON.stringify({song_id:'not-a-uuid',master_uri:uri})]);
 const badReq = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4,$5) AS id',[malformed,'test-worker',session,1,secret]);
 await loop.tick();
 const badResult = await music.query('SELECT public.read_deconstruct_transfer($1,$2) AS response',[badReq.rows[0].id,secret]);
 if (!badResult.rows[0].response?.error) throw Error('malformed request did not fail independently');
 let denied = false;
 try { await music.query('SELECT * FROM public.deconstruct_transfer_requests'); } catch { denied = true; }
 if (!denied) throw Error('pod role can read transfer table');
 const privateSong = randomUUID(), privateJob = randomUUID(), privateUri = `r2://wfdj-private/secrets/${privateSong}`;
 await admin.query("INSERT INTO songs(id,title,master_uri,master_sha256) VALUES ($1,'private fixture',$2,$3)",[privateSong,privateUri,createHash('sha256').update(privateSong).digest('hex')]);
 await admin.query("INSERT INTO jobs(id,job_type,run_on,status,claimed_by,gpu_session_id,attempts,lease_expires_at,payload) VALUES ($1,'deconstruct_track','runpod','running','test-worker',$2,1,now()+interval '3 minutes',$3::jsonb)",[privateJob,session,JSON.stringify({song_id:privateSong,master_uri:privateUri})]);
 const privateReq = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4,$5) AS id',[privateJob,'test-worker',session,1,secret]);
 await loop.tick();
 const privateResult = await music.query('SELECT public.read_deconstruct_transfer($1,$2) AS response',[privateReq.rows[0].id,secret]);
 if (!privateResult.rows[0].response?.error) throw Error('private bucket signed');


 const request = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4,$5) AS id',[job,'test-worker',session,1,secret]);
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
   let staleDenied = false;
   try { await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4,$5)',[job,'test-worker',session,attempt-1,secret]); } catch { staleDenied = true; }
   if (!staleDenied) throw Error('stale attempt acquired capabilities');
   await admin.query("UPDATE jobs SET status='claimed' WHERE id=$1",[job]);
   const staleCode = `import os,sys,tempfile
from pathlib import Path
from wfdj_pod.db import PostgresPodDatabase
db=PostgresPodDatabase(os.environ['D1_MUSIC_URL'],Path(tempfile.mkdtemp())/'hb'); db._active_attempt=int(sys.argv[3])-1; db._active_session=sys.argv[2]
try: db.mark_job_running(sys.argv[1],'test-worker')
except RuntimeError: sys.exit(0)
sys.exit(1)
`;
   const stale = spawn('python',['-c',staleCode,job,session,String(attempt)],{stdio:'inherit',env:{...process.env,PYTHONPATH:'pod'}});
   if (await new Promise<number | null>(r => stale.on('exit',r)) !== 0) throw Error('stale attempt marked job running');
   await admin.query("UPDATE jobs SET status='running' WHERE id=$1",[job]);


   const req = await music.query('SELECT public.request_deconstruct_transfer($1,$2,$3,$4,$5) AS id',[job,'test-worker',session,attempt,secret]);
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
 // Exercise the actual worker claim and nonce polling path on a fresh pending legacy row.
 await admin.query("UPDATE gpu_sessions SET status='off' WHERE status IN ('starting','on','draining')");
 await admin.query("UPDATE gpu_sessions SET status='on' WHERE id=$1",[session]);
 const song2 = randomUUID(), job2 = randomUUID(), asset2 = randomUUID();
 const master2 = Buffer.from(`worker master ${song2}`), uri2 = `r2://wfdj-media/media/masters/${song2}.wav`;
 const sha2 = createHash('sha256').update(master2).digest('hex');
 objects.set(`/${encodeURIComponent(uri2)}`,master2);
 await admin.query("INSERT INTO songs(id,title,master_uri,master_sha256) VALUES ($1,'worker fixture',$2,$3)",[song2,uri2,sha2]);
 await admin.query("INSERT INTO library_assets(id,song_id,label,kind,actor_type,actor_id) VALUES ($1,$2,'worker fixture','bass','system','fixture')",[asset2,song2]);
 await admin.query("INSERT INTO jobs(id,job_type,run_on,status,payload) VALUES ($1,'deconstruct_track','runpod','pending',$2::jsonb)",[job2,JSON.stringify({song_id:song2,master_uri:uri2,master_sha256:sha2})]);
 const workerCode = `import os,sys,tempfile
from pathlib import Path
from wfdj_pod.config import PodConfig
from wfdj_pod.db import PostgresPodDatabase
from wfdj_pod.worker import PodWorker
from wfdj_pod.media import HttpPresignedMediaClient
p=Path(tempfile.mkdtemp()); cfg=PodConfig(stub_mode=True,wfdj_session_id=sys.argv[1],worker_id='real-worker',studio_root=p,heartbeat_file=p/'hb',drain_file=p/'drain')
db=PostgresPodDatabase(os.environ['D1_MUSIC_URL'],p/'hb')
assert PodWorker(cfg,db,HttpPresignedMediaClient()).run_once()
`;
 loop.start();
 const child2 = spawn('python',['-c',workerCode,session],{stdio:'inherit',env:{...process.env,PYTHONPATH:'pod'}});
 const workerExit = await new Promise<number | null>(r => child2.on('exit',r));
 loop.stop();
 if (workerExit !== 0) throw Error('PodWorker execution failed');
 const status = await admin.query('SELECT status, error_message FROM jobs WHERE id=$1',[job2]);
 if(status.rows[0].status !== 'succeeded') throw Error(`PodWorker job failed: ${status.rows[0].error_message}`);
 const published = await admin.query<{ kind: string; uri: string; sha256: string; bytes: string }>(
   `SELECT s.stem_type AS kind, m.uri, m.sha256, m.bytes
      FROM song_stems s JOIN media_objects m ON m.uri = s.storage_uri
     WHERE s.song_id = $1
     UNION ALL
    SELECT 'slice', m.uri, m.sha256, m.bytes
      FROM library_assets a JOIN media_objects m ON m.uri = a.storage_uri
     WHERE a.id = $2 AND a.audio_ready
     ORDER BY kind`,
   [song2, asset2],
 );
 const expectedKinds = ['bass', 'drums', 'instrumental', 'other', 'slice', 'vocals'];
 if (published.rows.map(row => row.kind).join() !== expectedKinds.join()) {
   throw Error('missing or duplicate published stems or slice');
 }
 for (const row of published.rows) {
   const downloaded = await fetch(url(row.uri));
   if (!downloaded.ok) throw Error(`published ${row.kind} unavailable`);
   const bytes = Buffer.from(await downloaded.arrayBuffer());
   if (bytes.length !== Number(row.bytes) || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
     throw Error(`published ${row.kind} digest or size mismatch`);
   }
 }
 console.log('Expired and partial transfers rejected. Retrieved and verified five fixture stems and one slice after worker claim and retry.');
} finally { server.close(); await Promise.all([admin.end(),app.end(),music.end()]); }
