import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWritingCard } from '../lib/editorial.mjs';
import { createCollector, extractArticle, hasPublicationEvidence, hasCurrentPublicationEvidence } from '../lib/sources.mjs';

const noticeUrl = 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261230a.htm';
const documentUrl = 'https://www.federalreserve.gov/monetarypolicy/fomcminutes20261209.htm';
const title = 'Minutes of the Federal Open Market Committee, December 8-9, 2026';
const published = Date.parse('2026-12-30T19:00:00Z');
const boilerplate = 'The Federal Reserve on Wednesday released the minutes of the Federal Open Market Committee meeting that was held on December 8–9, 2026. The descriptions of economic and financial conditions contained in these minutes are based solely on the information that was available to the Committee at the time of the meeting.';
const notice = '<html><head><title>'+title+'</title><meta property="og:title" content="'+title+'"></head><body><article><p>'+boilerplate+'</p><a href="/monetarypolicy/fomcminutes20261209.htm">HTML</a></article></body></html>';
// Minimal excerpts from the 2026-12-09 official minutes; the full report is not a fixture.
const housing = 'A couple of participants pointed to ongoing weakness in the housing and non-AI-related commercial real estate sectors resulting from high mortgage rates.';
const policy = 'With regard to the outlook for monetary policy beyond the current meeting, almost all participants judged that further increases in the target range for the federal funds rate would likely be appropriate under their baseline outlooks.';
const mortgage = 'While residential mortgage credit remained broadly available, mortgage activity continued its sharp decline since early September.';
const doc = '<html><head><title>FOMC Minutes, December 8-9, 2026</title></head><body><div id="article"><h3>Minutes of the Federal Open Market Committee</h3><p><strong>December 8–9, 2026</strong></p><p><strong>Staff Review of the Financial Situation</strong><br />'+mortgage+'</p><p><strong>Policymakers’ Discussion of Current Conditions, the Economic Outlook, and Monetary Policy Considerations</strong><br />'+housing+'</p><p>'+policy+'</p><p><strong>Committee Policy Actions</strong><br />The Committee voted unanimously.</p></div></body></html>';
const item = { id: 'original-notice-id', source_id: 'fed-press', title, link: noticeUrl, published_at: published, date_precision: 'timestamp', description: boilerplate, extraction:'rss' };
const response = body => new Response(body, {headers:{'content-type':'text/html'}});

test('official FOMC notice needs same-meeting primary document and actual policy and housing discussion', async () => {
  assert.equal(hasPublicationEvidence(item), true); // legacy archives retain original judgment
  assert.equal(hasCurrentPublicationEvidence(item), false);
  assert.equal(extractArticle(notice,noticeUrl).minutes_document_url, documentUrl);
  const calls = [];
  const collector = createCollector({fetchImpl: async url => { calls.push(url); return response(url === noticeUrl ? notice : doc); }});
  const [result] = await collector.enrich([item]);
  assert.deepEqual(calls,[noticeUrl,documentUrl]);
  assert.equal(result.id,item.id);
  assert.equal(result.published_at,published);
  assert.equal(result.link,documentUrl);
  assert.equal(result.minutes_notice_url,noticeUrl);
  assert.equal(result.extraction,'fomc_minutes_body');
  assert.equal(hasCurrentPublicationEvidence(result),true);
  assert(result.description.slice(0,1000).includes(policy));
  assert(result.description.slice(0,1000).includes(housing));
  assert(result.description.includes(mortgage));
  assert(!result.description.includes(boilerplate));
});

test('wrong meeting, external link, unavailable or truncated minutes fail closed without feed fallback', async () => {
  for (const [body, document] of [
    [notice.replace('20261209.htm','20261125.htm'),response(doc)],
    [notice.replace('/monetarypolicy/','https://example.org/monetarypolicy/'),response(doc)],
    [notice,response(doc.replace('December 8–9, 2026','November 24–25, 2026'))],
    [notice,new Response('',{status:403})],
    [notice,response(doc.replace(policy,''))],
  ]) {
    const collector = createCollector({fetchImpl:async url=>url === noticeUrl ? response(body) : document});
    const [result] = await collector.enrich([item]);
    assert.equal(result.evidence_status,'insufficient');
    assert.equal(hasCurrentPublicationEvidence(result),false);
  }
});

test('writer must not substitute the fact of publication for substantive minutes content', () => {
  const source = {...item,link:documentUrl,extraction:'fomc_minutes_body',description:policy+' '+housing+' '+mortgage};
  const card = {id:item.id,title_zh:'美联储发布会议纪要',impact:'neutral',evidence_quote:policy};
  for (const summary_zh of ['美联储公布会议纪要，纪要对经济和金融状况的描述依据委员会开会时掌握的信息。','委员会一致决定上调利率。']) {
    assert.throws(()=>validateWritingCard({...card,summary_zh},source),/substantive policy/);
  }
  assert.doesNotThrow(()=>validateWritingCard({...card,summary_zh:'几乎所有与会者认为仍需进一步加息，高按揭利率继续压制住房需求。'},source));
});
