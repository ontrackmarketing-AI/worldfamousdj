/** Ephemeral Linux-only video_prep proof. All media, credentials and Slack are fixtures. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import pg from 'pg';
import {createPackagingHandlers,type PackagingSlackClient} from '../src/worker/handlers/packaging.js';
import {StubGeminiClient} from '../src/worker/clients/gemini.js';
import {StubTikTokDisplayClient} from '../src/worker/clients/tiktok.js';
import {MemoryMediaStore,createLogger,loadWorkerConfig} from '../src/shared/index.js';
const url=process.env.VIDEO_FIXTURE_DATABASE_URL;
if(!url || new URL(url).pathname!='/wfdj_video_fixture' || !['localhost','127.0.0.1'].includes(new URL(url).hostname) || new URL(url).username!=='wfdj_app') throw Error('Use local disposable wfdj_video_fixture as wfdj_app');
const pool=new pg.Pool({connectionString:url,connectionTimeoutMillis:5000});
const media=new MemoryMediaStore(),cfg=loadWorkerConfig({WFDJ_STUB:'1'}),logger=createLogger('video-fixture',{level:'error'});
const temp=await mkdtemp(join(tmpdir(),'wfdj-video-fixture-'));const ff=(args:string[])=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin',...args],{stdio:['ignore','pipe','pipe']});
let uploads=0;const slack:PackagingSlackClient={chat:{postMessage:async()=>({ts:'fixture',channel:cfg.SLACK_CHANNEL_GEN}),update:async a=>({ts:a.ts,channel:a.channel})},files:{getUploadURLExternal:async()=>{uploads++;throw Error('held output must not upload')},completeUploadExternal:async()=>{uploads++;return {ok:true}}}};
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
try{
 const audioPath=join(temp,'audio.wav'), brollPath=join(temp,'broll.mp4');
 ff(['-f','lavfi','-i','sine=frequency=110:sample_rate=44100:duration=1.5','-c:a','pcm_s16le',audioPath]);
 ff(['-f','lavfi','-i','color=red:size=320x568:rate=30:duration=1.5','-f','lavfi','-i','color=blue:size=320x568:rate=30:duration=1.5','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libx264',brollPath]);
 const audio=await readFile(audioPath),broll=await readFile(brollPath), suffix=randomUUID();
 const audioUri=`r2://wfdj-media/fixture-audio-${suffix}.wav`, brollUri=`r2://wfdj-media/fixture-broll-${suffix}.mp4`;
 await media.put(audioUri,audio);await media.put(brollUri,broll);
 const song=await pool.query("INSERT INTO songs(title) VALUES ('synthetic fixture') RETURNING id");
 await pool.query('INSERT INTO song_lyrics(song_id,full_text,words) VALUES ($1,$2,$3::jsonb)',[song.rows[0].id,'ready drop',JSON.stringify([{word:'ready',start_ms:200,end_ms:550},{word:'drop',start_ms:750,end_ms:1250}])]);
 const owned=await pool.query("INSERT INTO owned_elements(name) VALUES ('fixture') RETURNING id");
 const version=await pool.query("INSERT INTO owned_element_versions(owned_element_id,version,commercial_track,originality_attested_by,originality_attested_at) VALUES ($1,1,'commercial_clear','fixture',now()) RETURNING id",[owned.rows[0].id]);
 const generation=await pool.query("INSERT INTO generations(status,gear,commercial_track,duration_ms,drop_start_ms,master_club_uri,parent_song_id,hook_text) VALUES ('succeeded',1,'research_only',1500,750,$1,$2,$3) RETURNING id",[audioUri,song.rows[0].id,"100% %{metadata:missing} 'drop' [now]"]);
 const genId=generation.rows[0].id;
 await pool.query("INSERT INTO clip_elements(generation_id,role,owned_element_version_id,commercial_track) VALUES ($1,'owned',$2,'commercial_clear')",[genId,version.rows[0].id]);
 const br=await pool.query("INSERT INTO media_objects(uri,sha256,bytes,kind,owner_table,owner_id,uploaded_by,metadata) VALUES ($1,$2,$3,'broll','generations',$4,'fixture',$5::jsonb) RETURNING id",[brollUri,hash(broll),broll.length,genId,JSON.stringify({duration_ms:3000,action_ms:1500})]);
 const job=await pool.query("INSERT INTO jobs(job_type,status,run_on,actor_type,actor_id,payload) VALUES ('video_prep','running','ttt-ci','system','fixture',$1::jsonb) RETURNING *",[JSON.stringify({generation_id:genId,broll_media_object_id:br.rows[0].id})]);
 let runs=0;const ffmpegRunner=async(input:{args:string[];outputPath:string;variant:string})=>{
   const filter=input.args[input.args.indexOf('-filter_complex')+1]!;
   assert(filter.includes('textfile='));assert(filter.includes('expansion=none'));assert(!filter.includes('%{metadata:missing}'));assert(filter.includes('ass='));
   assert.equal(input.args[input.args.indexOf('-ss')+1],'0.750');
   const hook=await readFile(join(dirname(input.outputPath),'hook.txt'),'utf8');assert(hook.includes('%{metadata:missing}'));
   const ass=await readFile(join(dirname(input.outputPath),'captions.ass'),'utf8');assert.match(ass,/READY/);assert.match(ass,/DROP/);assert.match(ass,/0:00:00\.20/);assert.match(ass,/0:00:00\.75/);
   ff(input.args);runs++;
 };
 const handler=createPackagingHandlers({pool,mediaStore:media,gemini:new StubGeminiClient(),tiktok:new StubTikTokDisplayClient(),slack,cfg,logger,ffmpegRunner,fontFile:'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'}).video_prep;
 const start=Date.now();const result=await handler({pool,job:job.rows[0],logger,progress:async()=>{}} as never) as Record<string,any>;const elapsedMs=Date.now()-start;
 assert.equal(result.mode,'broll');assert.equal(result.broll_seek_ms,750);assert.equal(result.has_ass_captions,true);assert.equal(result.publish_gate_status,'held');assert.equal(uploads,0);assert.equal(runs,2);
 const output:Record<string,unknown>={};
 for(const [name,uri,width,height] of [['full',result.video_uri,1080,1920],['preview',result.preview_uri,720,1280]] as const){
  const bytes=await media.get(uri);const path=join(temp,`${name}.mp4`);await writeFile(path,bytes);
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',path]).toString());
  const v=probe.streams.find((s:any)=>s.codec_type==='video'),a=probe.streams.find((s:any)=>s.codec_type==='audio');
  assert.deepEqual([v.width,v.height,v.codec_name,a.codec_name],[width,height,'h264','aac']);assert(Math.abs(Number(probe.format.duration)-1.5)<0.15);ff(['-i',path,'-f','null','-']);
  const recorded=await pool.query('SELECT sha256,bytes FROM media_objects WHERE uri=$1',[uri]);assert.equal(recorded.rows[0].sha256,hash(bytes));assert.equal(Number(recorded.rows[0].bytes),bytes.length);
  output[name]={sha256:hash(bytes),bytes:bytes.length,duration:probe.format.duration};
 }
 const full=join(temp,'full.mp4');
 const pixel=(at:string)=>ff(['-ss',at,'-i',full,'-frames:v','1','-vf','crop=2:2:0:0','-pix_fmt','rgb24','-f','rawvideo','-']);
 const before=pixel('0.65'),after=pixel('0.85');assert(before[0]!>before[2]!,'red before action');assert(after[2]!>after[0]!,'blue after action');
 console.log(JSON.stringify({scope:'synthetic isolated fixture',elapsedMs,mode:result.mode,brollSeekMs:result.broll_seek_ms,captions:result.has_ass_captions,held:result.publish_gate_status,slackUploads:uploads,output}));
}finally{await pool.end();await rm(temp,{recursive:true,force:true})}
