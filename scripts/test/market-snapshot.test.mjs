import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { marketOutlook } from '../lib/market-calendar.mjs';
import { assertMarketSnapshot, freezeMarket, previouslyCoveredLateMarketRows, verifiedMbaApplicationCard } from '../lib/market-snapshot.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { validateIssue } from '../lib/issue-contract.mjs';
import { fakeClient, sample, sandbox } from './helpers.mjs';

const day = 86_400_000, upper = Date.parse('2026-12-16T05:00:00+08:00');
const window = { lower: upper - day, upper };
const event = (id, time, row = {}) => ({ id, code:'cpi', name_zh:'消费者价格', name_en:'CPI', period:'2026-11',
  series:'mom', scheduled_at: time, actual:0, forecast:'0.2', previous:'0.1', unit:'%', status:'published',
  source:'BLS', source_url:'https://www.bls.gov/cpi/', ...row });
const future = event('next', upper + day, {status:'scheduled', actual:null, period:'2026-12'});
const freeze = (events, extra = {}) => freezeMarket({window, collect:async () => ({events,errors:[]}), outlook:marketOutlook, ...extra});
const issue = ({fixedOutlook, ...snapshot}, w = window) => ({kind:'daily', window:w, ...snapshot, market_outlook:fixedOutlook});

test('Beijing cutoff includes zero, a Fed range and official minutes, never forecasts, later data or duplicates', async () => {
  const rows = [event('zero', window.lower),event('zero', window.lower, {actual:null, status:'pending'}),
    event('prior', window.lower-1),event('at', upper),event('late', upper+1),
    event('bad',upper-1,{actual:'--'}),event('no',upper-2,{actual:null}),
    event('range',upper-3,{actual:'4–4.25',code:'fed',series:'target-range'}),
    event('doc',upper-4,{actual:null,code:'fomc-minutes'}),event('invalid',upper-6,{source_url:'javascript:void(0)'}),
    event('forecast',upper-7,{actual:42,status:'pending'}),future];
  const result = await freeze(rows);
  assert.deepEqual(result.hard_data.map(x=>x.id),['zero','doc','range']);
  assert.deepEqual(result.data_pending.map(x=>x.id),['forecast','no','bad']);
  assert(result.data_pending.every(x => x.actual === null));
  assert.deepEqual(result.release_schedule,[future]);
  assert.equal(result.data_quality.status,'partial');
  assertMarketSnapshot(issue(result));
  const tampered = issue(structuredClone(result));
  tampered.hard_data[0].actual = '0.2';
  assert.throws(() => assertMarketSnapshot(tampered), /frozen/);
  assert.throws(() => assertMarketSnapshot({kind:'daily',window},result), /frozen/);
});

test('Monday covers Friday and weekends, carrying overdue events when the source goes down and resolving late confirmations once', async () => {
  const end = Date.parse('2026-12-21T05:00:00+08:00'), start = end - 3*day;
  const w = {lower:end-day,upper:end};
  const old = event('old',start-1,{actual:null,status:'pending'});
  const previous = { data_pending:[old], release_schedule:[event('sat',start+day,{actual:null,status:'scheduled',period:'2026-10'})] };
  const failed = await freeze([], {window:w,previous,collect:async()=>{throw new Error('offline')}});
  assert.equal(failed.data_quality.status,'unavailable');
  assert.deepEqual(failed.data_pending.map(x=>x.id),['old','sat']);
  assertMarketSnapshot(issue(failed,w));
  const resolved = await freeze([event('new-id',start-1), event('fri',start,{period:'2026-09'}),
    event('sun',end-1,{period:'2026-08'}),event('sat',start+day,{period:'2026-10'})],{window:w,previous});
  assert.equal(resolved.data_quality.lower,start);
  assert.deepEqual(resolved.hard_data.map(x=>x.id),['new-id','fri','sat','sun']);
  assert.equal(resolved.hard_data[0].late_confirmation,true);
  assertMarketSnapshot(issue(resolved,w));
  const next = await freeze(resolved.hard_data,{window:{upper:end+day,lower:end},previous:issue(resolved,w)});
  assert.deepEqual(next.hard_data,[]);
});

test('outstanding releases survive multiple weeks, including gaps longer than the calendar query limit',async()=>{
  const dates = [8,145].map(n => upper - day*n);
  const previous = {data_pending:dates.map((at,i)=>event('old'+i,at,{status:'pending',actual:null,period:'2026-0'+(i+1)}))};
  const calls=[];
  const result = await freeze([], {previous,collect: async ({from,to,recheck})=>{
    calls.push([from,to]);
    assert(Date.parse(to)-Date.parse(from) < 120*day);
    assert.equal(recheck.length,1);
    const events=previous.data_pending.filter(x=>x.scheduled_at>=Date.parse(from+'T00:00:00+08:00')
      && x.scheduled_at<Date.parse(to+'T00:00:00+08:00')+day).map(x=>({...x,actual:45,status:'published'}));
    return {events};
  }});
  assert.equal(calls.length,2);
  assert.equal(result.hard_data.length,2);
  assert(result.hard_data.every(x=>x.actual===45 && x.late_confirmation));
  assertMarketSnapshot(issue(result));
  const unavailable = await freeze([], {previous});
  assert.equal(unavailable.data_pending.length,2);
  assertMarketSnapshot(issue(unavailable));
});

test('late vintage can resolve unspecified adjustment but cannot silently cross SA and NSA series',async()=>{
  const at = upper - 14*day;
  const actual = event('official-nsa',at,{adjustment:'nsa',series:'yoy',actual:'4.0'});
  const pending = event('awaiting',at,{adjustment:null,series:'yoy',actual:null,status:'pending'});
  const check = adjustment=>freeze([actual],{previous:{data_pending:[{...pending,adjustment}]}});
  const resolved = await check(null);
  assert.deepEqual(resolved.hard_data.map(x=>x.actual),['4.0']);
  assert.deepEqual(resolved.data_pending,[]);
  const conflict=await check('sa');
  assert.equal(conflict.hard_data.length,0);
  assert.equal(conflict.data_pending.length,1);
});

test('same-cutoff retry keeps verified readings and upcoming releases when the calendar is unavailable', async () => {
  const published = event('published', upper - 1);
  const original = await freeze([published, future]);
  const retried = await freeze([], {previous:issue(original), collect:async()=>{throw new Error('offline')}});
  assert.deepEqual(retried.hard_data, [published]);
  assert.deepEqual(retried.release_schedule, [future]);
  assert.equal(retried.data_quality.status, 'partial');
  assert.equal(retried.data_quality.errors, 1);
  assert.deepEqual(retried.data_quality.problems, ['calendar/unavailable','calendar/retained_same_cutoff']);
  assertMarketSnapshot(issue(retried));
});

test('same-cutoff retry prefers fresh same-series revisions and retains missing or pending series', async () => {
  const published = event('published-sa', upper - 1, {adjustment:'sa', actual:'1.0'});
  const retained = event('published-yoy', upper - 1, {series:'yoy', actual:'2.0'});
  const original = await freeze([published, retained, future]);
  const newValue = {...published, id:'revision-sa', actual:'1.1'};
  const pending = {...retained, id:'pending-yoy', status:'pending', actual:null};
  const distinct = {...published, id:'new-nsa', adjustment:'nsa', actual:'3.0'};
  const newDate = {...future, id:'new-date', scheduled_at:future.scheduled_at+day};
  const full = await freeze([newValue, retained, newDate], {previous:issue(original)});
  assert.deepEqual(full.hard_data, [retained, newValue]);
  assert.deepEqual(full.release_schedule, [newDate]);
  assert.equal(full.data_quality.status, 'complete');

  const partial = await freeze([], {previous:issue(original), collect:async()=>({
    events:[newValue, pending, distinct], errors:[{source:'BLS',code:'timeout'}]
  })});
  assert.deepEqual(partial.hard_data, [distinct, retained, newValue]);
  assert.deepEqual(partial.data_pending, []);
  assert.deepEqual(partial.release_schedule, [future]);
  assert.equal(partial.data_quality.status, 'partial');
  assert.deepEqual(partial.data_quality.problems, ['BLS/timeout','calendar/retained_same_cutoff']);
  assertMarketSnapshot(issue(partial));
});

test('same-cutoff fallback ignores other issues and snapshots with modified data', async () => {
  const previous = issue(await freeze([event('published', upper-1), future]));
  const tampered = structuredClone(previous);
  tampered.hard_data[0].actual = 1000;
  const outcomes = [
    await freeze([], {previous:tampered}),
    await freeze([], {previous:{...previous, kind:'weekly'}}),
    await freeze([], {previous, window:{lower:upper, upper:upper+day}}),
  ];
  for (const result of outcomes) {
    assert.deepEqual(result.hard_data, []);
    assert.deepEqual(result.release_schedule, []);
    assert(!result.data_quality.problems.includes('calendar/retained_same_cutoff'));
  }
});

test('same-cutoff retry preserves a late confirmation even when its provider omits or revises it', async () => {
  const scheduled = window.lower-6*day;
  const pending = event('late', scheduled, {status:'pending', actual:null});
  const observed = {...pending, status:'published', actual:'4.0'};
  const original = await freeze([observed, future], {previous:{data_pending:[pending]}});
  const previous = issue(original);
  const failed = await freeze([], {previous});
  assert.deepEqual(failed.hard_data, [{...observed, late_confirmation:true}]);

  const revised = {...observed, id:'revised-late', actual:'4.1'};
  const updated = await freeze([], {previous, collect:async({recheck})=>{
    assert.deepEqual(recheck, original.hard_data);
    return {events:[revised,future]};
  }});
  assert.deepEqual(updated.hard_data, [{...revised, late_confirmation:true}]);
  assert.equal(updated.data_quality.status, 'complete');
  assertMarketSnapshot(issue(updated));
});

test('daily pipeline freezes the calendar once and publishes all values independently of the editor and reviewer',async t=>{
  const root = await sandbox(t);
  const env = {PUBLISH_NOW:'2026-12-16T06:00:00+08:00',NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const item = {...sample('mnd-rates',upper-36e5), title:'U.S. Mortgage Rates Hold Steady',
    description:'The average US 30-year fixed mortgage rate was 7.37%. The original research report finds housing sales rose 5% in September 2026. Inventory and affordability remain important market constraints.'};
  const source = {id:'mnd-rates', family:'mnd-rates', name:'MND', tags:['housing','rates'], weight:9, required:true};
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:[source]}));
  const collector = {cache:{},enrich:async x=>x,collect:async()=>[{items:[item],health:{id:source.id,required:true,status:'ok',articles:1,undated:0,coverage:window}}]};
  let count=0;
  const marketProvider = {marketOutlook,collectMarketCalendar:async args=>{
    count++;
    assert.equal(args.now,upper-1);
    return {events:[...Array.from({length:22},(_,i)=>event('obs-'+i,upper-i-1)),future],errors:[]};
  }};
  const client = fakeClient();
  const opts={root,env,collector,client,marketProvider};
  const prepared=await runPipeline('daily',{...opts,env:{...env,PIPELINE_UNTIL:'prepared'}});
  assert.equal(prepared.stage,'prepared');
  assert.equal(client.usage.length,0);
  const payload = await runPipeline('daily',opts);
  assert.equal(count,1);
  assert.equal(payload.hard_data.length,22);
  assert.equal(payload.items.length,2);
  assert.equal(payload.items[1].market_ids.length,22);
  assert.equal(payload.selection_count,2);
  assert.equal(payload.selection_shortfall,18);
  assert.equal(payload.content_target,2);
  assert.equal(payload._diagnostics.writing_plan.market_cards,1);
  assert.equal(payload.items[0].source_id,source.id);
  assert.deepEqual(payload.executive_summary.outlook,marketOutlook([future],{now:upper-1}));
  assert.equal(payload._diagnostics.review.status,'pass');
  const archive=JSON.parse(await fs.readFile(path.join(root,'data','2026-12-16.json')));
  const saved=JSON.parse(await fs.readFile(path.join(root,'state','inputs','daily-2026-12-16.json')));
  validateIssue(archive,{frozenMarket:saved.market});
  const validate = issue => validateIssue(issue,{frozenMarket:saved.market,frozenDailyFacts:saved});
  assert.throws(()=>validate({...archive,items:archive.items.slice(0,1)}),/frozen releases/);
  assert.throws(()=>validate({...archive,daily_card_policy:undefined}),/Frozen daily card policy/);
  const altered=structuredClone(archive);
  altered.items[1].summary_zh='无证据的数字 123%';
  assert.throws(()=>validate(altered),/frozen releases/);
  const duplicate=structuredClone(archive);
  duplicate.items.push({...archive.items[0],id:'other-rate'});
  assert.throws(()=>validate(duplicate),/mortgage quote/);
  archive.hard_data.pop();
  assert.throws(()=>validateIssue(archive,{frozenMarket:saved.market}),/frozen/);

  await fs.writeFile(path.join(root,'data','latest.json'),'{incomplete');
  const retry = await runPipeline('daily',{
    ...opts,
    env:{...env,FORCE_RUN:'1',PIPELINE_UNTIL:'prepared'},
    marketProvider:{marketOutlook,collectMarketCalendar:async()=>{throw new Error('offline');}},
  });
  assert.equal(retry.stage,'prepared');
  assert.equal(retry.identity.revision,payload.edition.revision+1);
  const retryInputs = JSON.parse(await fs.readFile(path.join(root,'state','inputs','daily-2026-12-16.json')));
  assert.deepEqual(retryInputs.market.hard_data,payload.hard_data);
  assert.deepEqual(retryInputs.market.release_schedule,payload.release_schedule);
  assert.equal(retryInputs.market.data_quality.status,'partial');
});

test('late MBA confirmation is only already covered when published card and source agree on exact week, total, direction and SA basis',()=>{
  const item={id:'previous-story',title:'Mortgage Applications Drop for Fourth Straight Week',published_at:Date.parse('2026-12-23T18:00:00Z'),
    description:"For the week ending Dec. 18, the Mortgage Bankers Association's Market Composite Index —a measure of total mortgage loan application volume—decreased 6% on a seasonally adjusted basis from one week earlier.",
    summary_zh:'美国抵押贷款银行家协会数据显示，截至 12 月 18 日当周，按揭申请总量经季调较前周降 6%；平均合同利率下降。'};
  const differentMetric = { ...item, description: "For the week ending Dec. 18, the Mortgage Bankers Association's Market Composite Index was unchanged, but the Purchase Index decreased 6% on a seasonally adjusted basis from one week earlier." };
  assert.equal(verifiedMbaApplicationCard(differentMetric), null);
  const fact=verifiedMbaApplicationCard(item);
  assert.deepEqual(fact,{code:'mba',series:'applications-wow',period:'2026-12-18',adjustment:'sa',unit:'%',actual:-6,release_day:'2026-12-23'});
  const row={...event('mba-weekly',Date.parse('2026-12-23T04:00:00Z')),...fact,actual:'-6.0',source:'MBA',
    source_url:'https://www.mba.org/news-and-research/newsroom/news/2026/12/23/mortgage-applications-decrease-in-latest-mba-weekly-survey',late_confirmation:true};
  const recent=[{id:item.id,date:'2026-12-24',verified_market_observation:fact}];
  assert.deepEqual(previouslyCoveredLateMarketRows([row],recent),[{row_id:row.id,prior_date:'2026-12-24',prior_item_id:item.id}]);
  for(const change of [{period:'2026-12-11'},{actual:'-6.1'},{actual:'6'},{adjustment:'nsa'},{late_confirmation:false},{series:'purchase-wow'},{release_day:'2026-12-22'},{source_url:'https://example.test/fake'}]){
    assert.deepEqual(previouslyCoveredLateMarketRows([{...row,...change}],recent),[]);
  }
  for(const change of [{summary_zh:item.summary_zh.replace('12 月 18 日','12 月 11 日')},{summary_zh:item.summary_zh.replace('降 6%','降 6.1%')},{summary_zh:item.summary_zh.replace('经季调','')},{description:item.description.replace('on a seasonally adjusted basis','on an unadjusted basis')}])assert.equal(verifiedMbaApplicationCard({...item,...change}),null);
});

test('pipeline records recovered MBA hard data in overflow instead of repeating the exact prior published weekly observation', async t=>{
  const root=await sandbox(t);
  const currentUpper=Date.parse('2026-12-25T05:00:00+08:00'),currentWindow={lower:currentUpper-day,upper:currentUpper};
  const priorStory={id:'previous-mba-story',title:'Mortgage Applications Drop for Fourth Straight Week',published_at:Date.parse('2026-12-23T18:00:00Z'),
    description:"For the week ending Dec. 18, the Mortgage Bankers Association's Market Composite Index —a measure of total mortgage loan application volume—decreased 6% on a seasonally adjusted basis from one week earlier.",
    summary_zh:'美国抵押贷款银行家协会数据显示，截至 12 月 18 日当周，按揭申请总量经季调较前周降 6%。'};
  const confirmedRow=event('mba-weekly',Date.parse('2026-12-23T04:00:00Z'),{code:'mba',period:'2026-12-18',series:'applications-wow',adjustment:'sa',unit:'%',actual:'-6.0',source:'MBA',
    name_en:'MBA Mortgage Applications',name_zh:'MBA 按揭申请',release_day:'2026-12-23',
    source_url:'https://www.mba.org/news-and-research/newsroom/news/2026/12/23/mortgage-applications-decrease-in-latest-mba-weekly-survey'});
  const previous={kind:'daily',date:'2026-12-24',window:{upper:currentWindow.lower,lower:currentWindow.lower-day},publication_status:'complete',items:[priorStory],
    data_pending:[{...confirmedRow,actual:null,status:'pending'}],hard_data:[],release_schedule:[]};
  await fs.writeFile(path.join(root,'data','2026-12-24.json'),JSON.stringify(previous));
  await fs.writeFile(path.join(root,'data','latest.json'),JSON.stringify(previous));
  const source={id:'mnd-rates',family:'mnd-rates',name:'MND',tags:['housing','rates'],weight:9,required:true};
  const item={...sample(source.id,currentUpper-36e5),title:'U.S. Mortgage Rates Hold Steady',
    description:'The average US 30-year fixed mortgage rate was 7.37%. The original research report finds housing sales rose 5% in September 2026. Inventory and affordability remain important market constraints.'};
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:[source]}));
  const collector={cache:{},enrich:async x=>x,collect:async()=>[{items:[item],health:{id:source.id,required:true,status:'ok',articles:1,undated:0,coverage:currentWindow}}]};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:[confirmedRow],errors:[]})};
  const env={PUBLISH_NOW:'2026-12-25T09:00:00+08:00',NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const payload=await runPipeline('daily',{root,collector,marketProvider,client:fakeClient(),env});
  assert.equal(payload.hard_data[0].late_confirmation,true);
  assert.deepEqual(payload.market_overflow_ids,[confirmedRow.id]);
  assert(!payload.items.some(card=>card.market_ids?.includes(confirmedRow.id)));
  assert.deepEqual(payload._diagnostics.market_prior_coverage,[{row_id:confirmedRow.id,prior_date:previous.date,prior_item_id:priorStory.id}]);
  assert.doesNotThrow(()=>validateIssue(payload));
});
