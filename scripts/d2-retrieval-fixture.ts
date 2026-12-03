/** Offline SQL wiring fixture. Run ONLY against a disposable database named wfdj_d2. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { evaluateE9Recall, retrieveAssets } from '../src/rag/retrieve.js';

type FixtureAsset = { id: string; feature: number; description: string; commercial_track: string };
const url = process.env.D2_TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== '/wfdj_d2') throw Error('D2_TEST_DATABASE_URL must point to disposable database wfdj_d2');
const pool = new pg.Pool({ connectionString: url });
const assets = JSON.parse(await readFile('tests/rag/d2-assets.json','utf8')) as FixtureAsset[];
const vector = (feature: number) => Array.from({length: 1536}, (_, i) => i === feature ? 1 : 0);
const vectorLiteral = (feature: number) => `[${vector(feature).join(',')}]`;
try {
  const existing = await pool.query("SELECT count(*)::int AS n FROM embedding_models WHERE code IN ('d2-fixture-text','d2-fixture-audio')");
  if (existing.rows[0].n) throw Error('D2 fixture already seeded; recreate disposable database');
  const modelIds: Record<string, string> = {};
  for (const modality of ['text','audio']) {
    const model = await pool.query("INSERT INTO embedding_models(code,provider,modality,dimensions) VALUES ($1,'fixture','multimodal',1536) RETURNING id",[`d2-fixture-${modality}`]);
    modelIds[modality] = model.rows[0].id;
  }
  for (const asset of assets) {
    const songId = randomUUID();
    await pool.query("INSERT INTO songs(id,title,progression_status) VALUES ($1,$2,'in_library')",[songId,asset.description]);
    await pool.query("INSERT INTO library_assets(id,song_id,label,kind,actor_type,actor_id,commercial_track,audio_ready) VALUES ($1,$2,$3,'drum','system','d2-fixture',$4,true)",[asset.id,songId,asset.description,asset.commercial_track]);
    for (const modality of ['text','audio']) {
      const reg = await pool.query("INSERT INTO embedding_registry(model_id,modality,source_table,source_id,content_hash,dimensions,status) VALUES ($1,$2,'library_assets',$3,$4,1536,'ready') RETURNING id",[modelIds[modality],modality,asset.id,`${modality}-${asset.id}`]);
      await pool.query('INSERT INTO embeddings(registry_id,embedding) VALUES ($1,$2::vector)',[reg.rows[0].id,vectorLiteral(asset.feature)]);
    }
  }
  const runLeg = async (modality: 'text' | 'audio', enabled: boolean) => evaluateE9Recall('tests/rag/d2-e9.jsonl', async input => {
    assert.equal('relevant_asset_ids' in input, false);
    assert.equal('notes' in input, false);
    const match = /scene(\d{2})/.exec(input.brief);
    if (!match) throw Error('Fixture query missing feature');
    return (await retrieveAssets(pool, {brief: input.brief, queryVector: vector(Number(match[1])), gear: input.gear, k: 8,
      modelCode: `d2-fixture-${modality}`, ragAudioLeg: enabled})).map(hit => hit.id);
  });
  const textReport = await runLeg('text',false);
  const audioReport = await runLeg('audio',true);
  const audioDisabled = await runLeg('audio',false);
  const gear1 = await retrieveAssets(pool,{brief:'unmatched',queryVector:vector(2),gear:1,k:8,modelCode:'d2-fixture-audio',ragAudioLeg:true});
  const gear2 = await retrieveAssets(pool,{brief:'unmatched',queryVector:vector(2),gear:2,k:8,modelCode:'d2-fixture-audio',ragAudioLeg:true});
  const negative = '20000000-0000-4000-8000-000000000099';
  assert(gear1.some(hit => hit.id === negative), 'research-only negative must be retrievable in Gear 1');
  assert(!gear2.some(hit => hit.id === negative), 'research-only negative leaked into Gear 2');
  assert(textReport.passed && audioReport.passed, 'fixture ranking gate failed');
  assert.equal(audioDisabled.meanRecallAt8, 0, 'disabled audio-only model must return no vector hits');
  console.log(JSON.stringify({scope:'synthetic SQL wiring only; not Gemini relevance or production E9 acceptance',
    briefs:textReport.totalBriefs, textRecall:textReport.meanRecallAt8, textByLane:textReport.perLaneRecall,
    audioRecall:audioReport.meanRecallAt8, audioByLane:audioReport.perLaneRecall,
    audioDisabledRecall:audioDisabled.meanRecallAt8, gear2ClearanceNegative:'excluded'},null,2));
} finally { await pool.end(); }
