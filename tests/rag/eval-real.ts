/** Optional E9 evaluation using real pgvector retrieval and precomputed query vectors.
 * No embedding provider is called. Use independently judged, real asset IDs.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { evaluateE9Recall, retrieveAssets } from '../../src/rag/retrieve.js';
import { assessA05, realE9EntrySchema, validateRealE9Coverage } from './e9-ablation.js';

const dbUrl = process.env.E9_DATABASE_URL;
const dataset = process.env.E9_DATASET;
const vectorsPath = process.env.E9_QUERY_VECTORS;
if (!dbUrl || !dataset || !vectorsPath) throw Error('Set E9_DATABASE_URL, E9_DATASET, and E9_QUERY_VECTORS');
if ([resolve('tests/rag/e9.jsonl'), resolve('tests/rag/d2-e9.jsonl')].includes(resolve(dataset))) {
  throw Error('Use an independently judged corpus tied to actual indexed asset IDs');
}
const rows = (await readFile(dataset,'utf8')).split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'))
  .map(line => realE9EntrySchema.parse(JSON.parse(line)));
validateRealE9Coverage(rows);
const vectorData = JSON.parse(await readFile(vectorsPath,'utf8')) as Record<string, unknown>;
for (const row of rows) {
  const value = vectorData[row.id];
  if (!Array.isArray(value) || value.length !== 1536 || !value.every(n => typeof n === 'number' && Number.isFinite(n)) || !value.some(n => n !== 0)) {
    throw Error(`Invalid 1536-dimensional vector for ${row.id}`);
  }
  if (!row.relevant_asset_ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) throw Error(`Invalid relevant asset ID in ${row.id}`);
}
const pool = new pg.Pool({connectionString:dbUrl});
try {
  // Reject invented or ineligible ground truth before scoring; these IDs are never supplied to retrieval.
  for (const row of rows) {
    const present = await pool.query(`SELECT id FROM library_assets WHERE id=ANY($1::uuid[]) AND active AND audio_ready
      AND ($2=1 OR commercial_track='commercial_clear')
      UNION ALL SELECT id FROM owned_element_versions WHERE id=ANY($1::uuid[]) AND commercial_track='commercial_clear'
      AND originality_attested_by IS NOT NULL`,[row.relevant_asset_ids,row.gear]);
    const ids = new Set(present.rows.map(r => r.id));
    if (row.relevant_asset_ids.some(id => !ids.has(id))) throw Error(`Missing or ineligible labeled asset in ${row.id}`);
  }
  const legs: Record<string, {textHits: number; audioHits: number}> = {};
  const evaluate = async (audio: boolean) => evaluateE9Recall(dataset, async input => {
    const hits = await retrieveAssets(pool, {brief:input.brief,gear:input.gear,targetCamelot:input.target_camelot,
      queryVector:vectorData[input.id] as number[],ragAudioLeg:audio,k:40});
    if (audio) legs[input.id] = {textHits: hits.filter(hit => hit.textRank !== null).length,
      audioHits: hits.filter(hit => hit.audioRank !== null).length};
    return hits.map(hit => hit.id);
  });
  const full = await evaluate(true), ablated = await evaluate(false);
  const a05 = assessA05(rows, full, ablated);
  const independentLegs = {perBrief: legs, textBriefs: Object.values(legs).filter(x => x.textHits > 0).length,
    audioBriefs: Object.values(legs).filter(x => x.audioHits > 0).length};
  console.log(JSON.stringify({full, audioDisabled:ablated, a05, independentLegs},null,2));
  if (!full.passed || Object.values(full.perLaneRecall).some(recall => recall < full.gate) || !a05.passed ||
      independentLegs.textBriefs === 0 || independentLegs.audioBriefs === 0) process.exitCode=1;
} finally { await pool.end(); }
