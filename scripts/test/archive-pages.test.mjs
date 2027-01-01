import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eligible, buildArchives, cardBody } from '../build-archive-pages.mjs';

test('published English archives generate permanent, self-canonical, indexable pages only', async t => {
  const fixture = JSON.parse(await fs.readFile(new URL('../../data/2026-12-23.json', import.meta.url)));
  assert.equal(eligible(fixture, fixture.date),true);
  assert.equal(fixture.items.filter(i=>cardBody(i,fixture)).length,fixture.items.length);
  const bare = {...fixture,items:fixture.items.map(i=>({...i,evidence_quote:'',summary_en:'',rate_release:undefined}))};
  assert.equal(eligible(bare,fixture.date),false);
  for (const i of fixture.items.filter(i=>!i.market_ids)) {
    assert.match(cardBody(i,fixture),/^Source excerpt/);
  }
  const promoted = {...fixture.items[0],evidence_quote:'Subscribe to our newsletter.'};
  assert.equal(cardBody(promoted,{}),'');
  const oldMortgage = {title:'Mortgage rates steady',source_id:'mnd-rates',evidence_quote:'Mortgage rates steady By: Matthew Graham 45 Min, 37 Secs ago Mortgage rates were unchanged.'};
  assert.equal(cardBody(oldMortgage,{}),'Source excerpt: Mortgage rates were unchanged.');
  for (const time of ['1 Hour, 12 Min ago','3 Hours, 59 Min ago','4 Hours, 7 Min ago'])
    assert.equal(cardBody({...oldMortgage,evidence_quote:'Mortgage rates steady By: Matthew Graham '+time+' Mortgage rates were unchanged.'},{}),'Source excerpt: Mortgage rates were unchanged.');
  assert.equal(cardBody({...oldMortgage,evidence_quote:'Mortgage rates steady By: Matthew Graham unclear time'},{}),'');

  for (const [key,value] of Object.entries({publication_status:'degraded',content_status:'failed',delivery_state:'pending'}))
    assert.equal(eligible({...fixture,[key]:value},fixture.date),false,key);
  assert.equal(eligible({...fixture,executive_summary:{text_en:''}},fixture.date),false);
  assert.equal(eligible({...fixture,items:[{title:'Test', link:'javascript:alert(1)',published_at:Date.now()}]},fixture.date),false);
  assert.equal(eligible({...fixture,date:'2026-02-31'},'2026-02-31'),false);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'housing-seo-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const data = path.join(temp,'data'), out = path.join(temp,'public');
  await fs.mkdir(data);
  const issue = (date, status='complete')=>({...fixture,date,publication_status:status});
  for (const [date,status] of [['2026-12-23','complete'],['2026-12-24','degraded'],['2027-01-04','complete']])
    await fs.writeFile(path.join(data,date+'.json'), JSON.stringify(issue(date,status)));
  assert.deepEqual(await buildArchives(data,out),['2026-12-23','2027-01-04']);
  const html=await fs.readFile(path.join(out,'daily/2026-12-23.html'),'utf8');
  assert.match(html,/<link rel="canonical" href="https:\/\/news-agent-mu\.vercel\.app\/daily\/2026-12-23">/);
  assert.match(html,/Executive summary/);
  assert.equal((html.match(/class="card-summary"/g)||[]).length,20);
  assert.match(html,/Source excerpt: The average top tier/);
  assert.match(html,/<time datetime="2026-12-22">/);
  assert.match(html,/href="\/daily\/2027-01-04"/);
  assert.doesNotMatch(html,/_diagnostics|evidence_quote|<script/);
  assert.match(await fs.readFile(path.join(out,'sitemap.xml'),'utf8'),/2027-01-04/);
  assert.match(html,/href="\/about">About<\/a>/);
  const about = await fs.readFile(path.join(out,'about.html'),'utf8');
  assert.match(about,/<link rel="canonical" href="https:\/\/news-agent-mu\.vercel\.app\/about">/);
  assert.match(about,/AI-assisted news and research digest/);
  assert.match(about,/AI-generated summaries can still contain errors/);
  assert.match(about,/Vercel Web Analytics/);
  assert.match(about,/mailto:casa@lasca\.ai/);
  for (const staticPage of [html,about,await fs.readFile(path.join(out,'daily.html'),'utf8')]) {
    assert.match(staticPage,/<a class="archive-app" href="\/" aria-label="Back to home">← Home<\/a>/);
    assert.match(staticPage,/<footer class="bottombar"><a href="\/">Home<\/a>/);
    assert.match(staticPage,/href="\/archive\.css\?v=2026-12-24-home"/);
  }
  assert.match(about,/https:\/\/www\.freddiemac\.com\/pmms/);
  assert.doesNotMatch(about,/<form|<input|<script|_diagnostics/);
  const sitemap = await fs.readFile(path.join(out,'sitemap.xml'),'utf8');
  assert.match(sitemap,/<loc>https:\/\/news-agent-mu\.vercel\.app\/about<\/loc>/);
  assert.match(await fs.readFile(path.join(out,'daily.html'),'utf8'),/href="\/about">About<\/a>/);
  const homepage = await fs.readFile(new URL('../../public/index.html',import.meta.url),'utf8');
  assert.match(homepage,/href="\/about">About<\/a>/);
  assert.doesNotMatch(await fs.readFile(path.join(out,'sitemap.xml'),'utf8'),/2026-12-24/);
  await assert.rejects(fs.access(path.join(out,'daily/2026-12-24.html')));
  await fs.writeFile(path.join(data,'2027-01-04.json'),JSON.stringify(issue('2027-01-04','degraded')));
  assert.deepEqual(await buildArchives(data,out),['2026-12-23']);
  await assert.rejects(fs.access(path.join(out,'daily/2027-01-04.html')));
});

test('Vercel analytics is explicit, exactly once on every generated page, and otherwise absent', async t => {
  const fixture = JSON.parse(await fs.readFile(new URL('../../data/2026-12-23.json', import.meta.url)));
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'housing-analytics-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const data=path.join(temp,'data'), off=path.join(temp,'off'), on=path.join(temp,'on');
  await fs.mkdir(data);
  await fs.writeFile(path.join(data,fixture.date+'.json'),JSON.stringify(fixture));
  assert.deepEqual(await buildArchives(data,off),[fixture.date]);
  assert.deepEqual(await buildArchives(data,on,{vercelAnalytics:true}),[fixture.date]);
  const snippet='<script defer src="/_vercel/insights/script.js"></script>';
  for (const file of ['daily.html','about.html','daily/'+fixture.date+'.html']) {
    const before=await fs.readFile(path.join(off,file),'utf8'), after=await fs.readFile(path.join(on,file),'utf8');
    assert.equal(before.includes('/_vercel/insights/'),false,file);
    assert.equal(after.split(snippet).length,2,file);
    assert.equal(after.replace(snippet,''),before,file);
  }
  for (const file of ['sitemap.xml','robots.txt']) assert.equal(await fs.readFile(path.join(on,file),'utf8'),await fs.readFile(path.join(off,file),'utf8'),file);
  await buildArchives(data,on,{vercelAnalytics:false});
  for (const file of ['daily.html','about.html','daily/'+fixture.date+'.html']) assert.equal(await fs.readFile(path.join(on,file),'utf8'),await fs.readFile(path.join(off,file),'utf8'),file);
});

test('market-data-only gaps remain indexable only with complete verified article content and clear coverage notes', async t => {
  const fixture=JSON.parse(await fs.readFile(new URL('../../data/2026-12-23.json',import.meta.url)));
  const gap={...fixture,publication_status:'degraded',coverage_status:'degraded',coverage_reasons:['market_data_gap']};
  assert.equal(eligible(gap,gap.date),true);
  for (const invalid of [
    {coverage_status:'complete'}, {coverage_reasons:[]}, {coverage_reasons:null},
    {coverage_reasons:['market_data_gap','required_source']},
    {coverage_reasons:['market_data_gap','snapshot_gap']},
    {coverage_reasons:['section_lead_gap']}, {coverage_reasons:['unknown']},
    {content_status:'partial'}, {content_status:'failed'}, {delivery_state:'pending'},
    {executive_summary:{text_en:''}}, {items:gap.items.map(i=>({...i,evidence_quote:'',summary_en:'',rate_release:undefined}))},
    {items:[{title:'Test',link:'javascript:alert(1)',published_at:Date.now()}]}
  ]) assert.equal(eligible({...gap,...invalid},gap.date),false,JSON.stringify(invalid).slice(0,120));
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'housing-market-gap-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const data=path.join(temp,'data'),out=path.join(temp,'public');
  await fs.mkdir(data);
  await fs.writeFile(path.join(data,gap.date+'.json'),JSON.stringify(gap));
  assert.deepEqual(await buildArchives(data,out),[gap.date]);
  const html=await fs.readFile(path.join(out,'daily',gap.date+'.html'),'utf8');
  assert.match(html,/Coverage note: Some scheduled market data was unavailable/);
  assert.match(html,/rel="canonical"/);
  assert.match(await fs.readFile(path.join(out,'daily.html'),'utf8'),/Market data coverage incomplete/);
  assert.match(await fs.readFile(path.join(out,'sitemap.xml'),'utf8'),new RegExp(gap.date));
  await fs.writeFile(path.join(data,gap.date+'.json'),JSON.stringify({...gap,content_status:'partial'}));
  assert.deepEqual(await buildArchives(data,out),[]);
  await assert.rejects(fs.access(path.join(out,'daily',gap.date+'.html')));
});
