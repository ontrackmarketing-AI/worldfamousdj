/** Disposable local database check for monthly decay retry idempotency. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createMonthlyHygieneHandler } from '../../src/learning/rollup-and-hygiene.js';
import { createLogger } from '../../src/shared/index.js';
const dsn=process.env.D5_TEST_DATABASE_URL;
if(!dsn || new URL(dsn).pathname !== '/wfdj_d5' || !['127.0.0.1','localhost'].includes(new URL(dsn).hostname)) throw Error('D5_TEST_DATABASE_URL must target disposable local wfdj_d5');
const pool=new pg.Pool({connectionString:dsn});
const id=randomUUID();
try {
 await pool.query("INSERT INTO lessons(id,statement,status,confidence,created_at,last_confirmed_at) VALUES ($1,'D5 retry fixture','probation',0.8,now()-interval '40 days',now()-interval '40 days')",[id]);
 const handler=createMonthlyHygieneHandler({pool,logger:createLogger('d5-fixture',{level:'error'}),now:()=>new Date()});
 const ctx={job:{payload:{}},progress:async()=>{}} as never;
 await handler(ctx);
 const first=Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[id])).rows[0].confidence);
 await handler(ctx);
 const second=Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[id])).rows[0].confidence);
 console.log(JSON.stringify({first,second,expectedRetry: first}));
 assert.equal(first,0.72); assert.equal(second,first,'re-running monthly hygiene applied decay twice');
 const concurrentId=randomUUID();
 await pool.query("INSERT INTO lessons(id,statement,status,confidence,created_at,last_confirmed_at) VALUES ($1,'D5 concurrent fixture','probation',0.8,now()-interval '40 days',now()-interval '40 days')",[concurrentId]);
 await Promise.all([handler(ctx),handler(ctx)]);
 const concurrent=Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[concurrentId])).rows[0].confidence);
 assert.equal(concurrent,0.72,'concurrent runs double-decayed');
 const events=await pool.query("SELECT count(*)::int AS n FROM learning_events WHERE lesson_id=$1 AND kind='lesson_decayed'",[concurrentId]);
 assert.equal(events.rows[0].n,1);
 const nextMonth=new Date(); nextMonth.setUTCDate(nextMonth.getUTCDate()+35);
 const nextHandler=createMonthlyHygieneHandler({pool,logger:createLogger('d5-fixture',{level:'error'}),now:()=>nextMonth});
 await nextHandler(ctx);
 const next=Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[concurrentId])).rows[0].confidence);
 assert.equal(next,0.648,'subsequent month should apply one more decay');
 await handler(ctx);
 assert.equal(Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[concurrentId])).rows[0].confidence),next,'backdated run repeated decay');
 console.log(JSON.stringify({concurrent,next,eventsFirstPeriod:events.rows[0].n}));
 const failedId=randomUUID();
 await pool.query("INSERT INTO lessons(id,statement,status,confidence,created_at,last_confirmed_at) VALUES ($1,'D5 rollback fixture','probation',0.8,now()-interval '40 days',now()-interval '40 days')",[failedId]);
 const failingPool={query:pool.query.bind(pool),connect:async()=>{
   const client=await pool.connect();
   return {release:()=>client.release(),query:async(sql:string,values?:unknown[])=>{
     if(sql.includes('INSERT INTO learning_events') && values?.[0]===failedId) throw Error('injected event failure');
     return client.query(sql,values);
   }};
 }};
 const failing=createMonthlyHygieneHandler({pool:failingPool as never,logger:createLogger('d5-fixture',{level:'error'}),now:()=>new Date()});
 await assert.rejects(()=>failing(ctx),/injected event failure/);
 const rolledBack=await pool.query('SELECT confidence,last_decay_period FROM lessons WHERE id=$1',[failedId]);
 assert.equal(Number(rolledBack.rows[0].confidence),0.8); assert.equal(rolledBack.rows[0].last_decay_period,null);
 await handler(ctx);
 assert.equal(Number((await pool.query('SELECT confidence FROM lessons WHERE id=$1',[failedId])).rows[0].confidence),0.72);
 console.log('Injected event failure rolled back watermark and confidence; retry applied decay once.');


} finally { await pool.end(); }
