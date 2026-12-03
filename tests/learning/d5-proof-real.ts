/** Disposable PostgreSQL D5 proof-law integration (never production). */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {createLogger} from '../../src/shared/index.js';
import {createNightlyRollupHandler} from '../../src/learning/rollup-and-hygiene.js';
import {evaluateExperimentProof} from '../../src/learning/proof-law.js';
const dsn=process.env.D5_PROOF_DATABASE_URL;
if(!dsn || new URL(dsn).pathname!='/wfdj_d5proof' || !['127.0.0.1','localhost'].includes(new URL(dsn).hostname)) throw Error('Use disposable local wfdj_d5proof');
const pool=new pg.Pool({connectionString:dsn});
const dates=['2026-11-16','2026-11-17','2026-11-18','2026-11-19','2026-11-23','2026-11-24','2026-11-25','2026-11-26'];
const control=[.020,.022,.025,.028,.021,.024,.026,.029], treat=[.045,.048,.052,.055,.046,.050,.054,.058];
const handler=createNightlyRollupHandler({pool,logger:createLogger('d5-proof',{level:'error'}),now:()=>new Date('2026-12-03T12:00:00Z')});
const ctx={job:{payload:{force_proof_eval:true}},progress:async()=>{}} as never;
async function seed(label:string, mode:string, status='probation', rule?:string) {
 const exp=randomUUID(),lesson=randomUUID(),controlId=randomUUID(), treatmentId=randomUUID();
 await pool.query("INSERT INTO lessons(id,statement,status,confidence,rule_code,rule_patch) VALUES ($1,$2,$3,0.6,$4,$5::jsonb)",[lesson,label,status,rule??null,rule?JSON.stringify({value:2}):null]);
 await pool.query("INSERT INTO experiments(id,code,title,status,min_n_per_variant,lesson_id) VALUES ($1,$2,$2,'active',8,$3)",[exp,`d5-${label}-${exp}`,lesson]);
 await pool.query("INSERT INTO experiment_variants(id,experiment_id,code) VALUES ($1,$3,'control'),($2,$3,'treatment')",[controlId,treatmentId,exp]);
 await pool.query('UPDATE experiments SET control_variant_id=$2 WHERE id=$1',[exp,controlId]);
 const variants=[{id:controlId,values:control},{id:treatmentId,values:treat}];
 if(mode==='c6') { variants[0].values=[.010,.012,.020,.022,.011,.013,.026,.060]; variants[1].values=[.014,.025,.030,.032,.015,.028,.034,.036];
   for(let n=0;n<2;n++){const id=randomUUID();await pool.query('INSERT INTO experiment_variants(id,experiment_id,code) VALUES ($1,$2,$3)',[id,exp,`extra${n}`]);variants.push({id,values:Array(8).fill(.009+n*.001)});}
 }
 for(const variant of variants) for(let i=0;i<8;i++){
   if(mode==='c1' && variant.id===treatmentId && i===7) continue;
   let value=variant.values[i]!; let date=dates[i]!;
   if(mode==='c2') date='2026-11-18';
   if(mode==='c3' && variant.id===treatmentId) value*=.56;
   if(mode==='c4' && variant.id===treatmentId) value=i<4?.12:.015;
   const ps=randomUUID(), gen=randomUUID(),post=randomUUID(),decision=randomUUID();
   await pool.query("INSERT INTO planning_sessions(id,goal,actor_id,experiment_id,variant_id) VALUES ($1,'proof fixture','fixture',$2,$3)",[ps,exp,variant.id]);
   await pool.query("INSERT INTO generations(id,planning_session_id,status,commercial_track) VALUES ($1,$2,'succeeded','research_only')",[gen,ps]);
   await pool.query("INSERT INTO posts(id,platform,generation_id,published_at,status) VALUES ($1,'tiktok',$2,$3::timestamptz,'posted')",[post,gen,date]);
   await pool.query("INSERT INTO post_scores(post_id,horizon,formula_version,efficiency_score) VALUES ($1,'72h','v1_saves_share',$2)",[post,value]);
   await pool.query("INSERT INTO decision_log(id,planning_session_id,generation_id,decision_type,summary,actor_id) VALUES ($1,$2,$3,'plan','fixture','fixture')",[decision,ps,gen]);
   const accepted=!(mode==='c5' && variant.id===treatmentId && i<3);
   await pool.query("INSERT INTO decision_outcomes(decision_log_id,outcome_type,success,score) VALUES ($1,'slack_grade',$2,$3)",[decision,accepted,accepted?.4:.1]);
 }
 return {exp,lesson,controlId,treatmentId};
}
try {
 const passing=await seed('passing','pass'); const failing: Array<{exp:string;lesson:string;controlId:string;treatmentId:string}>=[];
 for(const mode of ['c1','c2','c3','c4','c5','c6']) failing.push(await seed(mode,mode));
 for (let i=0;i<failing.length;i++) {
   const sample=failing[i]!;
   const variants=await pool.query('SELECT id FROM experiment_variants WHERE experiment_id=$1',[sample.exp]);
   const posts=await pool.query(`SELECT p.id AS post_id, ps.variant_id,p.published_at,s.efficiency_score FROM planning_sessions ps
     JOIN generations g ON g.planning_session_id=ps.id JOIN posts p ON p.generation_id=g.id
     JOIN post_scores s ON s.post_id=p.id AND s.horizon='72h' WHERE ps.experiment_id=$1`,[sample.exp]);
   const taste=await pool.query(`SELECT ps.variant_id,avg(CASE WHEN o.success THEN 1.0 ELSE 0.0 END) AS accept_rate,avg(o.score) AS mean_grade
     FROM planning_sessions ps JOIN decision_log d ON d.planning_session_id=ps.id AND d.decision_type='plan'
     JOIN decision_outcomes o ON o.decision_log_id=d.id AND o.outcome_type='slack_grade' WHERE ps.experiment_id=$1 GROUP BY ps.variant_id`,[sample.exp]);
   const result=evaluateExperimentProof({experimentId:sample.exp,controlVariantId:sample.controlId,variantIds:variants.rows.map(v=>v.id),
     posts:posts.rows.map(p=>({postId:p.post_id,variantId:p.variant_id,publishedAt:p.published_at,efficiencySavesShare:Number(p.efficiency_score)})),
     tasteByVariant:Object.fromEntries(taste.rows.map(t=>[t.variant_id,{acceptRate:Number(t.accept_rate),meanRGrade:Number(t.mean_grade)}]))});
   const arm=result.armResults.find(a=>a.variantId===sample.treatmentId)!;
   const key=['c1_sampleSize','c2_isoWeeks','c3_effectLift','c4_weeklyConsistency','c5_survivorshipTaste','c6_mannWhitneyHolm'][i]!;
   assert.equal((arm.conditions as unknown as Record<string,{passed:boolean}>)[key]?.passed,false,`expected ${key} to fail`);
 }
 await handler(ctx);
 const rows=await pool.query('SELECT id,status FROM lessons WHERE id=ANY($1::uuid[])',[[passing.lesson,...failing.map(x=>x.lesson)]]);
 assert.equal(rows.rows.find(r=>r.id===passing.lesson)?.status,'proven');
 for(const entry of failing) assert.equal(rows.rows.find(r=>r.id===entry.lesson)?.status,'probation');
 console.log('One passing experiment promoted; six predicate-specific failures withheld promotion.');
} finally {await pool.end();}
