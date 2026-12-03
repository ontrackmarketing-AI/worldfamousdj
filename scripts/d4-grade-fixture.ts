/** Local Postgres D4 proof. Only run against disposable wfdj_d4. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyTwoPartnerGrade } from '../src/bot/rubric.js';
import { createScorePostsHandler } from '../src/learning/score-posts.js';
import { createLogger } from '../src/shared/index.js';
const adminUrl=process.env.D4_ADMIN_URL, appUrl=process.env.D4_APP_URL;
for(const dsn of [adminUrl,appUrl]) if(!dsn || new URL(dsn).pathname !== '/wfdj_d4' || !['127.0.0.1','localhost'].includes(new URL(dsn).hostname)) throw Error('D4 URLs must target disposable local wfdj_d4');
const admin=new pg.Pool({connectionString:adminUrl}), app=new pg.Pool({connectionString:appUrl});
const session=randomUUID(),gen=randomUUID(),otherGen=randomUUID(),plan=randomUUID(),otherPlan=randomUUID(),post=randomUUID();
const grade=async (actorType:'curator'|'collaborator',overall:number,decision:'accept'|'reject'|'abstain',target=gen)=>{
 const c=await app.connect(); try { await c.query('BEGIN'); const result=await applyTwoPartnerGrade(c,{targetType:'generation',targetId:target,actor:{actorType,actorId:actorType},submission:{hook_strength:overall,dancefloor_energy:overall,brand_fit:overall,release_ready:overall>3,overall,why_picked:'',best_moments_raw:'',reference_use:'mix_fuel',decision}}); await c.query('COMMIT'); return result; } catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
};
try {
 await admin.query("INSERT INTO planning_sessions(id,goal,actor_id) VALUES ($1,'fixture','fixture')",[session]);
 await admin.query("INSERT INTO generations(id,planning_session_id,status,commercial_track) VALUES ($1,$3,'awaiting_grade','research_only'),($2,$3,'awaiting_grade','research_only')",[gen,otherGen,session]);
 await admin.query("INSERT INTO decision_log(id,planning_session_id,generation_id,decision_type,summary,actor_id,created_at) VALUES ($1,$3,$4,'plan','correct','fixture',now()-interval '2 minutes'),($2,$3,$5,'plan','other generation','fixture',now()-interval '1 minute')",[plan,otherPlan,session,gen,otherGen]);
 await grade('collaborator',1,'reject'); await grade('curator',5,'accept');
 let row=await admin.query("SELECT id,score,success,payload FROM decision_outcomes WHERE decision_log_id=$1 AND outcome_type='slack_grade'",[plan]);
 assert.equal(row.rowCount,1); assert.equal(Number(row.rows[0].score),0.3333); assert.equal(row.rows[0].success,true);
 const outcomeId=row.rows[0].id;
 await grade('collaborator',5,'accept'); await grade('curator',1,'reject');
 row=await admin.query("SELECT id,score,success,payload FROM decision_outcomes WHERE decision_log_id=$1 AND outcome_type='slack_grade'",[plan]);
 assert.equal(row.rowCount,1); assert.equal(row.rows[0].id,outcomeId); assert.equal(Number(row.rows[0].score),-0.3333); assert.equal(row.rows[0].success,false);
 await grade('curator',5,'accept');
 await admin.query("INSERT INTO posts(id,platform,generation_id,published_at,status) VALUES ($1,'tiktok',$2,now()-interval '73 hours','posted')",[post,gen]);
 await admin.query("INSERT INTO post_stat_snapshots(post_id,captured_at,hours_since_post,scope,capture_method,views,likes,comments,shares) VALUES ($1,now()-interval '1 hour',72,'post','tiktok_display_api',1000,50,10,20)",[post]);
 const handler=createScorePostsHandler({pool:app,logger:createLogger('d4-fixture',{level:'error'}),channels:{stats:'none',brain:'none'},now:()=>new Date()});
 await handler({job:{payload:{post_id:post,chain_nightly_rollup:false}},progress:async()=>{}} as never);
 const matched=await admin.query("SELECT decision_log_id,outcome_type,post_id FROM decision_outcomes WHERE outcome_type IN ('slack_grade','post_72h') AND decision_log_id IN ($1,$2) ORDER BY outcome_type",[plan,otherPlan]);
 assert.equal(matched.rowCount,2); assert(matched.rows.every(r=>r.decision_log_id===plan));
 assert(matched.rows.some(r=>r.outcome_type==='post_72h' && r.post_id===post));
 const before=await admin.query("SELECT count(*)::int AS n FROM feedback_events WHERE target_id=$1",[gen]);
 await assert.rejects(()=>grade('curator',1,'reject'),/post already references/i);
 const after=await admin.query("SELECT count(*)::int AS n FROM feedback_events WHERE target_id=$1",[gen]);
 assert.equal(after.rows[0].n,before.rows[0].n,'blocked grade must roll back feedback');
 const legacySession=randomUUID(), legacyGen=randomUUID(), legacyPlan=randomUUID();
 await admin.query("INSERT INTO planning_sessions(id,goal,actor_id) VALUES ($1,'legacy','fixture')",[legacySession]);
 await admin.query("INSERT INTO generations(id,planning_session_id,status,commercial_track) VALUES ($1,$2,'awaiting_grade','research_only')",[legacyGen,legacySession]);
 await admin.query("INSERT INTO decision_log(id,planning_session_id,decision_type,summary,actor_id) VALUES ($1,$2,'plan','legacy','fixture')",[legacyPlan,legacySession]);
 await grade('curator',4,'accept',legacyGen);
 const legacy=await admin.query("SELECT id FROM decision_outcomes WHERE decision_log_id=$1 AND outcome_type='slack_grade'",[legacyPlan]); assert.equal(legacy.rowCount,1);
 const ambiguousSession=randomUUID(), ambiguousGen=randomUUID(), sibling=randomUUID(), ambiguousPlan=randomUUID();
 await admin.query("INSERT INTO planning_sessions(id,goal,actor_id) VALUES ($1,'ambiguous','fixture')",[ambiguousSession]);
 await admin.query("INSERT INTO generations(id,planning_session_id,status,commercial_track) VALUES ($1,$3,'awaiting_grade','research_only'),($2,$3,'awaiting_grade','research_only')",[ambiguousGen,sibling,ambiguousSession]);
 await admin.query("INSERT INTO decision_log(id,planning_session_id,decision_type,summary,actor_id) VALUES ($1,$2,'plan','ambiguous','fixture')",[ambiguousPlan,ambiguousSession]);
 await grade('curator',4,'accept',ambiguousGen);
 const ambiguous=await admin.query("SELECT id FROM decision_outcomes WHERE decision_log_id=$1",[ambiguousPlan]); assert.equal(ambiguous.rowCount,0);
 console.log('Postgres: weighted regrades upsert one outcome; 72h attaches same generation plan; blocked reversal rolls back feedback; legacy unique accepted and shared-session ambiguity skipped.');
} finally { await Promise.all([admin.end(),app.end()]); }
