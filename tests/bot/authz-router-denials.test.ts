import assert from 'node:assert/strict';
import {test} from 'node:test';
import {handleSlashCommand} from '../../src/bot/commands.js';
import {handleButtonAction,handleModalSubmission} from '../../src/bot/actions.js';
import {createLogger,createStubDbPool,loadBotConfig} from '../../src/shared/index.js';
const cfg=loadBotConfig({WFDJ_STUB:'1'}), logger=createLogger('authz-router',{level:'error'});
const allCommands:[string,string,string][]=[
 ['/music','start',cfg.SLACK_CHANNEL_GEN],['/music','stop',cfg.SLACK_CHANNEL_GEN],['/music','status',cfg.SLACK_CHANNEL_GEN],['/music','make fixture',cfg.SLACK_CHANNEL_GEN],['/music','extend',cfg.SLACK_CHANNEL_GEN],['/music','broll',cfg.SLACK_CHANNEL_GEN],
 ['/review','add https://example.com',cfg.SLACK_CHANNEL_INGEST],['/review','next',cfg.SLACK_CHANNEL_GRADES],['/review','status',cfg.SLACK_CHANNEL_GRADES],['/review','archive x',cfg.SLACK_CHANNEL_GRADES],
 ...['add','submitted','live','rejected','takedown','retire','list'].map(sub=>['/sound',sub,cfg.SLACK_CHANNEL_BRAIN] as [string,string,string]),
 ['/pop','x',cfg.SLACK_CHANNEL_STATS],['/budget','show',cfg.SLACK_CHANNEL_OPS],['/budget','override 1 1',cfg.SLACK_CHANNEL_OPS],
 ...['dead','health','requeue x','cancel x','ack x','soundcloud-auth','tiktok-auth','strikes clear tiktok'].map(sub=>['/ops',sub,cfg.SLACK_CHANNEL_OPS] as [string,string,string]),
 ...['/goals','/work','/blocked','/checkin'].map(cmd=>[cmd,'',cfg.SLACK_CHANNEL_GEN] as [string,string,string]),
];
test('actual routers deny unknown user for commands and Grayson for curator-only surfaces',async()=>{
 let audit=0; const other:string[]=[];
 const pool=createStubDbPool((sql)=>{if(sql.includes('INSERT INTO collab_events'))audit++; else other.push(sql);return {rows:[]}});
 for(const [command,text,channelId] of allCommands){
  const result=await handleSlashCommand({command,text,channelId,teamId:cfg.SLACK_TEAM_ID,userId:'U_UNKNOWN_FIXTURE'},{pool,config:cfg,logger});
  assert.equal(result.ok,false,`${command} ${text}`); assert.match(result.text,/not authorized/i);
 }
 const restricted:[string,string,string][]=[['/review','archive x',cfg.SLACK_CHANNEL_GRADES],...allCommands.filter(([cmd,text])=>cmd==='/sound' && text!=='list'),['/budget','override 1 1',cfg.SLACK_CHANNEL_OPS],...allCommands.filter(([cmd,text])=>cmd==='/ops' && !['dead','health'].includes(text))];
 for(const [command,text,channelId] of restricted){
  const result=await handleSlashCommand({command,text,channelId,teamId:cfg.SLACK_TEAM_ID,userId:cfg.SLACK_USER_GRAYSON},{pool,config:cfg,logger});
  assert.equal(result.ok,false,`${command} ${text}`); assert.match(result.text,/not authorized/i);
 }
 for(const actionId of ['make_override_answerability','make_override_jev_degraded','publish_gate_override_open','lesson_approve','lesson_reject','lesson_retire','tool_gate_approve','tool_gate_deny','asset_commercial_clear_open']){
  const result=await handleButtonAction({actionId,value:'{}',teamId:cfg.SLACK_TEAM_ID,userId:cfg.SLACK_USER_GRAYSON,channelId:cfg.SLACK_CHANNEL_GEN},{pool,config:cfg,logger});
  assert.equal(result.ok,false,actionId); assert.match(result.text,/not authorized/i);
 }
 for(const callbackId of ['publish_gate_override_submit','asset_commercial_clear_submit']){
  const result=await handleModalSubmission({callbackId,teamId:cfg.SLACK_TEAM_ID,userId:cfg.SLACK_USER_GRAYSON,privateMetadata:JSON.stringify({channelId:cfg.SLACK_CHANNEL_GEN}),values:{}},{pool,config:cfg,logger});
  assert.equal(result.ok,false,callbackId); assert.match(result.text,/not authorized/i);
 }
 assert.equal(audit,allCommands.length+restricted.length+11); assert.deepEqual(other,[]);
});
