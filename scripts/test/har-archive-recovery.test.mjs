import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCollector, discoverLinks, extractArticle, extractPdfArticle, hasPublicationEvidence } from '../lib/sources.mjs';
import { canonicalUrl, dedupe } from '../lib/news-core.mjs';
import { stageCapture } from '../lib/collection-checkpoint.mjs';

const sources = JSON.parse(fs.readFileSync(new URL('../../config/sources.json', import.meta.url))).sources;
const source = id => sources.find(row => row.id === id);
const housing = source('har-monthly-housing'), rental = source('har-monthly-rental'), weekly = source('har-weekly-activity');
const main = source('har-research');
const report = 'House prices eased while inventory increased. Sales of single-family homes fell compared to the same period last year. Buyers had more choices in the Houston market. The latest report provides a regional comparison of local housing activity.';
function html(title, date, url) {
  return '<title>Monthly archive</title><link rel="canonical" href="' + url.split('?')[0] + '"><body><h1>Generic navigation</h1><h2 data-translate-report>'+title+'</h2><div id="press-content">'+(date ? '<strong>HOUSTON &mdash; ('+date+')</strong>' : '')+'<div>'+report+'</div></div><p>Other date: December 25, 2026</p></body>';
}
const url = housing.url + '?y=2026&m=12';
test('HAR archive uses scoped report title, dateline, immutable period URL, not navigation date', () => {
  const title='HOUSTON HOUSING PRICES EASE IN NOVEMBER';
  const a=extractArticle(html(title,'December 9, 2026',url),url,housing);
  assert.equal(a.title,title); assert.equal(a.published_date,'2026-12-09');
  assert.equal(a.canonical,canonicalUrl(url)); assert.equal(a.extraction,'publisher_body');
  assert.match(a.description,/Sales of single-family homes/);
  assert.doesNotMatch(a.description,/Other date|Generic navigation/);
  const noDate=extractArticle(html(title,null,url),url,housing);
  assert.equal(noDate.published_at,0); assert.equal(hasPublicationEvidence(noDate),false);
});
test('HAR newsroom block leaves original coverage alert intact while independent archives retain dated reports', async () => {
  const upper=Date.parse('2026-12-17T05:00:00Z'), lower=upper-86400000;
  const list = id => [12,11,10].map(m=>'<a href="'+source(id).url+'?y=2026&m='+m+'">Report</a>').join('');
  const blockedLinks=[2258,2257,2256].map(p=>'<a href="https://www.har.com/content/department/newsroom?pid='+p+'">HOUSTON HOUSING REPORT</a>').join('');
  const selected=[main,housing,rental];
  const collector=createCollector({sources:selected,lower,upper,fetchImpl:async u=>{
    if(u===main.url) return new Response(blockedLinks);
    if(u.includes('newsroom')) return new Response('',{status:403});
    if(u===housing.url) return new Response(list(housing.id));
    if(u===rental.url) return new Response(list(rental.id));
    const date = u.includes('m=12') ? (u.includes('rental')?'December 16, 2026':'December 9, 2026') : 'November 9, 2026';
    const title=u.includes('rental')?'HOUSTON RENTAL PRICES HOLD STEADY':'HOUSTON HOUSING PRICES EASE IN NOVEMBER';
    return new Response(html(title,date,u));
  }});
  const results=await collector.collect(selected);
  assert.equal(results[0].health.stop_reason,'access_blocked');
  assert.equal(results[0].health.coverage,null);
  assert.equal(results[1].health.status,'ok'); assert.equal(results[2].health.status,'ok');
  assert.equal(results[2].items[0].published_date,'2026-12-16');
  assert.ok(results[1].items[0].source_family===results[2].items[0].source_family);
  const staged=stageCapture({},selected,results,{lower,upper});
  assert.equal(staged.capture.coverage_status,'unverified');
  assert.equal(staged.checkpoint.source_upper[main.id],undefined);
  assert.ok(staged.capture.items.some(x=>x.source_id===rental.id));
  const one=results[1].items[0];
  const equivalent={...one,source_id:main.id,link:'https://har.com/content/department/newsroom?pid=2257'};
  assert.equal(dedupe([one,equivalent]).length,1);
});
test('weekly index selects newest linked real PDF; unlinked or untrusted results never enter collection', () => {
  const pdf=(y,w)=>'https://www.harconnect.com/wp-content/uploads/2026/12/har-WAS-'+y+'-'+w+'.pdf';
  const links=discoverLinks([2025,2026].map(y=>[1,49,51].map(w=>'<a href="'+pdf(y%100,w)+'">Week '+w+'</a>').join('')).join('')
    +'<strong>Week 52</strong><a href="https://example.com/har-WAS-26-52.pdf">Week 52</a>',weekly.url,weekly);
  assert.deepEqual(links.slice(0,3).map(x=>x.link),[pdf(26,51),pdf(26,49),pdf(26,1)]);
});
test('weekly PDF preserves evidence but never mistakes report period for publication date',()=>{
  const link='https://www.harconnect.com/wp-content/uploads/2026/12/har-WAS-26-51.pdf';
  const text='Weekly Activity Snapshot\nWeek 51 2026: December 15, 2026 to December 21, 2026\n'+report;
  const undated=extractPdfArticle(text,link,weekly);
  assert.equal(undated.published_at,0); assert.equal(hasPublicationEvidence({...undated,link}),true);
  assert.equal(extractPdfArticle(text+'\nData released on December 23, 2026',link,weekly).published_date,'2026-12-23');
});
