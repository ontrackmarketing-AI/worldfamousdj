/** Controlled-clock handler chain; fake provider and disposable local database only. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {MemoryMediaStore,createLogger,loadWorkerConfig} from '../../src/shared/index.js';
import {saveEncryptedOAuthToken} from '../../src/worker/clients/soundcloud.js';
import {StubTikTokDisplayClient} from '../../src/worker/clients/tiktok.js';
import {StubGeminiClient} from '../../src/worker/clients/gemini.js';
import {createPackagingHandlers, type PackagingSlackClient} from '../../src/worker/handlers/packaging.js';
import {createScorePostsHandler} from '../../src/learning/score-posts.js';
import {createNightlyRollupHandler} from '../../src/learning/rollup-and-hygiene.js';
const url=process.env.STATS_FIXTURE_DATABASE_URL;
if(!url || new URL(url).pathname!='/wfdj_stats_fixture' || !['localhost','127.0.0.1'].includes(new URL(url).hostname)) throw Error('Use disposable local wfdj_stats_fixture');
const appUrl=process.env.STATS_FIXTURE_APP_URL;
if(!appUrl || new URL(appUrl).pathname!='/wfdj_stats_fixture' || !['localhost','127.0.0.1'].includes(new URL(appUrl).hostname) || new URL(appUrl).username!=='wfdj_app') throw Error('Use wfdj_app on disposable local wfdj_stats_fixture');
const pool=new pg.Pool({connectionString:url,connectionTimeoutMillis:5000});
const app=new pg.Pool({connectionString:appUrl,connectionTimeoutMillis:5000});
const cfg=loadWorkerConfig({WFDJ_STUB:'1'}); const logger=createLogger('stats-fixture',{level:'error'});
const slack:PackagingSlackClient={chat:{postMessage:async()=>({ts:'fixture',channel:'fixture'}),update:async a=>({ts:a.ts,channel:a.channel})},files:{getUploadURLExternal:async()=>{throw Error('unexpected upload')},completeUploadExternal:async()=>{throw Error('unexpected upload')}}};
const tik=new StubTikTokDisplayClient(); const t0=new Date('2026-12-03T18:00:00Z'); let now=t0;
const plan=randomUUID(), gen=randomUUID(), decision=randomUUID(), post=randomUUID(), lesson=randomUUID(), application=randomUUID();
try {
 assert.equal((await app.query('SELECT current_user AS role')).rows[0].role,'wfdj_app');
 await saveEncryptedOAuthToken(pool,{provider:'tiktok',accessToken:'fixture-token',refreshToken:null,accessExpiresAt:new Date('2027-12-01T00:00:00Z'),encKeyB64:cfg.WFDJ_TOKEN_ENC_KEY});
 await pool.query("INSERT INTO planning_sessions(id,goal,actor_id) VALUES ($1,'clock fixture','fixture')",[plan]);
 await pool.query("INSERT INTO generations(id,planning_session_id,status,commercial_track) VALUES ($1,$2,'succeeded','research_only')",[gen,plan]);
 await pool.query("INSERT INTO decision_log(id,planning_session_id,generation_id,decision_type,summary,actor_id) VALUES ($1,$2,$3,'plan','fixture','fixture')",[decision,plan,gen]);
 await pool.query("INSERT INTO decision_outcomes(decision_log_id,outcome_type,success,score) VALUES ($1,'slack_grade',true,0.5)",[decision]);
 await pool.query("INSERT INTO posts(id,platform,external_id,generation_id,published_at,status) VALUES ($1::uuid,'tiktok',$1::uuid::text,$2,$3,'posted')",[post,gen,t0]);
 await pool.query("INSERT INTO lessons(id,statement,status,confidence) VALUES ($1,'clock fixture','probation',0.5)",[lesson]);
 await pool.query("INSERT INTO lesson_applications(id,lesson_id,planning_session_id,generation_id,decision_log_id,applied_at) VALUES ($1,$2,$3,$4,$5,$6)",[application,lesson,plan,gen,decision,t0]);
 tik.seedVideos([{id:post,title:'fixture',videoDescription:'',createTimeSec:Math.floor(t0.getTime()/1000),durationSec:30,shareUrl:null,viewCount:1000,likeCount:50,commentCount:10,shareCount:20}]);
 const stats=createPackagingHandlers({pool:app,mediaStore:new MemoryMediaStore(),gemini:new StubGeminiClient(),tiktok:tik,slack,cfg,logger,now:()=>now}).stats_pull;
 const score=createScorePostsHandler({pool:app,logger,channels:{stats:'fixture',brain:'fixture'},now:()=>now});
 for(const [hours,horizon] of [[24,'24h'],[72,'72h'],[168,'7d']] as const){
   now=new Date(t0.getTime()+hours*3600000);
   const result=await stats({pool:app,job:{id:randomUUID(),payload:{platform:'tiktok',mode:'post_horizon',post_id:post,horizon,horizon_hours:hours}},progress:async()=>{}} as never) as {found:boolean};
   assert.equal(result.found,true);
   await score({job:{id:randomUUID(),payload:{post_id:post,chain_nightly_rollup:false}},progress:async()=>{}} as never);
   const snapshot=await pool.query('SELECT hours_since_post,captured_at FROM post_stat_snapshots WHERE post_id=$1 AND hours_since_post=$2',[post,hours]);
   assert.equal(snapshot.rowCount,1); assert.equal(new Date(snapshot.rows[0].captured_at).toISOString(),now.toISOString());
   const scored=await pool.query('SELECT horizon FROM post_scores WHERE post_id=$1 AND horizon=$2',[post,horizon]); assert((scored.rowCount??0)>0);
 }
 const outcomes=await pool.query("SELECT outcome_type FROM decision_outcomes WHERE decision_log_id=$1 AND post_id=$2 ORDER BY outcome_type",[decision,post]);
 assert.deepEqual(outcomes.rows.map(r=>r.outcome_type),['post_24h','post_72h','post_7d']);
 const linked=await pool.query('SELECT outcome_linked_at FROM lesson_applications WHERE id=$1',[application]); assert(linked.rows[0].outcome_linked_at);
 const rollup=createNightlyRollupHandler({pool:app,logger,now:()=>now});
 await rollup({job:{payload:{}},progress:async()=>{}} as never);
 const first=await pool.query('SELECT a.confidence_applied_at,l.confidence FROM lesson_applications a JOIN lessons l ON l.id=a.lesson_id WHERE a.id=$1',[application]); assert(first.rows[0].confidence_applied_at);
 await rollup({job:{payload:{}},progress:async()=>{}} as never);
 const second=await pool.query('SELECT a.confidence_applied_at,l.confidence FROM lesson_applications a JOIN lessons l ON l.id=a.lesson_id WHERE a.id=$1',[application]); assert.equal(+new Date(first.rows[0].confidence_applied_at),+new Date(second.rows[0].confidence_applied_at)); assert.equal(first.rows[0].confidence,second.rows[0].confidence);
 assert.equal(tik.queryCalls.length,3);
 console.log(JSON.stringify({post,decision,simulatedHours:[24,72,168],outcomes:outcomes.rows.map(r=>r.outcome_type),fakeProviderCalls:tik.queryCalls.length,learningWatermark:'applied once'}));
} finally {await Promise.all([pool.end(),app.end()]);}
