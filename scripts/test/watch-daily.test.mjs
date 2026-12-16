import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { automaticDailyGate, watchDaily } from '../watch-daily.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { fakeClient, sample, sandbox } from './helpers.mjs';

let archive;
test.before(async t => {
  const root=await sandbox(t);
  const upper=Date.parse('2026-11-30T05:00:00+08:00');
  const source={id:'mnd-rates',family:'mnd-rates',name:'MND',weight:9,tags:['housing','rates'],required:true};
  await fs.writeFile(root+'/config/sources.json',JSON.stringify({sources:[source]}));
  const item={...sample(source.id,upper-3600000),title:'U.S. Mortgage Rates Hold Steady',
    description:'The average US 30-year fixed mortgage rate was 7.37%. '+sample('a',upper).description};
  const collector={cache:{},enrich:async x=>x,collect:async()=>[{items:[item],health:{
    id:source.id,required:true,status:'ok',articles:1,undated:0,coverage:{upper,lower:upper-3*86400000}}}]};
  archive=await runPipeline('daily',{root,collector,client:fakeClient(),env:{
    PUBLISH_NOW:'2026-11-30T06:00:00+08:00',NEWS_DATA_DIR:root+'/data',NEWS_STATE_DIR:root+'/state'}});
});
const day='2026-12-01';
const time = value => new Date(day+'T'+value+':00+08:00');
const failure={created_at:time('05:17').toISOString(),status:'completed',event:'schedule',head_branch:'main',conclusion:'failure'};
function actions(rows, calls) {
  return async args => {
    if(args[0]==='api') {
      assert.match(args[1], /daily\.yml\/runs\?branch=main&per_page=100&created=/);
      return JSON.stringify({workflow_runs:rows,total_count:rows.length});
    }
    calls.push(args);
  };
}
const stale=async()=>Response.json(archive);

test('watcher binds one recovery to the current main issue and never forces, marks manual or starts before first check', async()=>{
  const calls=[];
  const inspect=(clock,rows=[],resume=true)=>watchDaily({now:time(clock),gh:actions(rows,calls),fetchImpl:stale,resume});
  assert.equal((await inspect('05:25')).action,'observe');
  assert.equal((await inspect('05:50',[],false)).dispatched,false);
  assert.equal((await inspect('05:50')).dispatched,true);
  assert.deepEqual(calls[0],['workflow','run','daily.yml','--repo','Freza00/us-housing-daily','--ref','main','-f','period=2026-12-01','-f','cutoff='+time('05:00').getTime(),'-f','force=false','-f','use_backup=false','-f','monitor_resume=true']);
  assert.equal((await inspect('06:10',[{...failure,event:'workflow_dispatch'}])).action,'manual_check');
  assert.equal((await inspect('06:11',[failure,failure])).action,'manual_check');
  assert.equal((await inspect('06:12',[{...failure,status:'in_progress'}])).action,'observe');
  assert.equal((await inspect('08:35',[failure])).action,'verify_only');
  assert.equal((await inspect('09:00',[failure])).missed,true);
  assert.equal((await inspect('12:45')).state,'outside_window');
  assert.equal(calls.length,1);
  assert.equal((await inspect('10:00',[failure])).dispatched,true);
  assert.equal((await inspect('05:32',[failure])).dispatched,true);
});

test('watcher refuses blind recovery on missing or malformed run state or unknown production data',async()=>{
  const calls=[];
  const opts={now:time('07:10'),gh:actions([],calls),fetchImpl:stale,resume:true};
  for(const json of [{},{workflow_runs:[],total_count:101},{workflow_runs:[{}],total_count:1}]) {
    await assert.rejects(watchDaily({...opts,gh:async()=>JSON.stringify(json)}), /execution state/);
  }
  for (const fetchImpl of [async()=>{throw new Error('offline')},async()=>Response.json({}),async()=>new Response('',{status:503})]) {
    assert.equal((await watchDaily({...opts,fetchImpl})).action,'verify_production');
  }
  assert.equal(calls.length,0);
});

test('serialized generation gate shares the retry cap across cron, Vercel and watcher, with fail-closed listing',async()=>{
  const current={...failure,id:501,status:'in_progress',conclusion:null};
  const check=rows=>automaticDailyGate({upper:time('05:00').getTime(),runId:'501',gh:actions(rows,[])});
  assert.equal(await check([current]),true);
  assert.equal(await check([current,{...failure,id:499,event:'repository_dispatch'}]),true);
  assert.equal(await check([current,{...failure,id:499,event:'repository_dispatch'},{...failure,id:500}]),false);
  assert.equal(await check([current,{...failure,id:500,event:'workflow_dispatch'}]),false);
  assert.equal(await check([current,{...failure,id:499,conclusion:'cancelled'},{...failure,id:500}]),false);
  assert.equal(await check([current,{...failure,id:499,conclusion:'skipped'},{...failure,id:500}]),true);
  await assert.rejects(check([failure]),/not visible/);
});

test('watcher verifies actual current archive, latest, date list and inline page even if a build failed',async()=>{
  const visited = new Set(),calls=[];
  const fetchImpl=async url=>{
    const route=new URL(url).pathname;
    visited.add(route);
    if(route==='/data/dates.json') return Response.json([archive.date]);
    if(route==='/') return new Response('<script id="initial-data" type="application/json">'+JSON.stringify(archive)+'</script>');
    return Response.json(archive);
  };
  const check=await watchDaily({now:new Date('2026-11-30T07:10:00+08:00'),gh:actions([{...failure,created_at:'2026-11-30T05:17:00+08:00'}],calls),fetchImpl,resume:true});
  assert.equal(check.state,'online_verified');
  assert.equal(calls.length,0);
  assert.deepEqual([...visited].sort(),['/','/data/2026-11-30.json','/data/dates.json','/data/latest.json']);
});
