import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {createLogger,loadBotConfig} from '../../src/shared/index.js';
import {handleButtonAction} from '../../src/bot/actions.js';
import {createNightlyRollupHandler} from '../../src/learning/rollup-and-hygiene.js';
const dsn=process.env.D5_PROOF_DATABASE_URL;
if(!dsn || new URL(dsn).pathname!='/wfdj_d5proof' || !['127.0.0.1','localhost'].includes(new URL(dsn).hostname)) throw Error('Use disposable local wfdj_d5proof');
const pool=new pg.Pool({connectionString:dsn});
try {
 const rows=await pool.query("SELECT e.id AS exp,l.id AS lesson FROM experiments e JOIN lessons l ON e.lesson_id=l.id WHERE e.code LIKE 'd5-passing-%' LIMIT 1");
 assert.equal(rows.rowCount,1,'run d5-proof-real.ts first'); const {exp,lesson}=rows.rows[0];
 await pool.query("UPDATE lessons SET status='probation',rule_code='soft.nonexistent-fixture',rule_patch='{\"value\":2}'::jsonb WHERE id=$1",[lesson]);
 await pool.query("UPDATE experiments SET status='active' WHERE id=$1",[exp]);
 await pool.query(`UPDATE post_scores s SET efficiency_score=CASE WHEN ps.variant_id=e.control_variant_id THEN 0.02 ELSE 0.05 END
 FROM posts p JOIN generations g ON g.id=p.generation_id JOIN planning_sessions ps ON ps.id=g.planning_session_id
 JOIN experiments e ON e.id=ps.experiment_id WHERE s.post_id=p.id AND e.id=$1`,[exp]);
 const handler=createNightlyRollupHandler({pool,logger:createLogger('d5-proof',{level:'error'}),now:()=>new Date('2026-12-03T12:00:00Z')});
 await assert.rejects(()=>handler({job:{payload:{force_proof_eval:true}},progress:async()=>{}} as never),/not found or inactive/);
 const state=await pool.query('SELECT status FROM lessons WHERE id=$1',[lesson]);
 assert.equal(state.rows[0].status,'probation','failed rule patch must roll back lesson promotion');
 const expAfterFailure=await pool.query('SELECT status FROM experiments WHERE id=$1',[exp]);
 assert.equal(expAfterFailure.rows[0].status,'active');
 await pool.query("UPDATE lessons SET status='candidate' WHERE id=$1",[lesson]);
 const cfg=loadBotConfig({WFDJ_STUB:'1'});
 const approved=await handleButtonAction({actionId:'lesson_approve',value:JSON.stringify({lessonId:lesson}),teamId:cfg.SLACK_TEAM_ID,userId:cfg.SLACK_USER_BRYSON,channelId:cfg.SLACK_CHANNEL_BRAIN},
   {pool,config:cfg,logger:createLogger('d5-proof',{level:'error'})});
 assert.equal(approved.ok,true);
 const approvedRow=await pool.query('SELECT status,approved_by FROM lessons WHERE id=$1',[lesson]);
 assert.equal(approvedRow.rows[0].status,'probation'); assert.equal(approvedRow.rows[0].approved_by,cfg.SLACK_USER_BRYSON);
 const code=`soft.d5_fixture_${randomUUID().replaceAll('-','')}`;
 await pool.query("INSERT INTO rules(code,kind,title,payload) VALUES ($1,'soft','D5 fixture','{\"value\":1}'::jsonb)",[code]);
 await pool.query("UPDATE lessons SET status='probation',rule_code=$2,rule_patch='{\"value\":2}'::jsonb WHERE id=$1",[lesson,code]);
 await Promise.all([handler({job:{payload:{force_proof_eval:true}},progress:async()=>{}} as never), handler({job:{payload:{force_proof_eval:true}},progress:async()=>{}} as never)]);
 let promoted=await pool.query('SELECT l.status,r.payload,r.previous_payload FROM lessons l JOIN rules r ON r.code=l.rule_code WHERE l.id=$1',[lesson]);
 assert.equal(promoted.rows[0].status,'proven'); assert.equal(promoted.rows[0].payload.value,2); assert.equal(promoted.rows[0].previous_payload.value,1);
 await pool.query("UPDATE lessons SET status='challenged' WHERE id=$1",[lesson]);
 await pool.query("UPDATE experiments SET status='active' WHERE id=$1",[exp]);
 await pool.query(`UPDATE post_scores s SET efficiency_score=0.001 FROM posts p JOIN generations g ON g.id=p.generation_id
 JOIN planning_sessions ps ON ps.id=g.planning_session_id JOIN experiments e ON e.id=ps.experiment_id
 WHERE s.post_id=p.id AND e.id=$1 AND ps.variant_id<>e.control_variant_id`,[exp]);
 await handler({job:{payload:{force_proof_eval:true}},progress:async()=>{}} as never);
 promoted=await pool.query('SELECT l.status,r.payload,r.previous_payload FROM lessons l JOIN rules r ON r.code=l.rule_code WHERE l.id=$1',[lesson]);
 assert.equal(promoted.rows[0].status,'retired'); assert.equal(promoted.rows[0].payload.value,1); assert.equal(promoted.rows[0].previous_payload,null);
 console.log('Failed patch rolls back; curator approval, concurrent proof promotion, and failed-challenge rule restoration passed.');
} finally {await pool.end();}
