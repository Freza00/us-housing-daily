import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

test('same-attempt editor exhaustion closes both automatic paths, while incomplete and recoverable runs stay eligible', async t => {
  const root = await sandbox(t);
  const repo = 'Freza00/us-housing-daily', content = { result_kind: 'content', failed: true };
  const trusted = { ...failure, id: 499, run_attempt: 2, path: '.github/workflows/daily.yml', head_sha: 'b'.repeat(40),
    repository: { full_name: repo }, head_repository: { full_name: repo } };
  const active = { ...failure, id: 501, status: 'in_progress', conclusion: null };
  const editor = { name: 'Select frozen issue', status: 'completed', conclusion: 'failure', started_at: time('05:18').toISOString() };
  const writer = { name: 'Write and validate frozen issue', status: 'completed', conclusion: 'failure', started_at: time('05:35').toISOString() };
  let fixtureNumber = 0;
  async function diagnostics(outcomes) {
    const lines = outcomes.flatMap((outcome, idx) => {
      const event = { label: 'editor', request_id: 'fixture-' + idx };
      return [{ ...event, event: 'request_started' }, ...(outcome ? [{ ...event, ...outcome, event: 'request_finished' }] : [])];
    });
    await fs.writeFile(root + '/attempts.jsonl', lines.map(row => JSON.stringify(row)).join('\n'));
    const name = 'diagnostics-' + (++fixtureNumber) + '.zip';
    execFileSync('zip', ['-q', name, 'attempts.jsonl'], { cwd: root });
    return fs.readFile(root + '/' + name);
  }
  const fullZip = await diagnostics([{ result_kind: 'transport', failed: true }, content, content, content]);
  const shortZip = await diagnostics([content, content]);
  const markedZip = await diagnostics([{ ...content, content_limit_reached: true }]);
  const unfinishedZip = await diagnostics([content, content, content, null]);
  const served = [], dispatches = [];
  function gh(rows, { zip = fullZip, steps = [editor], artifactAttempt = 2, tooLarge = false, successorSteps = [] } = {}) {
    return async args => {
      const route = args[1];
      served.push(route);
      if (args[0] === 'workflow') { dispatches.push(args); return ''; }
      if (route.includes('/daily.yml/runs?')) return JSON.stringify({ workflow_runs: rows, total_count: rows.length });
      if (route.includes('/jobs?')) {
        assert.match(route, /\/(499|500)\/attempts\/2\/jobs\?/);
        return JSON.stringify({ jobs: [{ steps: route.includes('/500/') ? successorSteps : steps }], total_count: 1 });
      }
      if (route.includes('/499/artifacts?')) {
        assert.match(route, /name=news-llm-daily-499-2$/);
        return JSON.stringify({ artifacts: [{ id: 880, name: 'news-llm-daily-499-' + artifactAttempt, expired: false,
          size_in_bytes: tooLarge ? 2_000_001 : zip.length, workflow_run: { id: trusted.id, head_sha: trusted.head_sha } }], total_count: 1 });
      }
      assert.match(route, /\/880\/zip$/);
      return zip;
    };
  }
  const watch = (rows, options) => watchDaily({ now: time('09:05'), gh: gh(rows, options), fetchImpl: stale, resume: true });
  const exhausted = await watch([trusted]);
  assert.equal(exhausted.state, 'editor_content_exhausted');
  assert.equal(exhausted.missed, true);
  assert.equal(exhausted.dispatched, false);
  assert.equal(dispatches.length, 0);
  assert.equal((await watch([trusted], { zip: markedZip })).reason, 'editor_content_exhausted');
  assert.equal((await watch([trusted], { zip: shortZip })).state, 'not_online');
  assert.equal((await watch([trusted], { zip: unfinishedZip })).state, 'not_online');
  assert.equal((await watch([trusted], { steps: [{ ...editor, conclusion: 'success' }, writer] })).state, 'not_online');
  assert.equal((await watch([trusted], { artifactAttempt: 1 })).state, 'not_online');
  assert.equal((await watch([trusted], { tooLarge: true })).state, 'not_online');
  assert.equal((await watch([{ ...trusted, head_repository: { full_name: 'unrelated/repo' } }])).state, 'not_online');
  assert.equal((await watch([{ ...trusted, status: 'in_progress' }])).state, 'running');
  assert.equal(dispatches.length, 0);
  assert(served.includes('repos/' + repo + '/actions/artifacts/880/zip'));
  const reasons = [];
  const gate = options => automaticDailyGate({ upper: time('05:00').getTime(), runId: active.id,
    gh: gh([trusted, active], options), onBlocked: reason => reasons.push(reason) });
  assert.equal(await gate(), false);
  assert.deepEqual(reasons, ['editor_content_exhausted']);
  assert.equal(await gate({ zip: shortZip }), true);
  assert.equal(await gate({ steps: [editor, writer] }), true);

  const later = { ...trusted, id: 500, conclusion: 'success', created_at: time('06:10').toISOString() };
  const guard = { name: 'Calendar and complete-issue guard', status: 'completed', conclusion: 'success', started_at: time('06:11').toISOString() };
  const skippedEditor = { ...editor, started_at: null, conclusion: 'skipped' };
  const greenSkip = { successorSteps: [guard, skippedEditor] };
  assert.equal((await watch([later, trusted], greenSkip)).reason, 'editor_content_exhausted');
  const gateAfterSkip = await automaticDailyGate({ upper: time('05:00').getTime(), runId: active.id,
    gh: gh([later, trusted, active], greenSkip), onBlocked: reason => reasons.push(reason) });
  assert.equal(gateAfterSkip, false);
  assert.deepEqual(reasons, ['editor_content_exhausted', 'editor_content_exhausted']);
  const publish = { ...guard, name: 'Publish candidate and verify production' };
  assert.equal((await watch([later, trusted], { successorSteps: [guard, publish] })).state, 'run_succeeded_not_online');
  const laterWriter = { ...writer, started_at: time('06:15').toISOString() };
  assert.notEqual((await watch([{ ...later, conclusion: 'failure' }, trusted], { successorSteps: [guard, laterWriter] })).state,
    'editor_content_exhausted');
  const restart = { ...editor, started_at: time('06:15').toISOString() };
  assert.notEqual((await watch([{ ...later, event: 'workflow_dispatch', conclusion: 'failure' }, trusted],
    { successorSteps: [guard, restart] })).state, 'editor_content_exhausted');

  const canned = await gh([later, trusted, active], greenSkip);
  const routes = [
    'repos/' + repo + '/actions/workflows/daily.yml/runs?branch=main&per_page=100&created=' + encodeURIComponent('>=' + time('05:00').toISOString()),
    'repos/' + repo + '/actions/runs/499/attempts/2/jobs?per_page=100',
    'repos/' + repo + '/actions/runs/499/artifacts?name=news-llm-daily-499-2',
    'repos/' + repo + '/actions/artifacts/880/zip',
    'repos/' + repo + '/actions/runs/500/attempts/2/jobs?per_page=100'
  ];
  const replies = Object.fromEntries(await Promise.all(routes.map(async route => {
    const bytes = await canned(['api', route]);
    return [route, Buffer.from(bytes).toString('base64')];
  })));
  await fs.writeFile(root + '/gh', '#!/usr/bin/env node\nconst replies = ' + JSON.stringify(replies)
    + ';\nconst response = replies[process.argv[3]];\nif (!response) process.exit(7);\nprocess.stdout.write(Buffer.from(response, "base64"));\n', { mode: 0o755 });
  const dateFile = root + '/clock.mjs';
  const outputFile = root + '/gate-output';
  const summaryFile = root + '/gate-summary';
  async function runGate(date) {
    await fs.writeFile(dateFile, 'const NativeDate = Date; globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [' +
      JSON.stringify(date) + '])); } };');
    await fs.writeFile(outputFile, '');
    return spawnSync(process.execPath, ['--import', dateFile, fileURLToPath(new URL('../can-run.mjs', import.meta.url)), 'daily'],
      { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: root + ':' + process.env.PATH, DAILY_AUTOMATIC: '1', GITHUB_RUN_ID: String(active.id),
        GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile, GITHUB_ENV: '', FORCE_RUN: '', ISSUE_REVISION: '',
        EXPECTED_PERIOD: '', EXPECTED_CUTOFF: '', NEWS_DATA_DIR: root + '/data', NEWS_STATE_DIR: root + '/state' } });
  }
  const blocked = await runGate(time('06:20').toISOString());
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /::error::Daily editor content attempts exhausted/);
  assert.match(blocked.stdout, /editor_content_exhausted/);
  assert.equal(await fs.readFile(outputFile, 'utf8'), 'verify=false\ngo=false\n');
  assert.match(await fs.readFile(summaryFile, 'utf8'), /Daily editor content attempts exhausted/);
  await fs.writeFile(root + '/data/' + archive.date + '.json', JSON.stringify(archive));
  const published = await runGate(archive.date + 'T06:20:00+08:00');
  assert.equal(published.status, 0, published.stderr);
  assert.equal(await fs.readFile(outputFile, 'utf8'), 'verify=true\ngo=false\n');

});
