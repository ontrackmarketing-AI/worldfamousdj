import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createScorePostsHandler} from '../../src/learning/score-posts.js';
import {createLogger,createStubDbPool} from '../../src/shared/index.js';

test('delayed scheduled score jobs key rollups by occurrence; retries dedupe and manual fallback stays date-scoped',async()=>{
  const inserted=new Map<string,{payload:Record<string,unknown>;id:string}>();
  const pool=createStubDbPool((sql,values=[])=>{
    if(sql.includes('INSERT INTO jobs')){
      const key=String(values[6]),existing=inserted.get(key);
      if(existing)return {rows:[]};
      const row={id:`job-${inserted.size+1}`,payload:JSON.parse(String(values[2]))};inserted.set(key,row);return {rows:[row]};
    }
    if(sql.includes('SELECT *') && sql.includes('FROM jobs')){const row=inserted.get(String(values[1]));return {rows:row?[row]:[]};}
    return {rows:[]};
  });
  const handler=createScorePostsHandler({pool,logger:createLogger('test',{level:'error'}),channels:{stats:'fixture',brain:'fixture'},now:()=>new Date('2026-12-05T08:40:00Z')});
  const run=(scheduled_for?:unknown)=>handler({job:{id:'score-fixture',payload:scheduled_for===undefined?{}:{scheduled_for}},progress:async()=>{}} as never);
  await run('2026-12-03T08:30:00.000Z');await run('2026-12-04T08:30:00Z');await run('2026-12-03T02:30:00-06:00');await run();
  assert.deepEqual([...inserted.keys()],['nightly_rollup:2026-12-03T08:30:00.000Z','nightly_rollup:2026-12-04T08:30:00.000Z','nightly_rollup:2026-12-05']);
  assert.equal(inserted.get('nightly_rollup:2026-12-03T08:30:00.000Z')!.payload.scheduled_for,'2026-12-03T08:30:00.000Z');
  assert.equal(inserted.get('nightly_rollup:2026-12-05')!.payload.date,'2026-12-05');
  assert.equal(inserted.get('nightly_rollup:2026-12-05')!.payload.scheduled_for,undefined);
  await assert.rejects(()=>run('2026-12-03 02:30'),/valid timestamp/);
  assert.equal(inserted.size,3);
});
