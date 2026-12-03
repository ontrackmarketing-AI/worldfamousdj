import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Queryable } from '../../src/shared/index.js';
import { applyTwoPartnerGrade } from '../../src/bot/rubric.js';

type Feedback = {id:string; actor_type:'curator'|'collaborator'; actor_id:string; overall:number; decision:'accept'|'reject'|'abstain'; created_at:Date};
it('writes one current plan outcome across partner conflict and regrades', async () => {
  const feedback: Feedback[]=[]; let status='awaiting_grade';
  const outcomes=new Map<string,{success:boolean;score:number;payload:Record<string,unknown>}>();
  const client = {query: async (sql:string, values: unknown[] = []) => {
    if (sql.includes('FROM generations') && sql.includes('FOR UPDATE')) return {rows:[{id:'g',status,planning_session_id:'s'}]};
    if (sql.includes('INSERT INTO feedback_events')) {
      const row:Feedback={id:`f${feedback.length+1}`,actor_type:values[0] as Feedback['actor_type'],actor_id:String(values[1]),overall:Number(values[7]),decision:values[8] as Feedback['decision'],created_at:new Date(1000+feedback.length)};
      feedback.push(row); return {rows:[{id:row.id}]};
    }
    if (sql.includes('SELECT DISTINCT ON (actor_type, actor_id)')) {
      const latest=new Map<string,Feedback>(); for(const f of feedback) latest.set(`${f.actor_type}:${f.actor_id}`,f);
      return {rows:[...latest.values()]};
    }
    if (sql.includes('SELECT DISTINCT ON (actor_type)')) {
      const latest=new Map<string,Feedback>(); for(const f of feedback) if(f.decision!=='abstain') latest.set(f.actor_type,f);
      return {rows:[...latest.values()]};
    }
    if (sql.includes('FROM decision_log dl')) return {rows:[{id:'plan'}]};
    if (sql.includes('INSERT INTO decision_outcomes')) {
      const value={success:Boolean(values[3]),score:Number(values[4]),payload:JSON.parse(String(values[6]))};
      outcomes.set(String(values[0]),value); return {rows:[{id:'outcome',...value}]};
    }
    if (sql.includes('UPDATE generations')) { status=String(values[1]); return {rows:[]}; }
    return {rows:[]};
  }} as unknown as Queryable;
  const grade = (actorType:'curator'|'collaborator', overall:number, decision:'accept'|'reject'|'abstain') => applyTwoPartnerGrade(client,{
    targetType:'generation',targetId:'g',actor:{actorType,actorId:actorType},
    submission:{hook_strength:overall,dancefloor_energy:overall,brand_fit:overall,release_ready:overall>3,overall,why_picked:'',best_moments_raw:'',reference_use:'mix_fuel',decision},
  });
  await grade('collaborator',1,'reject');
  assert.equal(outcomes.get('plan')?.score,-1);
  await grade('curator',5,'accept');
  assert.deepEqual([outcomes.get('plan')?.score,outcomes.get('plan')?.success],[0.3333,true]);
  await grade('collaborator',5,'accept');
  assert.equal(outcomes.get('plan')?.score,1);
  await grade('curator',1,'reject');
  assert.deepEqual([outcomes.get('plan')?.score,outcomes.get('plan')?.success],[-0.3333,false]);
  await grade('curator',1,'abstain');
  assert.deepEqual([outcomes.get('plan')?.score,outcomes.get('plan')?.success],[-0.3333,false]);
  assert.equal(outcomes.size,1);
  assert.equal(feedback.length,5);
  assert.deepEqual(outcomes.get('plan')?.payload.feedback_event_ids,['f3','f5']);
});

it('preserves grading when no unambiguous plan provenance exists', async () => {
  let written=false;
  const client = {query: async (sql:string) => {
    if (sql.includes('FROM generations') && sql.includes('FOR UPDATE')) return {rows:[{id:'g',status:'awaiting_grade',planning_session_id:'shared'}]};
    if (sql.includes('INSERT INTO feedback_events')) return {rows:[{id:'feedback'}]};
    if (sql.includes('SELECT DISTINCT ON (actor_type)')) return {rows:[{actor_type:'curator',decision:'accept'}]};
    if (sql.includes('FROM decision_log dl')) return {rows:[]};
    if (sql.includes('INSERT INTO decision_outcomes')) written=true;
    return {rows:[]};
  }} as unknown as Queryable;
  const result=await applyTwoPartnerGrade(client,{targetType:'generation',targetId:'g',actor:{actorType:'curator',actorId:'curator'},
    submission:{hook_strength:4,dancefloor_energy:4,brand_fit:4,release_ready:true,overall:4,why_picked:'',best_moments_raw:'',reference_use:'mix_fuel',decision:'accept'}});
  assert.equal(result.newStatus,'approved');
  assert.equal(written,false);
});
