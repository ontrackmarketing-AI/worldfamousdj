/** Real export handler against an explicitly named disposable local PostgreSQL database. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createExportDatasetHandler } from '../../src/learning/export-dataset.js';
import { createLogger, MemoryMediaStore } from '../../src/shared/index.js';
const url = process.env.EXPORT_FIXTURE_DATABASE_URL;
if (!url || new URL(url).pathname !== '/wfdj_export_fixture' || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw Error('Use disposable local wfdj_export_fixture');
const appUrl = process.env.EXPORT_FIXTURE_APP_URL;
if (!appUrl || new URL(appUrl).pathname !== '/wfdj_export_fixture' || !['localhost', '127.0.0.1'].includes(new URL(appUrl).hostname) || new URL(appUrl).username !== 'wfdj_app') throw Error('Use wfdj_app on disposable local wfdj_export_fixture');
const pool = new pg.Pool({connectionString:url});
const app = new pg.Pool({connectionString:appUrl});
const media = new MemoryMediaStore();
const sha = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');
try {
  assert.equal((await app.query('SELECT current_user AS role')).rows[0].role, 'wfdj_app');
  const existing = await pool.query('SELECT count(*)::int AS n FROM dataset_exports');
  assert.equal(existing.rows[0].n, 0, 'fixture database must be fresh');
  const plan = randomUUID();
  await pool.query("INSERT INTO planning_sessions(id,goal,actor_id) VALUES ($1,'export-fixture','fixture')",[plan]);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, actor] of ['curator','collaborator','crowd'].entries()) {
    const gen = ids[index];
    await pool.query("INSERT INTO generations(id,planning_session_id,status,commercial_track,master_club_uri) VALUES ($1,$2,'succeeded','research_only',$3)",[gen,plan,`r2://fixture/${actor}.wav`]);
    await pool.query("INSERT INTO feedback_events(actor_type,actor_id,target_type,target_id,generation_id,overall,decision,note) VALUES ($1::text::actor_type,$1::text,'generation',$2,$2,$3,'accept',$4)",[actor,gen,index===0?5:index===1?2:4,`marker-${actor}`]);
  }
  const song = randomUUID();
  await pool.query('INSERT INTO songs(id) VALUES ($1)',[song]);
  for (const actor of ['curator','collaborator','crowd']) {
    await pool.query("INSERT INTO library_assets(song_id,label,actor_type,actor_id,storage_uri) VALUES ($1,$2::text,$2::text::actor_type,$2::text,$3)",[song,actor,`r2://fixture/${actor}.wav`]);
  }
  await pool.query("INSERT INTO lessons(statement,status,confidence) VALUES ('fixture lesson','candidate',0.5)");
  const handler = createExportDatasetHandler({pool:app,mediaStore:media,logger:createLogger('export-fixture',{level:'error'}),now:()=>new Date('2026-12-03T18:00:00Z'),gitRevision:'fixture',createdBy:'fixture'});
  const result = await handler({job:{payload:{version:'1.2.3'}},progress:async()=>{}} as never) as any;
  assert.equal(result.versionLabel,'v1.2.3');
  const manifest = JSON.parse((await media.get(result.manifestUri)).toString('utf8'));
  assert.equal(manifest.checksum,result.checksum);
  const rows: Record<string, any[]> = {};
  for (const [name, meta] of Object.entries(result.manifests) as Array<[string, any]>) {
    const data = await media.get(meta.uri);
    assert.equal(sha(data),meta.sha256); assert.equal(data.length,meta.bytes);
    rows[name] = data.toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.equal(rows[name]!.length,meta.rows);
    assert(!data.toString('utf8').includes('crowd'), `${name} leaked crowd`);
  }
  assert.deepEqual(rows.accept_reject!.map(r=>r.actor_type).sort(),['collaborator','curator']);
  assert.deepEqual(rows.audio_pairs!.map(r=>r.actor_type).sort(),['collaborator','curator']);
  assert.equal(rows.preferences!.length,1);
  assert.equal(rows.preferences![0].chosen_actor_type,'curator');
  assert.equal(rows.preferences![0].rejected_actor_type,'collaborator');
  assert.equal(rows.lesson_outcomes!.length,1);
  assert.equal(result.checksum,sha(['accept_reject','audio_pairs','lesson_outcomes','preferences'].map(k=>`${k}:${result.manifests[k].sha256}`).join('\n')));
  const db = await pool.query('SELECT checksum FROM dataset_exports WHERE id=$1',[result.exportId]);
  assert.equal(db.rows[0]?.checksum,result.checksum);
  console.log(JSON.stringify({exportId:result.exportId,checksum:result.checksum,rowCounts:result.rowCounts,media:'in-memory',database:'isolated PostgreSQL'}));
} finally { await Promise.all([pool.end(),app.end()]); }
