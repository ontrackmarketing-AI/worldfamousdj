import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {E9EvalReport} from '../../src/rag/retrieve.js';
import {assessA05, realE9EntrySchema, validateRealE9Coverage} from './e9-ablation.js';

const lanes = ['L1','L2','L3','L4'] as const;
const rows = lanes.flatMap(lane => Array.from({length:5},(_,i) => realE9EntrySchema.parse({
  id:`${lane}-${i}`,lane,brief:'fixture',gear:1,target_bpm:126,target_camelot:'8A',
  relevant_asset_ids:['fixture'],cross_modal:i<2,
})));
function report(recalls:number[]): E9EvalReport {
  const entries=rows.map((row,i)=>({id:row.id,lane:row.lane,relevantCount:1,hitsInTopK:recalls[i]!,recallAtK:recalls[i]!,precisionAtK:0,reciprocalRank:0,retrievedTopK:[],missedIds:[]}));
  return {datasetPath:'fixture',k:8,gate:0.7,totalBriefs:20,meanRecallAt8:recalls.reduce((a,b)=>a+b,0)/20,meanPrecisionAt8:0,mrr:0,passed:true,perLaneRecall:{},entries};
}
test('A-05 requires non-regression overall and strict cross-modal improvement',()=>{
  const disabled=Array(20).fill(0.7), full=Array(20).fill(0.7);
  for(const [i,row] of rows.entries()) if(row.cross_modal) full[i]=0.8;
  assert.equal(assessA05(rows,report(full),report(disabled)).passed,true);
  const equal=assessA05(rows,report(disabled),report(disabled));
  assert.equal(equal.overallNonRegression,true); assert.equal(equal.crossModalImprovement,false); assert.equal(equal.passed,false);
  const regression=full.map((v,i)=>rows[i]!.cross_modal?v:0.5);
  const fail=assessA05(rows,report(regression),report(disabled));
  assert.equal(fail.crossModalImprovement,true); assert.equal(fail.overallNonRegression,false); assert.equal(fail.passed,false);
});
test('A-05 rejects missing flags, empty subset and mismatched reports; reports lane coverage',()=>{
  assert.throws(()=>realE9EntrySchema.parse({...rows[0],cross_modal:undefined}));
  assert.throws(()=>validateRealE9Coverage(rows.map(row=>({...row,cross_modal:false}))),/nonempty/);
  const uneven=rows.map((row,i)=>({...row,cross_modal:i===0}));
  validateRealE9Coverage(uneven);
  assert.deepEqual(assessA05(uneven,report(Array(20).fill(1)),report(Array(20).fill(0))).crossModalByLane,{L1:1,L2:0,L3:0,L4:0});
  const mismatch=report(Array(20).fill(1)); mismatch.entries[0]!.id='unexpected';
  assert.throws(()=>assessA05(rows,mismatch,report(Array(20).fill(1))),/same unique brief IDs/);
});
