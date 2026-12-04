/** Offline audio-ready sweep and changed-slice rehydration proof. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { MemoryMediaStore, createLogger } from '../src/shared/index.js';
import { WatchdogSweeper } from '../src/watchdog/sweeper.js';
import { StubGeminiClient } from '../src/worker/clients/gemini.js';
import { runEmbedEntity } from '../src/rag/embed.js';
const url=process.env.D2_TEST_DATABASE_URL;
if(!url || new URL(url).pathname !== '/wfdj_d2') throw Error('D2_TEST_DATABASE_URL must point to disposable database wfdj_d2');
const pool=new pg.Pool({connectionString:url});
const store=new MemoryMediaStore(), gemini=new StubGeminiClient();
const song=randomUUID(), asset=randomUUID();
const sweeper=new WatchdogSweeper({pool,logger:createLogger('d2-audio',{level:'error'})});
try {
 await pool.query("INSERT INTO songs(id,title,progression_status) VALUES ($1,'audio fixture','in_library')",[song]);
 await pool.query("INSERT INTO library_assets(id,song_id,label,kind,actor_type,actor_id,commercial_track,audio_ready) VALUES ($1,$2,'audio fixture','drum','system','d2-fixture','commercial_clear',true)",[asset,song]);
 const put = async (version:number) => {
   const uri=`r2://wfdj-media/d2/${asset}/${version}.flac`;
   const result=await store.put(uri,Buffer.from(`test audio ${version}`));
   await pool.query("INSERT INTO media_objects(uri,sha256,bytes,kind,owner_table,owner_id,uploaded_by) VALUES ($1,$2,$3,'slice','library_assets',$4,'fixture')",[uri,result.sha256,result.size,asset]);
   await pool.query('UPDATE library_assets SET storage_uri=$2 WHERE id=$1',[asset,uri]);
   return {uri,hash:result.sha256};
 };
 const v1=await put(1);
 assert((await sweeper.sweepAudioEmbeddings()).enqueuedAssetIds.includes(asset));
 assert(!(await sweeper.sweepAudioEmbeddings()).enqueuedAssetIds.includes(asset),'duplicate audio job');
 const first=await runEmbedEntity(pool,{gemini,mediaStore:store},{sourceTable:'library_assets',sourceId:asset,modality:'audio'});
 assert.equal(first.chunks_embedded,1);
 assert(!(await sweeper.sweepAudioEmbeddings()).enqueuedAssetIds.includes(asset),'ready audio should not requeue');
 const v2=await put(2); assert.notEqual(v1.hash,v2.hash);
 assert((await sweeper.sweepAudioEmbeddings()).enqueuedAssetIds.includes(asset),'changed slice did not requeue');
 const second=await runEmbedEntity(pool,{gemini,mediaStore:store},{sourceTable:'library_assets',sourceId:asset,modality:'audio'});
 assert.equal(second.chunks_embedded,1);
 const rows=await pool.query("SELECT status,metadata->>'slice_sha256' AS hash FROM embedding_registry WHERE source_table='library_assets' AND source_id=$1 AND modality='audio' ORDER BY created_at",[asset]);
 assert.equal(rows.rows.filter(x=>x.status==='ready').length,1);
 assert.equal(rows.rows.filter(x=>x.status==='superseded').length,1);
 assert.equal(rows.rows.find(x=>x.status==='ready').hash,v2.hash);
 assert(!(await sweeper.sweepAudioEmbeddings()).enqueuedAssetIds.includes(asset));
 console.log('Audio sweep deduplicated, changed slice requeued, and one new ready embedding superseded the old version. Stub audio embeddings only.');
} finally { await pool.end(); }
