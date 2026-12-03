/** Offline corpus sync proof; use a fresh disposable DB named wfdj_d2. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { syncPlaybooks } from '../src/rag/sync-playbooks.js';
import { runEmbedEntity } from '../src/rag/embed.js';
import { retrieveKnowledge } from '../src/rag/retrieve.js';
import { StubGeminiClient } from '../src/worker/clients/gemini.js';
const url=process.env.D2_TEST_DATABASE_URL;
if(!url || new URL(url).pathname !== '/wfdj_d2') throw Error('D2_TEST_DATABASE_URL must point to disposable database wfdj_d2');
const pool=new pg.Pool({connectionString:url});
try {
 const first=await syncPlaybooks(pool);
 const second=await syncPlaybooks(pool);
 assert.equal(second.upserted,0); assert.equal(second.unchanged,second.scanned); assert.equal(second.enqueuedJobIds.length,0);
 const rows=await pool.query('SELECT id,code,source_path,content_hash FROM playbooks WHERE source_path IS NOT NULL');
 let checked=0;
 for(const row of rows.rows) {
   const body=await readFile(row.source_path);
   assert.equal(createHash('sha256').update(body).digest('hex'),row.content_hash,`hash mismatch ${row.source_path}`);
   checked++;
 }
 const target=rows.rows.find(row=>row.code.startsWith('manual.'));
 assert(target,'no manual corpus found');
 const gemini=new StubGeminiClient();
 const embedded=await runEmbedEntity(pool,{gemini},{sourceTable:'playbooks',sourceId:target.id});
 const repeated=await runEmbedEntity(pool,{gemini},{sourceTable:'playbooks',sourceId:target.id});
 assert(embedded.chunks_embedded > 0); assert.equal(repeated.chunks_embedded,0);
 const knowledge=await retrieveKnowledge(pool,{brief:'manual',gemini,k:40});
 assert(knowledge.playbookCodes.includes(target.code),'retrieval did not return indexed source');
 const counts=await pool.query("SELECT split_part(code,'.',1) AS prefix,count(*)::int AS n FROM playbooks WHERE source_path IS NOT NULL GROUP BY 1 ORDER BY 1");
 console.log(JSON.stringify({scope:'disposable local database and stub embeddings; live corpus parity unverified',first:{scanned:first.scanned,upserted:first.upserted,unchanged:first.unchanged,enqueued:first.enqueuedJobIds.length},second:{scanned:second.scanned,upserted:second.upserted,unchanged:second.unchanged,enqueued:second.enqueuedJobIds.length},checkedHashes:checked,counts:counts.rows,indexedSource:target.code,embeddedChunks:embedded.chunks_embedded},null,2));
} finally { await pool.end(); }
