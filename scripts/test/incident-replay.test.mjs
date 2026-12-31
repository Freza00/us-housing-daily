import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { runPipeline } from '../lib/pipeline.mjs';
import { readJson } from '../lib/issue-store.mjs';
import { validateIssue } from '../lib/issue-contract.mjs';
import { marketOutlook } from '../lib/market-calendar.mjs';
import { modelDecision, sandbox } from './helpers.mjs';
import { article, rate } from './daily-event-cases.mjs';

// Captured production observations, fixed clocks and fake model responses. No
// network or mutable archive input is used, and only sandbox output is written.
for (const hydrated of [false,true]) test('replay the actual archived Dec31 Fed article and calendar row through the normal pipeline ('+(hydrated?'verified minutes':'notice only')+'), including offline writer and cold resume', async t => {
  const root=await sandbox(t);
  const original=JSON.parse(await fs.readFile(new URL('./fixtures/incident-2026-12-31.json',import.meta.url),'utf8'));
  const {window}=original;
  const fed=original.items.find(x=>x.id==='f7e80376b1933595');
  const hard=original.hard_data.find(x=>x.code==='fomc-minutes');
  // Only source fields from the archived material: no prior editorial or event decisions.
  const rawFed=Object.fromEntries(Object.entries(fed).filter(([k])=>['source_id','source_name','source_tier','source_weight','source_tags','region','title','link','description','published_at','extraction','date_precision','mutable','modified_at','canonical','content_hash','access','final_url','evidence_status','id','mode','source_family','is_research','required_source','first_seen_at','acquisition_window'].includes(k)));
  const currentRate={...rate,published_at:window.upper-1800000,description:rate.description.replace('12/17/2026','12/30/2026')};
  const inputs=[currentRate,rawFed,article('capital-report','capital-news','US housing finance markets','The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.',{published_at:window.upper-7200000}),article('inventory-report','inventory-news','National home inventory in the United States','The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.',{published_at:window.upper-7200000})];
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:inputs.map(item=>({id:item.source_id,name:item.source_name,family:item.source_family,tags:['housing'],weight:item.source_weight,rate_benchmark:item.rate_benchmark===true}))}));
  const env={NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const collector={cache:{},enrich:async rows=>rows.map(item=>hydrated && item.id===rawFed.id ? {...item,link:hard.source_url,final_url:hard.source_url,extraction:'fomc_minutes_body',evidence_status:'article',description:'With regard to the outlook for monetary policy beyond the current meeting, almost all participants judged that further increases in the target range for the federal funds rate would likely be appropriate under their baseline outlooks. A couple of participants pointed to ongoing weakness in the housing and non-AI-related commercial real estate sectors resulting from high mortgage rates.'} : item),collect:async()=>inputs.map(item=>({items:[item],health:{id:item.source_id,status:'ok',articles:1,undated:0,coverage:window}}))};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:[hard],errors:[]})};
  const calls=[];
  const client={async call(system,user,options) {
    calls.push(options.label);const input=JSON.parse(user);
    if(options.label==='editor')return options.validate({decisions:input.map(row=>modelDecision(row.id,{importance:row.title===currentRate.title?5:4,...(row.title===fed.title?{asset:'mixed-asset',topics:['macro','rates'],actor:'regulator'}:{})}))});
    if(options.label==='writer')return options.validate({items:input.items.map(row=>({id:row.id,title_zh:'美国住宅动态',summary_zh:row.title===currentRate.title?'美国 30 年期固定房贷利率升至 7.33%。':row.title===fed.title?'几乎所有与会者认为仍需进一步加息，高按揭利率继续压制住房需求。':'住宅研究显示市场活动存在变化。',impact:'neutral'})),executive_summary:{sentences:[{item_ids:[input.items[0].id],text:'本期关注美国住宅市场。',text_en:'The issue covers the U.S. housing market.'}]},themes:[]});
    if(options.label==='reviewer') {
      const matches=input.items.filter(row=>row.title.includes('Federal Open Market Committee')||row.title.includes('FOMC Minutes'));
      assert.equal(matches.length,hydrated?1:0);if(hydrated)assert.equal(matches[0].section,'national');
      return options.validate({status:'pass',operations:[],items:[]});
    }
    assert.fail('unexpected request');
  }};
  const now=new Date('2026-12-31T01:00:00Z');
  const run=(stage,extra={})=>runPipeline('daily',{root,now,collector,marketProvider,client,env:{...env,PIPELINE_UNTIL:stage},...extra});
  const reviewed=await run('reviewer');
  await run('ready',{client:{async call(){assert.fail('unexpected paid client request');}},collector:{async collect(){assert.fail('unexpected re-collection');}}});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  const final=ready.payload.items.find(item=>item.id===rawFed.id);
  if(hydrated){assert(final);assert.equal(final.section,'national');assert.deepEqual(final.event_market_ids,[hard.id]);}
  else {assert(!final);assert(ready.payload.market_overflow_ids.includes(hard.id));assert(ready.payload.hard_data.some(row=>row.id===hard.id));}
  assert(!ready.payload.items.some(item=>item.market_ids?.includes(hard.id)));
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
  assert.deepEqual(calls,['editor','writer','reviewer']);
});

test('replay the actual archived Dec25 late MBA official confirmation and Dec24 previously published story through the normal pipeline, including offline writer and cold resume', async t => {
  const root=await sandbox(t);
  const original=JSON.parse(await fs.readFile(new URL('./fixtures/incident-2026-12-25.json',import.meta.url),'utf8'));
  const {window}=original;
  await fs.copyFile(new URL('./fixtures/incident-2026-12-24.json',import.meta.url),path.join(root,'data','latest.json'));
  await fs.copyFile(new URL('./fixtures/incident-2026-12-24.json',import.meta.url),path.join(root,'data','2026-12-24.json'));
  const hard=original.hard_data.find(x=>x.code==='mba');
  const currentRate={...rate,published_at:window.upper-1800000,description:rate.description.replace('12/17/2026','12/24/2026')};
  const inputs=[currentRate,article('capital-report','capital-news','US housing finance markets','The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.',{published_at:window.upper-7200000}),article('inventory-report','inventory-news','National home inventory in the United States','The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.',{published_at:window.upper-7200000})];
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:inputs.map(item=>({id:item.source_id,name:item.source_name,family:item.source_family,tags:['housing'],weight:item.source_weight,rate_benchmark:item.rate_benchmark===true}))}));
  const env={NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const collector={cache:{},enrich:async rows=>rows,collect:async()=>inputs.map(item=>({items:[item],health:{id:item.source_id,status:'ok',articles:1,undated:0,coverage:window}}))};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:[hard],errors:[]})};
  const calls=[];
  const client={async call(system,user,options) {
    calls.push(options.label);const input=JSON.parse(user);
    if(options.label==='editor')return options.validate({decisions:input.map(row=>modelDecision(row.id,{importance:row.title===currentRate.title?5:4}))});
    if(options.label==='writer')return options.validate({items:input.items.map(row=>({id:row.id,title_zh:'美国住宅动态',summary_zh:row.title===currentRate.title?'美国 30 年期固定房贷利率升至 7.33%。':'住宅研究显示市场活动存在变化。',impact:'neutral'})),executive_summary:{sentences:[{item_ids:[input.items[0].id],text:'本期关注美国住宅市场。',text_en:'The issue covers the U.S. housing market.'}]},themes:[]});
    if(options.label==='reviewer') {
      assert(!input.items.some(row=>row.title.includes('MBA Mortgage Applications')));
      return options.validate({status:'pass',operations:[],items:[]});
    }
    assert.fail('unexpected request');
  }};
  const now=new Date('2026-12-25T01:00:00Z');
  const run=(stage,extra={})=>runPipeline('daily',{root,now,collector,marketProvider,client,env:{...env,PIPELINE_UNTIL:stage},...extra});
  const reviewed=await run('reviewer');
  await run('ready',{client:{async call(){assert.fail('unexpected paid client request');}},collector:{async collect(){assert.fail('unexpected re-collection');}}});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  assert(ready.payload.hard_data.some(row=>row.id===hard.id));
  assert(!ready.payload.items.some(item=>item.market_ids?.includes(hard.id)));
  assert(ready.payload.market_overflow_ids.includes(hard.id));
  assert.deepEqual(ready.payload._diagnostics.market_prior_coverage,[{row_id:hard.id,prior_date:'2026-12-24',prior_item_id:'4a14a66da1f00c7b'}]);
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
  assert.deepEqual(calls,['editor','writer','reviewer']);
});

test('replay the exact Dec24 MND source and same-day PMMS weekly release using normal pipeline and offline model fixtures', async t => {
  const root=await sandbox(t);
  const original=JSON.parse(await fs.readFile(new URL('./fixtures/incident-2026-12-25.json',import.meta.url),'utf8'));
  const {window}=original;
  const current=original.items.find(x=>x.source_id==='mnd-rates');
  const backup=original.items.find(x=>x.source_id==='freddie-pmms');
  // Preserve the original archive backup in the isolated output directory.
  await fs.copyFile(new URL('./fixtures/incident-2026-12-24.json',import.meta.url),path.join(root,'data','2026-12-24.json'));
  const rawRate=Object.fromEntries(Object.entries(current).filter(([k])=>['source_id','source_name','source_tier','source_weight','source_tags','region','title','link','description','published_at','extraction','date_precision','mutable','modified_at','canonical','content_hash','access','final_url','evidence_status','id','mode','source_family','is_research','required_source','first_seen_at','acquisition_window','rate_benchmark'].includes(k)));
  const inputs=[rawRate, backup,article('capital-report','capital-news','US housing finance markets','The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.',{published_at:window.upper-7200000}),article('inventory-report','inventory-news','National home inventory in the United States','The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.',{published_at:window.upper-7200000})];
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:inputs.map(item=>({id:item.source_id,name:item.source_name,family:item.source_family,tags:['housing'],weight:item.source_weight,rate_benchmark:item.rate_benchmark===true}))}));
  const env={NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const collector={cache:{},enrich:async rows=>rows,collect:async()=>[...inputs.map(item=>({items:[item],health:{id:item.source_id,status:'ok',articles:1,undated:0,coverage:window}}))]};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:[],errors:[]})};
  const calls=[];
  const client={async call(system,user,options) {
    calls.push(options.label);const input=JSON.parse(user);
    if(options.label==='editor')return options.validate({decisions:input.map(row=>modelDecision(row.id,{importance:row.title===current.title?5:4}))});
    if(options.label==='writer')return options.validate({items:input.items.map(row=>({id:row.id,title_zh:'美国住宅动态',summary_zh:row.title===current.title?'美国 30 年期固定房贷利率持平，报 7.42%。':row.title===backup.title?'美国 30 年期固定房贷利率为 7.21%。':'住宅研究显示市场活动存在变化。',impact:'neutral'})),executive_summary:{sentences:[{item_ids:[input.items[0].id],text:'本期关注美国住宅市场。',text_en:'The issue covers the U.S. housing market.'}]},themes:[]});
    if(options.label==='reviewer') {
      assert.equal(input.items[0].title,current.title);
      assert.equal(input.items[0].rate_quote.rate,'7.42');
      assert(!input.items.some(item=>item.title===backup.title));
      return options.validate({status:'pass',operations:[],items:[]});
    }
    assert.fail('unexpected request');
  }};
  const now=new Date('2026-12-25T01:00:00Z');
  const run=(stage,extra={})=>runPipeline('daily',{root,now,collector,marketProvider,client,env:{...env,PIPELINE_UNTIL:stage},...extra});
  const reviewed=await run('reviewer');
  await run('ready',{client:{async call(){assert.fail('unexpected paid client request');}},collector:{async collect(){assert.fail('unexpected re-collection');}}});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  assert.equal(ready.payload.items[0].id,current.id);
  assert.equal(ready.payload.items[0].rate_quote.rate,'7.42');
  assert(!ready.payload.items.some(item=>item.id===backup.id));
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
  assert.deepEqual(calls,['editor','writer','reviewer']);
});

test('replay the exact Dec30 MND source and Dec24 PMMS archive fallback using normal pipeline and offline model fixtures', async t => {
  const root=await sandbox(t);
  const original=JSON.parse(await fs.readFile(new URL('./fixtures/incident-2026-12-31.json',import.meta.url),'utf8'));
  const {window}=original;
  const current=original.items.find(x=>x.source_id==='mnd-rates');
  const backup=original.items.find(x=>x.source_id==='freddie-pmms');
  // Preserve the original archive backup in the isolated output directory.
  await fs.copyFile(new URL('./fixtures/incident-2026-12-29.json',import.meta.url),path.join(root,'data','2026-12-29.json'));
  const rawRate=Object.fromEntries(Object.entries(current).filter(([k])=>['source_id','source_name','source_tier','source_weight','source_tags','region','title','link','description','published_at','extraction','date_precision','mutable','modified_at','canonical','content_hash','access','final_url','evidence_status','id','mode','source_family','is_research','required_source','first_seen_at','acquisition_window','rate_benchmark'].includes(k)));
  const inputs=[rawRate,article('capital-report','capital-news','US housing finance markets','The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.',{published_at:window.upper-7200000}),article('inventory-report','inventory-news','National home inventory in the United States','The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.',{published_at:window.upper-7200000})];
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:[...inputs,backup].map(item=>({id:item.source_id,name:item.source_name,family:item.source_family,tags:['housing'],weight:item.source_weight,rate_benchmark:item.rate_benchmark===true}))}));
  const env={NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const collector={cache:{},enrich:async rows=>rows,collect:async()=>[...inputs.map(item=>({items:[item],health:{id:item.source_id,status:'ok',articles:1,undated:0,coverage:window}})),{items:[],health:{id:backup.source_id,status:'ok',articles:0,undated:0,coverage:window}}]};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:[],errors:[]})};
  const calls=[];
  const client={async call(system,user,options) {
    calls.push(options.label);const input=JSON.parse(user);
    if(options.label==='editor')return options.validate({decisions:input.map(row=>modelDecision(row.id,{importance:row.title===current.title?5:4}))});
    if(options.label==='writer')return options.validate({items:input.items.map(row=>({id:row.id,title_zh:'美国住宅动态',summary_zh:row.title===current.title?'美国 30 年期固定房贷利率持平，报 7.44%。':row.title===backup.title?'美国 30 年期固定房贷利率为 7.21%。':'住宅研究显示市场活动存在变化。',impact:'neutral'})),executive_summary:{sentences:[{item_ids:[input.items[0].id],text:'本期关注美国住宅市场。',text_en:'The issue covers the U.S. housing market.'}]},themes:[]});
    if(options.label==='reviewer') {
      assert.equal(input.items[0].title,current.title);
      assert.equal(input.items[0].rate_quote.rate,'7.44');
      assert(!input.items.some(item=>item.title===backup.title));
      return options.validate({status:'pass',operations:[],items:[]});
    }
    assert.fail('unexpected request');
  }};
  const now=new Date('2026-12-31T01:00:00Z');
  const run=(stage,extra={})=>runPipeline('daily',{root,now,collector,marketProvider,client,env:{...env,PIPELINE_UNTIL:stage},...extra});
  const reviewed=await run('reviewer');
  await run('ready',{client:{async call(){assert.fail('unexpected paid client request');}},collector:{async collect(){assert.fail('unexpected re-collection');}}});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  assert.equal(ready.payload.items[0].id,current.id);
  assert.equal(ready.payload.items[0].rate_quote.rate,'7.44');
  assert(!ready.payload.items.some(item=>item.id===backup.id));
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
  assert.deepEqual(calls,['editor','writer','reviewer']);
});

test('replay the actual archived Dec24 PCE article and monthly/quarterly calendar rows through the normal pipeline, including offline writer and cold resume', async t => {
  const root=await sandbox(t);
  const original=JSON.parse(await fs.readFile(new URL('./fixtures/incident-2026-12-24.json',import.meta.url),'utf8'));
  const {window}=original;
  const fed=original.items.find(x=>x.id==='546b5ba4ef4d6540');
  const hard=original.hard_data.filter(x=>['pce','core-pce'].includes(x.code));
  const monthly=hard.filter(x=>x.period==='2026-11'),quarterly=hard.filter(x=>x.period==='2026-Q3');
  // Only source fields from the archived material: no prior editorial or event decisions.
  const rawFed=Object.fromEntries(Object.entries(fed).filter(([k])=>['source_id','source_name','source_tier','source_weight','source_tags','region','title','link','description','published_at','extraction','date_precision','mutable','modified_at','canonical','content_hash','access','final_url','evidence_status','id','mode','source_family','is_research','required_source','first_seen_at','acquisition_window'].includes(k)));
  const currentRate={...rate,published_at:window.upper-1800000,description:rate.description.replace('12/17/2026','12/23/2026')};
  const inputs=[currentRate,rawFed,article('capital-report','capital-news','US housing finance markets','The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.',{published_at:window.upper-7200000}),article('inventory-report','inventory-news','National home inventory in the United States','The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.',{published_at:window.upper-7200000})];
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources:inputs.map(item=>({id:item.source_id,name:item.source_name,family:item.source_family,tags:['housing'],weight:item.source_weight,rate_benchmark:item.rate_benchmark===true}))}));
  const env={NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const collector={cache:{},enrich:async rows=>rows,collect:async()=>inputs.map(item=>({items:[item],health:{id:item.source_id,status:'ok',articles:1,undated:0,coverage:window}}))};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:hard,errors:[]})};
  const calls=[];
  const client={async call(system,user,options) {
    calls.push(options.label);const input=JSON.parse(user);
    if(options.label==='editor')return options.validate({decisions:input.map(row=>modelDecision(row.id,{importance:row.title===currentRate.title?5:4,...(row.title===fed.title?{asset:'housing',topics:['macro','data']}:{})}))});
    if(options.label==='writer')return options.validate({items:input.items.map(row=>({id:row.id,title_zh:'美国住宅动态',summary_zh:row.title===currentRate.title?'美国 30 年期固定房贷利率升至 7.33%。':'住宅研究显示市场活动存在变化。',impact:'neutral'})),executive_summary:{sentences:[{item_ids:[input.items[0].id],text:'本期关注美国住宅市场。',text_en:'The issue covers the U.S. housing market.'}]},themes:[]});
    if(options.label==='reviewer') {
      const matches=input.items.filter(row=>row.title===fed.title);
      assert.equal(matches.length,1);assert.equal(matches[0].section,'national');
      assert.equal(input.items.filter(row=>row.kind==='hard_data').length,1);assert(input.items.find(row=>row.kind==='hard_data').title.includes('2026-Q3'));
      return options.validate({status:'pass',operations:[],items:[]});
    }
    assert.fail('unexpected request');
  }};
  const now=new Date('2026-12-24T01:00:00Z');
  const run=(stage,extra={})=>runPipeline('daily',{root,now,collector,marketProvider,client,env:{...env,PIPELINE_UNTIL:stage},...extra});
  const reviewed=await run('reviewer');
  await run('ready',{client:{async call(){assert.fail('unexpected paid client request');}},collector:{async collect(){assert.fail('unexpected re-collection');}}});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  const final=ready.payload.items.find(item=>item.id===rawFed.id);
  assert(final);assert.equal(final.section,'national');
  assert.deepEqual(new Set(final.event_market_ids),new Set(monthly.map(row=>row.id)));
  assert.deepEqual(new Set(ready.payload.items.flatMap(row=>row.market_ids||[])),new Set(quarterly.map(row=>row.id)));
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
  assert.deepEqual(calls,['editor','writer','reviewer']);
});
